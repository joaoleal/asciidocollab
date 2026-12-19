import type {
  CollaborativeWritebackFlusher,
  GitOperation,
  ProjectContentWrites,
} from '@asciidocollab/domain';
import type { GitOperationHandler, GitOperationOutcome } from './dispatch/git-operation-dispatcher.js';

// Saves, uploads, moves and deletions are written by the API and the collaboration server, into the same
// files git works in. Once an operation is running they refuse to begin another one; these two wait for
// the ones that had begun before.

/** How long a queued operation waits. Deleting or moving a large folder takes its time. */
const QUEUED_OPERATION_WAIT_MS = 60_000;

/** How long an action somebody is waiting for waits, well within the API's patience with this process. */
const DIRECT_ACTION_WAIT_MS = 5000;

/**
 * Has a claimed operation begin only after every write to the project's files is over. Should one take
 * longer than that, the operation is left to be claimed again.
 *
 * @param writes - The writes under way in other processes.
 * @param handler - What to run then.
 * @returns The wrapped handler.
 */
export function afterContentWrites(writes: ProjectContentWrites, handler: GitOperationHandler): GitOperationHandler {
  return async function handleAfterContentWrites(operation: GitOperation): Promise<GitOperationOutcome> {
    if (!(await writes.areFinished(operation.projectId, QUEUED_OPERATION_WAIT_MS))) return { kind: 'unfinished' };
    return handler(operation);
  };
}

/**
 * Counts the writes of other processes among the pending edits that a direct action has landed before it
 * looks at what the project holds.
 *
 * @param writes - The writes under way in other processes.
 * @param flusher - Lands the pending edits of open documents.
 * @returns A flusher that fails when either can not be waited for.
 */
export function flushingAfterContentWrites(
  writes: ProjectContentWrites,
  flusher: CollaborativeWritebackFlusher,
): CollaborativeWritebackFlusher {
  return {
    async flushPendingWritebacks(projectId, options) {
      if (!(await writes.areFinished(projectId, DIRECT_ACTION_WAIT_MS))) {
        return { success: false, error: new Error('Files of the project are still being written.') };
      }
      return flusher.flushPendingWritebacks(projectId, options);
    },
  };
}
