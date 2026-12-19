import type {
  DomainError,
  GitOperation,
  GitReconcileAnomaly,
  Logger,
  ResumeOperationInput,
  Result,
} from '@asciidocollab/domain';
import type { GitOperationOutcome } from './git-operation-dispatcher.js';
import { landedOutcome, pickUpInterruptedLanding } from './interrupted-landing.js';

/** Recorded when a discard or undo was cut short before it had changed anything, or was taken back. */
export const ACTION_INTERRUPTED_ERROR_CODE = 'ACTION_INTERRUPTED';

/** An action that can be finished by another process than the one that began it. */
export interface ResumableAction {
  /**
   * Finishes the action.
   *
   * @param input - Its operation.
   * @returns What landing its changes had to report, or why it did not take place.
   */
  resume(input: ResumeOperationInput): Promise<Result<{ readonly anomalies: readonly GitReconcileAnomaly[] }, DomainError>>;
}

/**
 * Builds the handler for an action that a user runs directly rather than through the queue, a discard or
 * an undo. Its operation is only ever claimed when that run did not bring it to an end, so all there is
 * to do is finish it.
 *
 * @param action - The use case, which knows how to pick up its own work.
 * @param logger - Optional sink for what went wrong when the operation is left to be tried again.
 * @returns A handler to register under the action's `GitOperationKind`.
 */
export function createResumedActionHandler(
  action: ResumableAction,
  logger?: Logger,
): (operation: GitOperation) => Promise<GitOperationOutcome> {
  return async function resumedActionHandler(operation: GitOperation): Promise<GitOperationOutcome> {
    const landing = await pickUpInterruptedLanding({
      operation,
      resume: (input) => action.resume(input),
      errorCodeFor: () => ACTION_INTERRUPTED_ERROR_CODE,
      logger,
    });
    return 'outcome' in landing ? landing.outcome : landedOutcome(landing.found.anomalies);
  };
}
