import { ProjectId } from '../../value-objects/ids/project-id';
import { GitMutationPort } from '../../ports/git/git-command-runner';
import { Logger } from '../../ports/observability/logger';
import { DomainError } from '../../errors/domain-error';
import { GitCommandFailedError } from '../../errors/git/git-command-failed';
import { Result } from '../../types/result';

/** What {@link withIndexRestoredOnFailure} needs besides the action it guards. */
export interface IndexRestoreScope {
  /** Captures the index before the action and puts it back when the action fails. */
  readonly commandRunner: Pick<GitMutationPort, 'captureIndex' | 'restoreIndex'>;
  /** The project whose index the action writes. */
  readonly projectId: ProjectId;
  /** Names the action in the warning logged when the index cannot be put back (e.g. `commit`). */
  readonly actionName: string;
  /** Optional sink for that warning; the action's own failure is still what is returned. */
  readonly logger?: Logger;
}

/**
 * Runs a git action that writes the index — staging, re-staging live content, then recording a
 * commit — so that a failure at ANY point leaves the index exactly as it stood before the action
 * began. Without this, a refused commit or amend (a pre-commit hook, git itself) would leave
 * whatever it had staged sitting in the index, silently changing what the user's next commit records.
 *
 * The index is captured first; if that capture fails the action never runs. When the action fails
 * the snapshot is restored and the action's own failure is returned unchanged — a restore that
 * itself fails is logged, not reported, since the user's actionable error is the one that stopped
 * the action. A successful action leaves the index as the action left it.
 *
 * @param scope - The runner, project, action name and logger the capture/restore uses.
 * @param action - The index-writing action to guard.
 * @returns The action's own result; or a {@link GitCommandFailedError} when the index could not be
 *   captured, in which case the action was never run.
 */
export async function withIndexRestoredOnFailure<T, E extends DomainError>(
  scope: IndexRestoreScope,
  action: () => Promise<Result<T, E>>,
): Promise<Result<T, E | GitCommandFailedError>> {
  const snapshot = await scope.commandRunner.captureIndex(scope.projectId);
  if (!snapshot.success) return snapshot;

  const result = await action();
  if (!result.success) {
    const restored = await scope.commandRunner.restoreIndex(scope.projectId, snapshot.value);
    if (!restored.success) {
      scope.logger?.warn(`A failed ${scope.actionName} could not put the index back as it was`, {
        projectId: scope.projectId.value,
      });
    }
  }
  return result;
}
