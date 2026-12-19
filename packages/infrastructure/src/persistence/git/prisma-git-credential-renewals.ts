import { randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import type { ProjectId } from '@asciidocollab/domain';
import type { SessionEncryption } from '../../services/session-encryption';
import { fromGitProviderColumn } from './git-provider-column';

/**
 * How long before it runs out an access token is renewed. Long enough for an ordinary git command to
 * finish with the token it started with; short, because a renewal may end the old token at once and
 * with it whatever still uses it.
 */
export const GIT_TOKEN_RENEWAL_MARGIN_MS = 5 * 60 * 1000;

/**
 * After how long a renewal that was begun and never finished no longer keeps others from trying. Far
 * above the time one request to a provider is given.
 */
export const ABANDONED_CLAIM_AFTER_MS = 60 * 1000;

/** What is known about how long a project's access token works. */
export interface GitTokenLifetime {
  /** When the token stops working, or null when it does not, or nobody said. */
  readonly expiresAt: Date | null;
  /** Whether there is something to renew it with. */
  readonly renewable: boolean;
}

/** The right to renew one project's token, held by one process at a time. */
export interface GitCredentialRenewalClaim {
  /** Identifies this renewal, so that a later one is never mistaken for it. */
  readonly claimId: string;
  /** The provider the token is from, by its domain name. */
  readonly provider: string;
  /** The plaintext refresh token. Transient: sent to the provider, never logged. */
  readonly refreshToken: string;
  /** When the claim was taken; it lapses {@link ABANDONED_CLAIM_AFTER_MS} later unless held. */
  readonly claimedAt: Date;
}

/** What a provider hands out on a renewal. */
export interface RenewedGitTokens {
  /** The new plaintext access token. */
  readonly accessToken: string;
  /** The new plaintext refresh token, or null when the old one stays valid. */
  readonly refreshToken: string | null;
  /** When the new access token stops working, or null when the provider did not say. */
  readonly expiresAt: Date | null;
}

/**
 * Whether a token has to be renewed before it is used.
 *
 * @param lifetime - What is known about the token.
 * @param now - The current time.
 * @returns `valid` when it can be used as it is, `due` when it still works but not for long, and
 *   `expired` when it no longer does.
 */
export function gitTokenState(lifetime: GitTokenLifetime, now: Date): 'valid' | 'due' | 'expired' {
  if (lifetime.expiresAt === null) return 'valid';
  const remainingMs = lifetime.expiresAt.getTime() - now.getTime();
  if (remainingMs <= 0) return 'expired';
  return remainingMs > GIT_TOKEN_RENEWAL_MARGIN_MS ? 'valid' : 'due';
}

/**
 * The renewal side of the `GitCredential` table. Providers accept a refresh token only once, so two
 * renewals at the same time would end the connection: whoever wants to renew takes a claim first, by a
 * conditional update that only one process can win. The claim is not a lock: one left behind by a
 * process that died lapses, and replacing the credential voids it.
 */
export class PrismaGitCredentialRenewals {
  /**
   * @param prisma - The Prisma client used for database operations.
   * @param encryption - The service the credential store encrypts with.
   */
  constructor(
    private readonly prisma: PrismaClient,
    private readonly encryption: SessionEncryption,
  ) {}

  /**
   * Reads how long a project's token works, without decrypting anything.
   *
   * @param projectId - The project whose token is about to be used.
   * @returns The token's lifetime, or null when the project has no credential.
   */
  async lifetimeOf(projectId: ProjectId): Promise<GitTokenLifetime | null> {
    const row = await this.prisma.gitCredential.findUnique({
      where: { projectId: projectId.value },
      select: { tokenExpiresAt: true, encryptedRefreshToken: true },
    });
    return row === null ? null : { expiresAt: row.tokenExpiresAt, renewable: row.encryptedRefreshToken !== null };
  }

  /**
   * Takes the right to renew a project's token, if it is due and nobody else is renewing it.
   *
   * @param projectId - The project whose token to renew.
   * @param now - The current time.
   * @returns The claim with what the provider has to be sent, or null when there is nothing to renew
   *   or somebody else is at it.
   */
  async claim(projectId: ProjectId, now: Date): Promise<GitCredentialRenewalClaim | null> {
    const claimId = randomUUID();
    const { count } = await this.prisma.gitCredential.updateMany({
      where: {
        projectId: projectId.value,
        encryptedRefreshToken: { not: null },
        tokenExpiresAt: { lte: new Date(now.getTime() + GIT_TOKEN_RENEWAL_MARGIN_MS) },
        OR: [{ renewalClaimedAt: null }, { renewalClaimedAt: { lt: new Date(now.getTime() - ABANDONED_CLAIM_AFTER_MS) } }],
      },
      data: { renewalClaimId: claimId, renewalClaimedAt: now },
    });
    if (count === 0) return null;
    const row = await this.prisma.gitCredential.findFirst({ where: { projectId: projectId.value, renewalClaimId: claimId } });
    if (row === null || row.encryptedRefreshToken === null) return null;
    return {
      claimId,
      provider: fromGitProviderColumn(row.provider).value,
      refreshToken: this.encryption.decrypt(row.encryptedRefreshToken),
      claimedAt: now,
    };
  }

  /**
   * Stores renewed tokens and ends the claim, both at once. Does nothing when the credential has been
   * replaced or removed since: these tokens belong to a connection that is no longer the project's.
   *
   * @param projectId - The project whose token was renewed.
   * @param claim - The claim it was renewed under.
   * @param tokens - What the provider handed out. The hint shown to the user is left as it is, as it
   *   identifies the connection and these tokens change every few hours.
   * @returns Whether they were stored: false when the claim is no longer this one, because the
   *   credential was replaced or removed, or the claim lapsed and another renewal took it.
   */
  async complete(projectId: ProjectId, claim: GitCredentialRenewalClaim, tokens: RenewedGitTokens): Promise<boolean> {
    return this.settle(projectId, claim, {
      encryptedToken: this.encryption.encrypt(tokens.accessToken),
      ...(tokens.refreshToken === null ? {} : { encryptedRefreshToken: this.encryption.encrypt(tokens.refreshToken) }),
      tokenExpiresAt: tokens.expiresAt,
    });
  }

  /**
   * Forgets a refresh token the provider refused, so that it is not offered again, and ends the claim.
   *
   * @param projectId - The project whose token could not be renewed.
   * @param claim - The claim the attempt was made under.
   */
  async forgetRefused(projectId: ProjectId, claim: GitCredentialRenewalClaim): Promise<void> {
    await this.settle(projectId, claim, { encryptedRefreshToken: null });
  }

  /**
   * Ends a claim without a result, so that the next attempt need not wait for it to lapse.
   *
   * @param projectId - The project whose token is still to be renewed.
   * @param claim - The claim to give up.
   */
  async release(projectId: ProjectId, claim: GitCredentialRenewalClaim): Promise<void> {
    await this.settle(projectId, claim, {});
  }

  /**
   * Keeps a claim from lapsing while its holder is still at it, by stamping it anew.
   *
   * @param projectId - The project whose token is being renewed.
   * @param claim - The claim to hold.
   * @param now - The current time, from which the claim lapses again.
   * @returns Whether the claim is still this one; false when another renewal took it after it lapsed,
   *   or the credential was replaced.
   */
  async holdClaim(projectId: ProjectId, claim: GitCredentialRenewalClaim, now: Date): Promise<boolean> {
    const { count } = await this.prisma.gitCredential.updateMany({
      where: { projectId: projectId.value, renewalClaimId: claim.claimId },
      data: { renewalClaimedAt: now },
    });
    return count > 0;
  }

  private async settle(
    projectId: ProjectId,
    claim: GitCredentialRenewalClaim,
    data: Prisma.GitCredentialUpdateManyMutationInput,
  ): Promise<boolean> {
    const { count } = await this.prisma.gitCredential.updateMany({
      where: { projectId: projectId.value, renewalClaimId: claim.claimId },
      data: { ...data, renewalClaimId: null, renewalClaimedAt: null },
    });
    return count > 0;
  }
}
