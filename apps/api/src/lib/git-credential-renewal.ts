import { setTimeout as sleep } from 'node:timers/promises';
import type { ProjectId } from '@asciidocollab/domain';
import {
  gitTokenState,
  type GitCredentialRenewalClaim,
  type PrismaGitCredentialRenewals,
  type RenewedGitTokens,
} from '@asciidocollab/infrastructure';
import type { GitCredentialRenewalOutcome } from '@asciidocollab/shared';
import { isGitOAuthProviderConfigured, isGitOAuthProviderName, type GitOAuthConfig } from '../config/schema-git';
import { refreshAccessToken } from './git-oauth';

/** How long a caller waits for a renewal somebody else has begun. */
const MAX_WAIT_MS = 12_000;

/** How often it looks whether that renewal is done. */
const POLL_INTERVAL_MS = 200;

/** How often storing renewed tokens is tried. The provider has already voided the old ones by then. */
const STORE_ATTEMPTS = 5;

/** Everything {@link GitCredentialRenewal} works with. */
export interface GitCredentialRenewalDeps {
  /** Hands out the right to renew, and stores the outcome. */
  readonly renewals: Pick<PrismaGitCredentialRenewals, 'lifetimeOf' | 'claim' | 'complete' | 'forgetRefused' | 'release'>;
  /** The OAuth apps connections are made through. */
  readonly oauth: GitOAuthConfig;
  /** Where failures are reported. Never given a token or a provider's answer. */
  readonly logger: { warn(fields: Record<string, unknown>, message: string): void; error(fields: Record<string, unknown>, message: string): void };
  /** How long to wait for somebody else's renewal; overridden only by tests. */
  readonly maxWaitMs?: number;
}

/**
 * Renews the access tokens of guided connections, which GitLab and Bitbucket Cloud let expire after two
 * hours. It runs in the API, although the git worker is what needs the tokens: only the API holds the
 * OAuth client secrets, and it already calls the token endpoints when a connection is made.
 */
export class GitCredentialRenewal {
  /** @param deps - The credential table, the OAuth apps and a logger. */
  constructor(private readonly deps: GitCredentialRenewalDeps) {}

  /**
   * Makes sure that a project's stored token can be used for a while, renewing it if needed. May be
   * called any number of times at once, by any number of processes: one renews, the others wait for it.
   *
   * @param projectId - The project whose token is about to be used.
   * @returns `usable` when the stored token works, also because there is nothing to renew; `refused`
   *   when it has expired and the provider does not renew it; `unavailable` when it has expired and that
   *   could not be found out.
   */
  async renew(projectId: ProjectId): Promise<GitCredentialRenewalOutcome> {
    const { renewals } = this.deps;
    const giveUpAt = Date.now() + (this.deps.maxWaitMs ?? MAX_WAIT_MS);
    for (;;) {
      const lifetime = await renewals.lifetimeOf(projectId);
      // No credential at all is for the caller to find out, in its own words.
      const state = lifetime === null ? 'valid' : gitTokenState(lifetime, new Date());
      if (lifetime === null || state === 'valid') return 'usable';
      if (!lifetime.renewable) return state === 'expired' ? 'refused' : 'usable';

      const claim = await renewals.claim(projectId, new Date());
      if (claim !== null) {
        const answered = await this.renewUnderClaim(projectId, claim);
        // Whatever is stored by now, by this call or by a user who connected anew, is what counts.
        const stored = await renewals.lifetimeOf(projectId);
        if (stored === null || gitTokenState(stored, new Date()) !== 'expired') return 'usable';
        return answered && !stored.renewable ? 'refused' : 'unavailable';
      }
      if (Date.now() >= giveUpAt) return state === 'due' ? 'usable' : 'unavailable';
      // Not used in the meantime even if it still works: the renewal under way may end it any moment.
      await sleep(POLL_INTERVAL_MS);
    }
  }

  /** Asks the provider once. Returns whether it answered, one way or the other. */
  private async renewUnderClaim(projectId: ProjectId, claim: GitCredentialRenewalClaim): Promise<boolean> {
    const { renewals, oauth, logger } = this.deps;
    const { provider } = claim;
    const context = { projectId: projectId.value, provider };
    if (!isGitOAuthProviderName(provider) || !isGitOAuthProviderConfigured(oauth[provider])) {
      logger.error(context, 'cannot renew a git access token: guided connections are no longer configured for this provider');
      await renewals.release(projectId, claim);
      return false;
    }

    const { tokenUrl, clientId, clientSecret, redirectUri } = oauth[provider];
    const refreshed = await refreshAccessToken({ tokenUrl, clientId, clientSecret, redirectUri, refreshToken: claim.refreshToken });
    if (refreshed.success) {
      await this.store(projectId, claim, refreshed.value);
      return true;
    }
    if (refreshed.error === 'grant_refused') {
      logger.warn(context, 'the provider refused to renew a git access token; the repository has to be connected again');
      await renewals.forgetRefused(projectId, claim);
      return true;
    }
    logger.error({ ...context, reason: refreshed.error }, 'could not renew a git access token');
    await renewals.release(projectId, claim);
    return false;
  }

  /**
   * Stores renewed tokens, trying again when the database fails: they exist nowhere else, and without
   * them the user would have to connect again.
   */
  private async store(projectId: ProjectId, claim: GitCredentialRenewalClaim, tokens: RenewedGitTokens): Promise<void> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        await this.deps.renewals.complete(projectId, claim, tokens);
        return;
      } catch (error) {
        if (attempt >= STORE_ATTEMPTS) throw error;
        await sleep(attempt * POLL_INTERVAL_MS);
      }
    }
  }
}
