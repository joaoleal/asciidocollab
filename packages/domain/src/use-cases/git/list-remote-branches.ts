import { GitReadPort, GitRemoteBranchListing } from '../../ports/git/git-command-runner';
import { DomainError } from '../../errors/domain-error';
import { ValidationError } from '../../errors/common/validation-error';
import { Result } from '../../types/result';
import { gitRemoteUrlCarriesCredentials, isValidGitRemoteUrl } from '../../value-objects/git/git-remote-url';
import { RemoteUrlHasCredentialsError } from '../../errors/git/remote-url-has-credentials';
import { resolveGitCredentialIdentity, serverUrlField } from './git-credential-identity';

/** Everything `ListRemoteBranchesUseCase.execute` needs to list a remote's branches. */
export interface ListRemoteBranchesInput {
  /** The git hosting provider the remote belongs to; decides the username the token is presented with. */
  readonly provider: string;
  /** The remote repository's URL, as the user typed it. */
  readonly remoteUrl: string;
  /** The plaintext access token to authenticate with. Used for this one probe, never stored. */
  readonly token: string;
  /** The account username a Bitbucket Data Center personal token belongs to; ignored by other providers. */
  readonly accountUsername?: string | null;
}

/**
 * Lists a remote's branches and default branch with a token the user has typed but not yet
 * submitted, so the connect, import, and initialize forms can offer the real branches — and report
 * a wrong token, a missing repository, or a refused host — before anything is saved.
 *
 * Not gated on a project role: the import form has no project yet, and the probe stores nothing
 * and reveals only what the caller's own token can already read. The runner's egress allowlist and
 * SSRF guard decide which hosts may be contacted at all.
 */
export class ListRemoteBranchesUseCase {
  /** @param commandRunner - Runs the authenticated `ls-remote` probe against the remote. */
  constructor(private readonly commandRunner: GitReadPort) {}

  /**
   * Lists the remote's branches.
   *
   * @param input - The provider, remote URL, and the token (plus any account username) to read it with.
   * @returns The branches and default branch; a {@link ValidationError} for an unknown provider, a
   *   malformed URL, account username or server URL, or an empty token (the remote is then never contacted); or
   *   the runner's own refusal — unreachable, host not allowed, repository not found, token
   *   rejected, or token lacking access.
   */
  async execute(input: ListRemoteBranchesInput): Promise<Result<GitRemoteBranchListing, DomainError>> {
    if (gitRemoteUrlCarriesCredentials(input.remoteUrl)) {
      return { success: false, error: new RemoteUrlHasCredentialsError() };
    }
    if (!isValidGitRemoteUrl(input.remoteUrl)) {
      return { success: false, error: new ValidationError('Invalid Git remote URL') };
    }
    if (input.token.length === 0) {
      return { success: false, error: new ValidationError('An access token is required') };
    }
    const identity = resolveGitCredentialIdentity(input.provider, input.accountUsername, input.remoteUrl);
    if (!identity.success) return identity;
    return this.commandRunner.listRemoteBranches({
      remoteUrl: input.remoteUrl,
      token: input.token,
      username: identity.value.username,
      ...serverUrlField(identity.value.serverUrl),
    });
  }
}
