import { ValidationError } from '../../errors/common/validation-error';
import { findGitProviderStrategy, GitProviderStrategy } from './git-provider-strategies';

/** Longest account username accepted with a credential — generous for any username or slug. */
const ACCOUNT_USERNAME_MAX_LENGTH = 255;

/**
 * Whether a string holds any C0 control character or DEL — none can appear in a username git
 * presents on one line.
 */
function containsControlCharacter(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7F) return true;
  }
  return false;
}

/**
 * Represents a supported Git hosting provider.
 * Restricts valid values to 'github', 'gitlab', 'bitbucket' (Bitbucket Cloud — its original name,
 * kept so existing connections keep their meaning) or 'bitbucket-datacenter' (self-hosted Bitbucket
 * Data Center). Every provider-specific rule is delegated to the provider's
 * {@link GitProviderStrategy}.
 */
export class GitProvider {
  private constructor(private readonly _strategy: GitProviderStrategy) {}

  /**
   * Creates a new GitProvider instance after validating the input.
   *
   * @param value - The git provider name; must be 'github', 'gitlab', 'bitbucket', or 'bitbucket-datacenter'.
   * @returns A new GitProvider instance.
   * @throws {ValidationError} If the value is not a recognized git provider.
   */
  static create(value: string): GitProvider {
    const strategy = findGitProviderStrategy(value);
    if (strategy === undefined) {
      throw new ValidationError(`Invalid GitProvider: ${value}`);
    }
    return new GitProvider(strategy);
  }

  /** @returns The raw git provider name string. */
  get value(): string {
    return this._strategy.name;
  }

  /** @returns The provider's per-provider rules. */
  get strategy(): GitProviderStrategy {
    return this._strategy;
  }

  /**
   * Whether a connection to this provider may carry the account username the token belongs to
   * (only Bitbucket Data Center, whose personal tokens are presented with their owner's username).
   *
   * @returns True when the provider takes an account username.
   */
  get acceptsAccountUsername(): boolean {
    return this._strategy.acceptsAccountUsername;
  }

  /**
   * Normalizes the account username a caller supplied with a credential into what is stored with it.
   *
   * @param raw - The username as the caller typed it, or absent.
   * @returns The trimmed username when this provider {@link GitProvider.acceptsAccountUsername} and
   *   it is non-blank; null otherwise (a provider that never takes one stores none).
   * @throws {ValidationError} When the username is longer than 255 characters or contains a control
   *   character — git reads the Basic-auth username as one line, so it could not be presented as typed.
   */
  accountUsernameFor(raw?: string | null): string | null {
    if (!this.acceptsAccountUsername) return null;
    const trimmed = raw?.trim() ?? '';
    if (trimmed.length === 0) return null;
    if (trimmed.length > ACCOUNT_USERNAME_MAX_LENGTH || containsControlCharacter(trimmed)) {
      throw new ValidationError('Invalid account username');
    }
    return trimmed;
  }

  /**
   * Whether a connection to this provider names its self-hosted server (only Bitbucket Data Center).
   *
   * @returns True when the provider requires a server base URL.
   */
  get requiresServerUrl(): boolean {
    return this._strategy.requiresServerUrl;
  }

  /**
   * Validates and normalizes the server base URL a connection supplied, against its repository URL.
   *
   * @param raw - The server base URL as the caller typed it, or absent.
   * @param remoteUrl - The repository URL of the connection.
   * @returns The normalized server base URL when this provider {@link GitProvider.requiresServerUrl};
   *   null otherwise (a provider that takes none stores none).
   * @throws {ValidationError} When the provider requires a server URL and it is missing, malformed,
   *   not HTTPS, or the repository URL is not an `/scm/` clone URL under it.
   */
  serverUrlFor(raw: string | null | undefined, remoteUrl: string): string | null {
    return this._strategy.serverUrlFor(raw, remoteUrl);
  }

  /**
   * The username git presents alongside the access token when the remote challenges for HTTP Basic
   * auth. Never itself a secret, but an account username is still kept out of logs by its callers.
   *
   * @param accountUsername - The account username stored with the credential, if any. Honoured only
   *   by a provider that {@link GitProvider.acceptsAccountUsername}; blank counts as absent.
   * @returns The account username when this provider takes one and it is set, otherwise the
   *   provider's documented fixed token username.
   */
  credentialUsername(accountUsername?: string | null): string {
    const trimmed = accountUsername?.trim() ?? '';
    return this._strategy.credentialUsername(this.acceptsAccountUsername && trimmed.length > 0 ? trimmed : null);
  }

  /**
   * Compares this GitProvider with another value for equality.
   *
   * @param other - The value to compare against.
   * @returns True if both are GitProvider instances with the same value.
   */
  equals(other: unknown): boolean {
    return other instanceof GitProvider && this.value === other.value;
  }
}
