import { GitReadPort } from '../../ports/git/git-command-runner';
import { GitRemoteAccessCheck } from '../../ports/git/git-command-types';
import { RemoteAccessDeniedError } from '../../errors/git/remote-access-denied';
import { PushAccessDeniedError } from '../../errors/git/push-access-denied';
import { Result } from '../../types/result';

/**
 * Refuses a token the remote lets read but not push, before it is stored: connecting or rotating to
 * such a token would leave a connection whose every push fails. Shared by connect and rotation so
 * both hold a credential to the same standard. Only an explicit refusal counts — a probe that could
 * not reach the remote or got an unclassified answer gives no evidence, and the credential, which
 * just passed the read check, is accepted.
 *
 * @param commandRunner - Runs the dry-run push probe.
 * @param check - The remote and the token to probe it with.
 * @returns Success unless the host refused the token write access.
 */
export async function requirePushAccess(
  commandRunner: Pick<GitReadPort, 'checkPushAccess'>,
  check: GitRemoteAccessCheck,
): Promise<Result<void, PushAccessDeniedError>> {
  const probe = await commandRunner.checkPushAccess(check);
  if (!probe.success && probe.error instanceof RemoteAccessDeniedError) {
    return { success: false, error: new PushAccessDeniedError() };
  }
  return { success: true, value: undefined };
}
