/**
 * A stored git credential as the execution-time decrypt path hands it back — the structural shape of
 * `PrismaGitCredentialStore.loadDecrypted`'s result (`@asciidocollab/infrastructure`), named here so
 * every handler and op fn depends on one shape (and tests on a plain fake) rather than on the adapter.
 * The plaintext `token` is transient: used for the job at hand, never logged or persisted.
 */
export interface DecryptedCredential {
  /** The plaintext access token. */
  readonly token: string;
  /** The non-sensitive display fragment of the token, or null. */
  readonly tokenHint: string | null;
  /**
   * The account username stored with the token (a Bitbucket Data Center personal token's owner), or
   * null when the provider authenticates by token alone. Not a secret, but never logged.
   */
  readonly accountUsername: string | null;
  /**
   * The Bitbucket Data Center server base URL the connection named, or null for every other
   * provider. Lets the egress guard reach that one server (see `RemoteEgressGuard`).
   */
  readonly serverUrl: string | null;
}
