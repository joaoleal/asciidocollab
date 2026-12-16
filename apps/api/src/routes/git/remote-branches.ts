import type { FastifyInstance } from 'fastify';
import { GitWorkerTransportError } from '@asciidocollab/infrastructure';
import { GIT_ACCOUNT_USERNAME_MAX_LENGTH, GIT_SERVER_URL_MAX_LENGTH, GIT_PROVIDERS, type RemoteBranchListDto } from '@asciidocollab/shared';
import { sendGitErrorResponse, sendGitWorkerUnavailableResponse } from '../../lib/git-error-response';

/** Body accepted by `POST /api/git/remote-branches`. */
interface GitRemoteBranchesBody {
  /** The provider the remote belongs to; decides the username the worker presents the token with. */
  provider: string;
  /** The remote repository's URL, as typed into the connect, import, or initialize form. */
  remoteUrl: string;
  /** The plaintext access token typed alongside it. Never echoed back or logged (`req.body.token` is redacted). */
  token: string;
  /** The account username a Bitbucket Data Center personal token belongs to. Never echoed back or logged. */
  accountUsername?: string;
  /**
   * The Bitbucket Data Center server base URL the remote lives under (`https://host[/context]`);
   * required for `bitbucket-datacenter`, ignored for every other provider.
   */
  serverUrl?: string;
}

/**
 * A remote URL this route will hand to the worker: an `http(s)://` URL or a scp-style `git@host:path`
 * reference with no whitespace or shell metacharacters. Mirrors the domain's own check
 * (`ListRemoteBranchesUseCase`) so a malformed URL is refused here without a worker round trip.
 */
const VALID_REMOTE_URL_PATTERN = /^(?:https?:\/\/|git@)[^\s;|&`$]+$/;

/**
 * Registers `POST /api/git/remote-branches` — lists a remote's branches and default branch with a
 * token the user has typed but not yet submitted, so the connect, import, and initialize forms can
 * offer the real branches and report a wrong token, a missing repository, or a refused host before
 * anything is saved.
 *
 * A POST, with the token in the body, so the token never appears in a URL, an access log, or a
 * browser history entry; the query string is refused outright. Any authenticated user may call it
 * (import has no project yet to check a role against); it stores nothing and reveals only what the
 * caller's own token can already read. The `ls-remote` runs in the git-worker, under its egress
 * allowlist and SSRF guard, and the git rate limit applies as for connect and import.
 *
 * @param app - The Fastify instance the endpoint is registered on.
 */
export async function gitRemoteBranchesRoutes(app: FastifyInstance): Promise<void> {
  app.post<{ Body: GitRemoteBranchesBody }>(
    '/api/git/remote-branches',
    {
      config: {
        rateLimit: {
          max: app.config.git.rateLimitMax,
          timeWindow: app.config.git.rateLimitWindow,
        },
      },
      schema: {
        // `maxProperties: 0` rather than `additionalProperties: false`: Fastify's validator strips
        // unknown properties under the latter instead of refusing them, which would quietly accept a
        // token placed in the URL.
        querystring: { type: 'object', maxProperties: 0 },
        body: {
          type: 'object',
          required: ['provider', 'remoteUrl', 'token'],
          properties: {
            provider: { type: 'string', enum: [...GIT_PROVIDERS] },
            remoteUrl: { type: 'string', minLength: 1 },
            token: { type: 'string', minLength: 1 },
            accountUsername: { type: 'string', maxLength: GIT_ACCOUNT_USERNAME_MAX_LENGTH },
            serverUrl: { type: 'string', minLength: 1, maxLength: GIT_SERVER_URL_MAX_LENGTH },
          },
        },
      },
    },
    async (request, reply) => {
      const { provider, remoteUrl, token, accountUsername, serverUrl } = request.body;
      if (!VALID_REMOTE_URL_PATTERN.test(remoteUrl)) {
        return sendGitErrorResponse(reply, 'ValidationError');
      }

      let result;
      try {
        result = await request.server.stores.gitWorkerClient.listRemoteBranches({
          provider,
          remoteUrl,
          token,
          ...(accountUsername === undefined ? {} : { accountUsername }),
          ...(serverUrl === undefined ? {} : { serverUrl }),
        });
      } catch (error) {
        if (error instanceof GitWorkerTransportError) {
          return sendGitWorkerUnavailableResponse(reply);
        }
        throw error;
      }

      if (!result.ok) {
        return sendGitErrorResponse(reply, result.error);
      }

      const dto: RemoteBranchListDto = {
        defaultBranch: result.data.defaultBranch,
        branches: [...result.data.branches],
      };
      return reply.status(200).send(dto);
    },
  );
}
