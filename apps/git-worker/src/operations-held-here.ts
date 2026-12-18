import type { GitOperation } from '@asciidocollab/domain';

/**
 * The running operations that this process holds outside its run loop: a conflict resolution, an undo
 * or a discard served over the internal RPC.
 *
 * Only this worker identity resumes its own operations, so when the run loop claims one whose heartbeat
 * went stale, that operation may well still be running here, its heartbeats having gone unrecorded (a
 * suspended process, a database outage). Starting it again would let two runs loose on one working
 * tree. The loop hands the new claim to the run that is already under way instead.
 */
export class OperationsHeldHere {
  private readonly held = new Map<string, (operation: GitOperation) => void>();

  /**
   * Records that an operation runs here.
   *
   * @param operationId - Id of the operation the RPC request runs.
   * @param goOnUnder - Makes the run go on under a new claim of the same operation.
   */
  hold(operationId: string, goOnUnder: (operation: GitOperation) => void): void {
    this.held.set(operationId, goOnUnder);
  }

  /**
   * Records that an operation no longer runs here.
   *
   * @param operationId - Id of the operation the request has let go of.
   */
  letGo(operationId: string): void {
    this.held.delete(operationId);
  }

  /**
   * Hands a fresh claim to the run of the operation already under way here, if there is one.
   *
   * @param operation - The operation as just claimed.
   * @returns Whether it runs here already; the caller must not run it then.
   */
  handOver(operation: GitOperation): boolean {
    const goOnUnder = this.held.get(operation.id.value);
    if (goOnUnder === undefined) return false;
    goOnUnder(operation);
    return true;
  }
}
