import { GitProvider } from '../../value-objects/project/git-provider';
import { DomainError } from '../../errors/domain-error';
import { ValidationError } from '../../errors/common/validation-error';
import { Result } from '../../types/result';

/**
 * Who a credential authenticates as, and where: its validated provider, stored account username, git
 * username, and (Bitbucket Data Center only) the server the repository lives on.
 */
export interface GitCredentialIdentity {
  /** The validated hosting provider. */
  readonly provider: GitProvider;
  /** The account username to store with the token, or null when the provider takes none. */
  readonly accountUsername: string | null;
  /** The username git presents with the token on an HTTP Basic challenge. */
  readonly username: string;
  /** The normalized self-hosted server base URL, or null when the provider takes none. */
  readonly serverUrl: string | null;
}

/**
 * Validates a caller-supplied provider, optional account username and optional server URL,
 * turning the thrown `ValidationError` of any of them into a returned refusal (use cases never throw
 * for control flow).
 *
 * @param providerName - The provider name the caller supplied.
 * @param rawAccountUsername - The account username the caller supplied, if any.
 * @param rawServerUrl - The self-hosted server base URL the caller supplied, if any.
 * @param remoteUrl - The repository URL, which must live under a required server URL.
 * @returns The resolved identity, or the {@link ValidationError} for an unknown provider, an
 *   unusable account username, or a missing/malformed server URL.
 */
export function resolveGitCredentialIdentity(
  providerName: string,
  rawAccountUsername: string | null | undefined,
  rawServerUrl: string | null | undefined,
  remoteUrl: string,
): Result<GitCredentialIdentity, DomainError> {
  try {
    const provider = GitProvider.create(providerName);
    const accountUsername = provider.accountUsernameFor(rawAccountUsername);
    const serverUrl = provider.serverUrlFor(rawServerUrl, remoteUrl);
    return {
      success: true,
      value: { provider, accountUsername, username: provider.credentialUsername(accountUsername), serverUrl },
    };
  } catch (error) {
    if (error instanceof ValidationError) return { success: false, error };
    throw error;
  }
}

/**
 * The optional `serverUrl` member of a git port input, present only when the connection named a
 * self-hosted server — so the input of every other provider stays exactly as it was.
 *
 * @param serverUrl - The normalized server base URL, or null/undefined for none.
 * @returns `{ serverUrl }` when one is set, otherwise an empty object to spread.
 */
export function serverUrlField(serverUrl: string | null | undefined): { serverUrl?: string } {
  return serverUrl === null || serverUrl === undefined ? {} : { serverUrl };
}
