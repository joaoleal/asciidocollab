import type { FastifyInstance, FastifyReply } from 'fastify';
import { ProjectId, UserId, type GitRepository } from '@asciidocollab/domain';
import { GitWorkerTransportError } from '@asciidocollab/infrastructure';
import { isGitOAuthProviderName } from '../../config/schema-git';
import { exchangeCodeForToken } from '../../lib/git-oauth';
import { redeemOAuthBrowserBinding } from '../../lib/git-oauth-browser-binding';
import { readOAuthState } from '../../lib/git-oauth-state';
import { whatBecameOfConnect } from '../../lib/lost-connect-answer';

/** Query parameters `GET /api/git/oauth/:provider/callback` accepts. */
interface GitOAuthCallbackQuery {
  /** The authorization code the provider issued, present on a successful consent. */
  code?: string;
  /** The `state` value this server minted at the start step, echoed back verbatim by the provider. */
  state?: string;
  /** Present instead of `code` when the user declined consent, or the provider otherwise refused. */
  error?: string;
}

/** Redirects to a generic, project-less failure indicator — used whenever `state` itself could not be trusted. */
function redirectGenericFailure(reply: FastifyReply, frontendUrl: string): FastifyReply {
  return reply.redirect(`${frontendUrl}/dashboard?gitOAuthError=1`, 302);
}

/** Redirects to the given project's settings page with a failure indicator — used once `state` decrypted successfully. */
function redirectProjectFailure(reply: FastifyReply, frontendUrl: string, projectId: string): FastifyReply {
  return reply.redirect(`${frontendUrl}/dashboard/projects/${projectId}/settings?gitOAuth=failed`, 302);
}

/** Redirects to the given project's settings page with a success indicator. */
function redirectSuccess(reply: FastifyReply, frontendUrl: string, projectId: string): FastifyReply {
  return reply.redirect(`${frontendUrl}/dashboard/projects/${projectId}/settings?gitOAuth=connected`, 302);
}

/**
 * Redirects to the given project's settings page with a still-connecting indicator: the worker's answer
 * was lost while it was still connecting, and the page shows the connection once it is announced.
 */
function redirectPending(reply: FastifyReply, frontendUrl: string, projectId: string): FastifyReply {
  return reply.redirect(`${frontendUrl}/dashboard/projects/${projectId}/settings?gitOAuth=pending`, 302);
}

/**
 * Registers `GET /api/git/oauth/:provider/callback` — the second step of the guided OAuth
 * authorization-code + PKCE connect flow. The tokens it exchanges the code for go straight to the git
 * worker, which stores them encrypted. NOT project-scoped in its path: the target project lives
 * inside the (encrypted, authenticated) `state` parameter, not the URL.
 *
 * PUBLIC — deliberately registered outside `requireAuth`, and the only git route that is. The
 * provider's redirect back here is a cross-site top-level navigation, and the session cookie is
 * issued `SameSite=Strict`, which a browser withholds on exactly that kind of request. Behind
 * `requireAuth` the callback could therefore never run at all: the user landed on a raw `401` JSON
 * page and every guided OAuth connect died at the last step. The fix keeps the cookie Strict for
 * every other route and authenticates this one from the `state` blob instead.
 *
 * Two things stand in for the session. The `state` is AES-256-GCM encrypted and authenticated under
 * the dedicated `git.oauth.stateEncryptionKey`, so only this server can mint one, and it expires after
 * `OAUTH_STATE_TTL_MS`. That alone proves nothing about who came back: a user could start an attempt
 * for their own project and have somebody else approve it, whose token would then be stored there. So
 * the browser must also hold the secret the start step left in it, in a `SameSite=Lax` cookie this
 * navigation does carry (`git-oauth-browser-binding.ts`). The cookie is removed as it is checked, which
 * makes an attempt single-use. Authorization is not taken on trust either: `ConnectRepositoryUseCase`,
 * reached through the worker's `connect` RPC below, re-checks that `state.actorId` is still the
 * project's OWNER before it writes anything.
 *
 * Every step below fails closed with a generic redirect, in this order: `state` must decrypt and
 * parse (an unreadable/tampered/malformed `state` is indistinguishable from an expired one to the
 * caller — both just bounce to the generic failure page); it must not be expired; the browser must be
 * the one the attempt was started in; the provider named in the URL must be the one the attempt was
 * started for; the code exchange against the provider's token endpoint must succeed; and finally `ConnectRepositoryUseCase` (reached the same way the PAT
 * connect route reaches it — the git-worker's `connect` RPC — never forked or reimplemented) must
 * accept the connection. Nothing about *why* a given attempt failed is ever put in the redirect URL,
 * a log line, or a response body: not the code, the verifier, the client secret, the access token,
 * or the underlying error.
 *
 * The worker finishes connecting whether or not this request still waits, so a lost answer is read
 * back as the connect route reads it: a link saved since for the actor of the attempt redirects to
 * `connected`; a worker holding a project with no link for a connect redirects to `pending` and is watched, so
 * the settings page hears when it is done; anything else is `failed`.
 *
 * Rate-limited on the shared git budget because it is reachable unauthenticated — an unreadable
 * `state` is rejected before any outbound call, so the cost of a bogus request is one failed
 * decryption, but the endpoint should not be an unmetered way to reach it.
 *
 * @param app - The Fastify instance the endpoint is registered on.
 */
export async function gitOAuthCallbackRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { provider: string }; Querystring: GitOAuthCallbackQuery }>(
    '/api/git/oauth/:provider/callback',
    {
      config: {
        rateLimit: {
          max: app.config.git.rateLimitMax,
          timeWindow: app.config.git.rateLimitWindow,
        },
      },
      schema: {
        params: {
          type: 'object',
          required: ['provider'],
          properties: { provider: { type: 'string' } },
        },
        querystring: {
          type: 'object',
          properties: {
            code: { type: 'string' },
            state: { type: 'string' },
            error: { type: 'string' },
          },
        },
      },
    },
    async (request, reply) => {
      const frontendUrl = app.config.api.frontendUrl;

      const { provider } = request.params;
      if (!isGitOAuthProviderName(provider)) {
        return redirectGenericFailure(reply, frontendUrl);
      }

      const { code, state, error } = request.query;
      if (error !== undefined || code === undefined || state === undefined) {
        return redirectGenericFailure(reply, frontendUrl);
      }

      const stateResult = readOAuthState(request.server.services.gitOAuthStateEncryption, state);
      if (!stateResult.success) {
        // Nothing decrypted, so there is no project to redirect back to with context.
        return redirectGenericFailure(reply, frontendUrl);
      }
      const oauthState = stateResult.value;

      // Checked before the code is exchanged: a token of somebody who did not start this attempt must
      // never even be fetched. They did not choose the project either, so they are not sent to it.
      if (!redeemOAuthBrowserBinding(request, reply, oauthState.browserBinding, app.config.auth.session.secure)) {
        request.log.warn({ reason: 'browser_mismatch' }, 'git oauth callback rejected');
        return redirectGenericFailure(reply, frontendUrl);
      }

      if (oauthState.provider !== provider) {
        request.log.warn({ reason: 'provider_mismatch' }, 'git oauth callback rejected');
        return redirectProjectFailure(reply, frontendUrl, oauthState.projectId);
      }

      const providerConfig = app.config.git.oauth[provider];
      if (providerConfig.clientId.length === 0) {
        // The provider was configured when the attempt started but no longer is (a config change
        // mid-flight) — fail closed exactly as if it had never been configured.
        return redirectProjectFailure(reply, frontendUrl, oauthState.projectId);
      }

      const exchangeResult = await exchangeCodeForToken({
        tokenUrl: providerConfig.tokenUrl,
        code,
        codeVerifier: oauthState.codeVerifier,
        clientId: providerConfig.clientId,
        clientSecret: providerConfig.clientSecret,
        redirectUri: providerConfig.redirectUri,
      });
      if (!exchangeResult.success) {
        request.log.warn({ reason: exchangeResult.error.reason }, 'git oauth token exchange failed');
        return redirectProjectFailure(reply, frontendUrl, oauthState.projectId);
      }

      const projectId = ProjectId.create(oauthState.projectId);
      // Read only to make sense of a lost answer later; unreadable, that answer is taken as a failure
      // rather than turning the browser's redirect into an error page.
      let connectedBefore: GitRepository | null | undefined;
      try {
        connectedBefore = await request.server.repos.gitRepository.findByProjectId(projectId);
      } catch (error) {
        request.log.warn({ err: error }, 'could not read whether the project was connected before a guided connect');
        connectedBefore = undefined;
      }
      let connectResult;
      try {
        connectResult = await request.server.stores.gitWorkerClient.connect({
          projectId: oauthState.projectId,
          actorId: oauthState.actorId,
          provider: oauthState.provider,
          remoteUrl: oauthState.remoteUrl,
          token: exchangeResult.value.accessToken,
          ...(exchangeResult.value.refreshToken === null ? {} : { refreshToken: exchangeResult.value.refreshToken }),
          ...(exchangeResult.value.expiresAt === null ? {} : { tokenExpiresAt: exchangeResult.value.expiresAt.toISOString() }),
          ...(oauthState.branch === undefined ? {} : { branch: oauthState.branch }),
        });
      } catch (error_) {
        if (error_ instanceof GitWorkerTransportError) {
          // The worker finishes connecting whether or not anybody still waits for it, as for a connect
          // with a pasted token: a link saved since for the actor of the attempt is this attempt's.
          const outcome =
            connectedBefore === null
              ? await whatBecameOfConnect(request, projectId, UserId.create(oauthState.actorId))
              : { status: 'not_begun' };
          if (outcome.status === 'connected') return redirectSuccess(reply, frontendUrl, oauthState.projectId);
          if (outcome.status === 'under_way') {
            request.server.gitOperationWatcher.watchConnect(projectId);
            return redirectPending(reply, frontendUrl, oauthState.projectId);
          }
          return redirectProjectFailure(reply, frontendUrl, oauthState.projectId);
        }
        throw error_;
      }

      if (!connectResult.ok) {
        request.log.warn({ reason: connectResult.error }, 'git oauth connect refused');
        return redirectProjectFailure(reply, frontendUrl, oauthState.projectId);
      }

      return redirectSuccess(reply, frontendUrl, oauthState.projectId);
    },
  );
}
