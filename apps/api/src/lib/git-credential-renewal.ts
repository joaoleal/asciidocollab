import { setTimeout as sleep } from 'node:timers/promises';
import type { ProjectId } from '@asciidocollab/domain';
import {
  GIT_RENEWAL_CLAIM_LAPSE_MS,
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

/**
 * How often storing renewed tokens is tried before the request is answered. The provider has already
 * voided the old ones by then.
 */
const STORE_ATTEMPTS = 5;

/** How storing renewed tokens goes on in the background once the request has been answered. */
export interface GitTokenStoreRetry {
  /** The pause between two attempts. */
  readonly intervalMs: number;
  /** How long after the request it is given up. */
  readonly giveUpAfterMs: number;
}

/**
 * Tried every two seconds, so the tokens are in as soon as the database is back; given up after ten
 * minutes, when a database that has not come back is somebody's incident anyway. The claim is held all
 * the while (see {@link CLAIM_HOLD_MARGIN_MS}).
 */
const DEFAULT_STORE_RETRY: GitTokenStoreRetry = { intervalMs: 2000, giveUpAfterMs: 10 * 60 * 1000 };

/**
 * How long before its claim would lapse a renewal still storing tokens stops trying, unless it could
 * hold the claim again. A lapsed claim may be taken by another renewal, which would send the refresh
 * token the provider has already voided; storing after that would only overwrite what that one found.
 */
const CLAIM_HOLD_MARGIN_MS = 10_000;

/** Everything {@link GitCredentialRenewal} works with. */
export interface GitCredentialRenewalDeps {
  /** Hands out the right to renew, and stores the outcome. */
  readonly renewals: Pick<PrismaGitCredentialRenewals, 'lifetimeOf' | 'claim' | 'complete' | 'forgetRefused' | 'release' | 'holdClaim'>;
  /** The OAuth apps connections are made through. */
  readonly oauth: GitOAuthConfig;
  /** Where failures are reported. Never given a token or a provider's answer. */
  readonly logger: { warn(fields: Record<string, unknown>, message: string): void; error(fields: Record<string, unknown>, message: string): void };
  /** How long to wait for somebody else's renewal; overridden only by tests. */
  readonly maxWaitMs?: number;
  /** How storing renewed tokens goes on after the request was answered; overridden only by tests. */
  readonly storeRetry?: GitTokenStoreRetry;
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
      if (await this.store(projectId, claim, refreshed.value)) return true;
      // The provider has ended the old tokens, so these are the connection now. Answering must not wait
      // for the database, and must not fail: they go on being stored after the answer.
      logger.error(context, 'renewed git tokens could not be stored yet; still trying, as the provider has already ended the old ones');
      void this.keepStoring(projectId, claim, refreshed.value);
      return false;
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
   * Stores renewed tokens, trying again a few times when the database fails: they exist nowhere else,
   * and without them the user would have to connect again.
   *
   * @returns Whether they were stored.
   */
  private async store(projectId: ProjectId, claim: GitCredentialRenewalClaim, tokens: RenewedGitTokens): Promise<boolean> {
    for (let attempt = 1; ; attempt += 1) {
      // Not stored because the claim is no longer this one (the credential was replaced): there is
      // nothing left to store them for, which is settled too.
      if ((await this.tryToComplete(projectId, claim, tokens)) !== 'failed') return true;
      if (attempt >= STORE_ATTEMPTS) return false;
      await sleep(attempt * POLL_INTERVAL_MS);
    }
  }

  /**
   * Goes on storing renewed tokens after the request was answered. The claim is held meanwhile (stamped
   * anew after every failed attempt), so that nobody sends the provider the refresh token it has already
   * voided; it stops before the claim could lapse when it cannot be held. Tokens that are not stored are
   * lost: that is said loudly, also when another renewal took the claim, and a claim still held is
   * released so the next renewal finds that out at once instead of waiting for it to lapse. Its timers
   * do not hold the process open, so a shutdown loses the tokens too.
   */
  private async keepStoring(projectId: ProjectId, claim: GitCredentialRenewalClaim, tokens: RenewedGitTokens): Promise<void> {
    const { logger, renewals } = this.deps;
    const { intervalMs, giveUpAfterMs } = this.deps.storeRetry ?? DEFAULT_STORE_RETRY;
    const context = { projectId: projectId.value, provider: claim.provider };
    const giveUpAt = Date.now() + giveUpAfterMs;
    let heldUntil = claim.claimedAt.getTime() + GIT_RENEWAL_CLAIM_LAPSE_MS - CLAIM_HOLD_MARGIN_MS;
    let stillHeld = true;
    while (stillHeld && Date.now() < Math.min(giveUpAt, heldUntil)) {
      await sleep(intervalMs, undefined, { ref: false });
      const outcome = await this.tryToComplete(projectId, claim, tokens);
      if (outcome === 'stored') {
        logger.warn(context, 'renewed git tokens were stored after all');
        return;
      }
      if (outcome === 'claim_lost') {
        stillHeld = false;
        continue;
      }
      const now = new Date();
      const held = await this.tryToHold(projectId, claim, now);
      if (held === 'held') heldUntil = now.getTime() + GIT_RENEWAL_CLAIM_LAPSE_MS - CLAIM_HOLD_MARGIN_MS;
      if (held === 'claim_lost') stillHeld = false;
    }
    // The claim is let go before the loss is said, so that whoever reads the log can renew at once.
    if (stillHeld) {
      try {
        await renewals.release(projectId, claim);
      } catch (error) {
        logger.error({ ...context, errorName: errorName(error) }, 'could not release the claim on a git token renewal; it lapses by itself');
      }
    }
    logger.error(
      { ...context, claimTakenOver: !stillHeld },
      'renewed git tokens were lost: they could not be stored, and the provider has already ended the old ones; the repository has to be connected again',
    );
  }

  /** Stamps the claim anew; `failed` when the database could not be reached. */
  private async tryToHold(projectId: ProjectId, claim: GitCredentialRenewalClaim, now: Date): Promise<'held' | 'claim_lost' | 'failed'> {
    try {
      return (await this.deps.renewals.holdClaim(projectId, claim, now)) ? 'held' : 'claim_lost';
    } catch {
      return 'failed';
    }
  }

  /**
   * One attempt at storing renewed tokens: `claim_lost` when no row was the claim's any more. Only the
   * error's name is logged: its message may quote the query.
   */
  private async tryToComplete(
    projectId: ProjectId,
    claim: GitCredentialRenewalClaim,
    tokens: RenewedGitTokens,
  ): Promise<'stored' | 'claim_lost' | 'failed'> {
    try {
      return (await this.deps.renewals.complete(projectId, claim, tokens)) ? 'stored' : 'claim_lost';
    } catch (error) {
      this.deps.logger.warn(
        { projectId: projectId.value, provider: claim.provider, errorName: errorName(error) },
        'could not store renewed git tokens',
      );
      return 'failed';
    }
  }
}

/** The name of whatever was thrown, never its message. */
function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}
