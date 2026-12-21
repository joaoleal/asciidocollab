import type { PendingAction } from '../../entities/agent/pending-action';
import { FileNodeId } from '../../value-objects/ids/file-node-id';

/**
 * Lists the files an action would touch, as its stored request names them.
 *
 * @param action - What waits, or waited, for approval.
 * @returns The files named by `fileNodeId` and `fileNodeIds`; empty for an action on the project as a whole.
 */
export function pendingActionFiles({ payload }: Pick<PendingAction, 'payload'>): FileNodeId[] {
  const { fileNodeId, fileNodeIds } = payload;
  const ids = [fileNodeId, ...(Array.isArray(fileNodeIds) ? fileNodeIds : [])];
  return ids.flatMap((id) => (typeof id === 'string' ? [FileNodeId.create(id)] : []));
}
