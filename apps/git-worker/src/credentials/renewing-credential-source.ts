import {
  RepositoryConnectionExpiredError,
  RepositoryUnreachableError,
  type DomainError,
  type GitRepositoryRepository,
  type ProjectId,
  type Result,
} from '@asciidocollab/domain';
import { gitTokenState, type GitTokenLifetime } from '@asciidocollab/infrastructure';
import type { GitCredentialRenewalOutcome, GitErrorCode } from '@asciidocollab/shared';
import type { DecryptedCredential } from '../dispatch/decrypted-credential.js';

/** Hands out a project's credential, decrypted, for the git command or provider call at hand. */
export interface CredentialSource {
  /**
   * Reads back and decrypts the stored credential for a project.
   *
   * @param projectId - The project whose credential to decrypt.
   * @returns The decrypted credential, or null if the project has none.
   */
  loadDecrypted(projectId: ProjectId): Promise<DecryptedCredential | null>;
}

/**
 * Thrown in place of a credential that has expired and could not be renewed. Stops the work that asked
 * for it, wherever that is, and is turned into an ordinary refusal by the operation dispatcher or by
 * {@link withCredentialRefusalAsResult}.
 */
export class CredentialNotUsableError extends Error {
  /** @param refusal - What to tell whoever asked for the work. */
  constructor(readonly refusal: RepositoryConnectionExpiredError | RepositoryUnreachableError) {
    super(refusal.message);
    this.name = 'CredentialNotUsableError';
  }

  /** The code a queued operation records for the refusal. */
  get errorCode(): GitErrorCode {
    return this.refusal instanceof RepositoryConnectionExpiredError ? 'connection_expired' : 'repository_unreachable';
  }
}

/** Everything {@link createRenewingCredentialSource} needs. */
export interface RenewingCredentialSourceDeps {
  /** Reads and decrypts the stored credential. */
  readonly store: CredentialSource;
  /** Reads how long the stored token works. */
  readonly renewals: { lifetimeOf(projectId: ProjectId): Promise<GitTokenLifetime | null> };
  /** Asks the API to renew the stored token. */
  readonly renewer: { renew(projectId: ProjectId): Promise<GitCredentialRenewalOutcome> };
  /** Marks a repository whose connection has expired, so that the user is told and no sweep keeps trying. */
  readonly gitRepositoryRepository: Pick<GitRepositoryRepository, 'markNeedsReauthUnlessConflicted'>;
  /** Where a renewal that could not be asked for is reported. */
  readonly logger: { error(fields: Record<string, unknown>, message: string): void };
}

/**
 * Wraps the credential store so that a token about to run out is renewed before it is handed out. The
 * worker holds no OAuth client secret: it asks the API, which does, and then reads the renewed token
 * from the database. A token that does not run out, which is every token a user has typed in, never
 * involves the API.
 *
 * @param deps - The store, the token's lifetime, the API and the repository links.
 * @returns A source whose `loadDecrypted` throws {@link CredentialNotUsableError} when the token has
 *   expired and there is no new one.
 */
export function createRenewingCredentialSource(deps: RenewingCredentialSourceDeps): CredentialSource {
  async function askForRenewal(projectId: ProjectId): Promise<GitCredentialRenewalOutcome> {
    try {
      return await deps.renewer.renew(projectId);
    } catch (error) {
      deps.logger.error({ projectId: projectId.value, err: error }, 'could not ask the API to renew a git access token');
      return 'unavailable';
    }
  }

  return {
    async loadDecrypted(projectId) {
      const lifetime = await deps.renewals.lifetimeOf(projectId);
      const state = lifetime === null ? 'valid' : gitTokenState(lifetime, new Date());
      if (state !== 'valid') {
        const outcome = await askForRenewal(projectId);
        if (outcome === 'refused') {
          await deps.gitRepositoryRepository.markNeedsReauthUnlessConflicted(projectId);
          throw new CredentialNotUsableError(new RepositoryConnectionExpiredError());
        }
        // Better to use the last minutes of the old token than to fail over an API that is restarting.
        if (outcome === 'unavailable' && state === 'expired') {
          throw new CredentialNotUsableError(new RepositoryUnreachableError());
        }
      }
      return deps.store.loadDecrypted(projectId);
    },
  };
}

/**
 * Makes a credential source answer null instead of throwing, for work on a provider's webhooks: it is
 * never what the user asked for, and is done without or tried again later.
 *
 * @param source - The source to ask.
 * @returns A source that treats an unusable credential as a missing one.
 */
export function orNoCredential(source: CredentialSource): CredentialSource {
  return {
    async loadDecrypted(projectId) {
      try {
        return await source.loadDecrypted(projectId);
      } catch (error) {
        if (error instanceof CredentialNotUsableError) return null;
        throw error;
      }
    },
  };
}

/**
 * Decorates an internal-RPC op fn so that an unusable credential is answered like any other refusal. A
 * queued operation needs no such thing: the dispatcher records the refusal.
 *
 * @param run - The op fn.
 * @returns The decorated op fn.
 */
export function withCredentialRefusalAsResult<Request, Value>(
  run: (request: Request) => Promise<Result<Value, DomainError>>,
): (request: Request) => Promise<Result<Value, DomainError>> {
  return async (request) => {
    try {
      return await run(request);
    } catch (error) {
      if (error instanceof CredentialNotUsableError) return { success: false, error: error.refusal };
      throw error;
    }
  };
}
