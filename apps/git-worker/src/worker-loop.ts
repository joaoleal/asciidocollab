import type { Logger } from 'pino';
import type { AuditLogRepository, GitOperation, GitOperationRepository } from '@asciidocollab/domain';
import {
  recordAuditSuccess,
  AUDIT_GIT_OPERATION_SUCCEEDED,
  AUDIT_GIT_OPERATION_FAILED,
  AUDIT_GIT_OPERATION_ABORTED,
} from '@asciidocollab/domain';
import type { GitOperationTransitionTarget, GitOperationTransitionInput } from '@asciidocollab/domain';
import { Claim, ClaimLostError, runUnderClaim } from './claim.js';
import { dispatchGitOperation, WORKING_TREE_RECOVERY_FAILED_ERROR_CODE } from './dispatch/git-operation-dispatcher.js';
import type { GitOperationHandlerRegistry, GitOperationOutcome } from './dispatch/git-operation-dispatcher.js';
import type { OperationsHeldHere } from './operations-held-here.js';

/**
 * Operation kinds whose handlers only move refs — a `FETCH` updates remote-tracking refs, a `PUSH`
 * sends existing commits — and never read or write working-tree content, so they skip the per-job
 * working-tree recovery: an interrupted merge or a stale index lock cannot affect them, and the
 * background remote refresh enqueues a FETCH for every connected repository every sweep, so that hot
 * path stays the fetch alone.
 */
const REF_ONLY_OPERATION_KINDS: ReadonlySet<GitOperation['kind']> = new Set(['FETCH', 'PUSH']);

/** A terminal `GitOperationOutcome`: every variant that ends the operation. */
type TerminalGitOperationOutcome = Exclude<GitOperationOutcome, { kind: 'awaitingConflict' | 'unfinished' }>;

/** An operation this worker is running. */
interface RunningOperation {
  /** The operation as last claimed. */
  operation: GitOperation;
  /** The worker's hold on it. */
  readonly claim: Claim;
  /** Settles once the operation is off this worker's hands. Never rejects. */
  ended: Promise<void>;
}

/** Maps a terminal outcome to the `GitOperation` state the run loop transitions to. */
function terminalStateFor(outcome: TerminalGitOperationOutcome): GitOperationTransitionTarget {
  if (outcome.kind === 'succeeded') return 'SUCCEEDED';
  if (outcome.kind === 'failed') return 'FAILED';
  return 'ABORTED';
}

/**
 * Builds the transition input for an outcome: the failure's error code, or a successful pull's drift
 * summary (persisted on the row so the triggering user can be warned), and the claim the operation was
 * run under, without which a worker that was replaced would end its successor's run.
 */
function transitionInputFor(outcome: GitOperationOutcome, operation: GitOperation): GitOperationTransitionInput {
  return {
    ...(operation.claimId === null ? {} : { claimId: operation.claimId }),
    ...(outcome.kind === 'failed' ? { errorCode: outcome.errorCode } : {}),
    ...(outcome.kind === 'succeeded' && outcome.driftSummary ? { driftSummary: outcome.driftSummary } : {}),
  };
}

/** Maps a terminal outcome to the `AuditLog` action string recorded for it. */
function auditActionFor(outcome: TerminalGitOperationOutcome): string {
  if (outcome.kind === 'succeeded') return AUDIT_GIT_OPERATION_SUCCEEDED;
  if (outcome.kind === 'failed') return AUDIT_GIT_OPERATION_FAILED;
  return AUDIT_GIT_OPERATION_ABORTED;
}

/** Dependencies the git-worker run loop needs, injected so it can be tested with fakes. */
export interface GitWorkerLoopDeps {
  /** The durable work-list: claims, heartbeats, and terminal-state transitions. */
  gitOperationRepository: GitOperationRepository;
  /** Best-effort sink for the terminal-outcome audit entry. */
  auditLogRepository: AuditLogRepository;
  /** The kind → use-case dispatch registry (see `dispatch/git-operation-dispatcher.ts`). */
  handlers: GitOperationHandlerRegistry;
  /**
   * Clears transient git state an earlier, crashed job may have left in the claimed operation's
   * project working tree (stale lock files, an interrupted merge) before its handler runs — see
   * `recoverInterruptedGitState`. It must NEVER discard content: the working tree is the project's
   * live content store, so every uncommitted edit and new file lives there, and the pull/switch
   * handlers are what capture and pin that work. Never called for a ref-only kind (`FETCH`/`PUSH`).
   *
   * @param operation - The claimed operation whose project working tree to recover.
   */
  recoverWorkingTree: (operation: GitOperation) => Promise<void>;
  /** Structured logger for loop diagnostics (uncaught iteration errors, illegal transitions). */
  logger: Logger;
  /** Milliseconds slept between claim attempts when nothing was claimed — bounds the poll rate. */
  pollIntervalMs: number;
  /** Milliseconds between heartbeat refreshes while a claimed job's handler is running. */
  heartbeatIntervalMs: number;
  /** Passed through to `claimNextQueued` — how stale a RUNNING op's heartbeat may get before reclaim. */
  staleHeartbeatAfterMs: number;
  /**
   * How many operations run at the same time. They always belong to different projects: a project has at
   * most one active operation, which the database enforces.
   */
  maxConcurrentOperations: number;
  /**
   * The operations this process runs outside the loop (over the internal RPC). One of them that the
   * loop claims again goes on where it runs, under the new claim, rather than being started twice.
   */
  heldHere?: OperationsHeldHere;
}

/** The running git-worker poll loop: claim → dispatch → heartbeat → terminal state + audit. */
export interface GitWorkerLoop {
  /** Starts the loop. Idempotent: calling it again while already running is a no-op. */
  start(): void;
  /**
   * Stops the loop: claims nothing more, wakes it from any idle sleep and waits for every operation
   * it is still running to finish before resolving. Idempotent.
   *
   * @returns Resolves once the loop has fully stopped.
   */
  stop(): Promise<void>;
}

/**
 * Builds the git-worker run loop: repeatedly `claimNextQueued`s the next unit of work — which
 * opportunistically reclaims a stale-heartbeat `RUNNING` op in the same call — dispatches it to
 * the handler registered for its `GitOperationKind`, refreshes its heartbeat on an interval while
 * the handler runs, and on completion sets the terminal state (or `AWAITING_CONFLICT`) and, for a
 * terminal outcome, records an `AuditLog` entry. An operation another worker has taken over in the
 * meantime is that worker's: the handler stops at its next change and nothing is recorded here.
 *
 * Up to `maxConcurrentOperations` run side by side, so that one project's long import does not hold up
 * everybody else's pull; beyond that nothing is claimed, which leaves the rest to other workers. Sleeps a bounded `pollIntervalMs` between claim
 * attempts that find nothing to do, so the loop never busy-spins.
 *
 * @param deps - The loop's collaborators; see {@link GitWorkerLoopDeps}.
 * @returns The loop, not yet started.
 */
export function createGitWorkerLoop(deps: GitWorkerLoopDeps): GitWorkerLoop {
  let running = false;
  let iteration: Promise<void> = Promise.resolve();
  let wake: (() => void) | null = null;
  /** What this worker is running right now, by operation id. */
  const runningOperations = new Map<string, RunningOperation>();

  function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        wake = null;
        resolve();
      }, ms);
      wake = () => {
        clearTimeout(timer);
        wake = null;
        resolve();
      };
    });
  }

  /** Extends the worker's hold on an operation it has claimed. */
  function heartbeatOf({ id, claimId }: GitOperation): () => Promise<boolean> {
    return () => deps.gitOperationRepository.heartbeat(id, claimId ?? undefined);
  }

  async function runClaimed(operation: GitOperation): Promise<GitOperationOutcome> {
    // Failing fast here (rather than letting recoverWorkingTree's throw propagate uncaught) keeps
    // a working tree that can't be recovered from getting stuck RUNNING for the stale-heartbeat
    // sweep to repeatedly, silently retry — see the error code's own docs.
    try {
      if (!REF_ONLY_OPERATION_KINDS.has(operation.kind)) await deps.recoverWorkingTree(operation);
    } catch (error) {
      if (error instanceof ClaimLostError) return { kind: 'unfinished' };
      return { kind: 'failed', errorCode: WORKING_TREE_RECOVERY_FAILED_ERROR_CODE };
    }
    return dispatchGitOperation(operation, deps.handlers);
  }

  async function processClaimed(running: RunningOperation): Promise<void> {
    const { operation, claim } = running;
    const heartbeatTimer = setInterval(() => {
      claim.refresh().catch((error: unknown) => {
        deps.logger.warn({ err: error, operationId: operation.id.value }, 'git-worker heartbeat refresh failed');
      });
    }, deps.heartbeatIntervalMs);

    let outcome: GitOperationOutcome;
    try {
      outcome = await runUnderClaim(claim, () => runClaimed(operation));
    } finally {
      clearInterval(heartbeatTimer);
    }

    // Whatever the handler made of being stopped, the operation is only half done.
    await applyOutcome(running.operation, claim.hasStoppedWork ? { kind: 'unfinished' } : outcome);
  }

  async function applyOutcome(operation: GitOperation, outcome: GitOperationOutcome): Promise<void> {
    if (outcome.kind === 'unfinished') {
      // Left running, without a heartbeat: whoever claims it next, this worker included, goes on with it.
      deps.logger.warn({ operationId: operation.id.value }, 'git-worker: an operation was left to be picked up again');
      return;
    }
    const input = transitionInputFor(outcome, operation);
    if (outcome.kind === 'awaitingConflict') {
      const result = await deps.gitOperationRepository.transition(operation.id, 'AWAITING_CONFLICT', input);
      if (!result.success) {
        deps.logger.error(
          { err: result.error, operationId: operation.id.value },
          'git-worker: illegal transition to AWAITING_CONFLICT',
        );
      }
      return; // Not terminal — no AuditLog entry (see GitOperationOutcome's doc comment).
    }

    const toState = terminalStateFor(outcome);
    const result = await deps.gitOperationRepository.transition(operation.id, toState, input);
    if (!result.success) {
      deps.logger.error(
        { err: result.error, operationId: operation.id.value },
        `git-worker: illegal transition to ${toState}`,
      );
      return;
    }

    await recordAuditSuccess(
      deps.auditLogRepository,
      {
        actorId: operation.triggeredByUserId,
        projectId: operation.projectId,
        action: auditActionFor(outcome),
        resourceType: 'GitOperation',
        resourceId: operation.id.value,
        metadata: {
          kind: operation.kind,
          ...(outcome.kind === 'failed' ? { errorCode: outcome.errorCode } : {}),
        },
      },
      deps.logger,
    );
  }

  /**
   * Claims one unit of work, if any is available, and starts it without waiting for its end.
   *
   * @returns Whether an operation was claimed.
   */
  async function startNext(): Promise<boolean> {
    const operation = await deps.gitOperationRepository.claimNextQueued(deps.staleHeartbeatAfterMs);
    if (!operation) return false;

    const key = operation.id.value;
    const alreadyRunning = runningOperations.get(key);
    if (alreadyRunning) {
      // Its heartbeats went unrecorded for so long that it looked abandoned. It is not: it goes on under
      // the new claim, and running it twice would let both loose on one working tree.
      alreadyRunning.operation = operation;
      alreadyRunning.claim.replace(heartbeatOf(operation));
      deps.logger.warn({ operationId: key }, 'git-worker: claimed an operation that is still running here');
      return false;
    }
    if (deps.heldHere?.handOver(operation)) {
      deps.logger.warn({ operationId: key }, 'git-worker: claimed an operation that a request is still running here');
      return false;
    }
    const running: RunningOperation = {
      operation,
      claim: new Claim(heartbeatOf(operation), { confirmedForMs: deps.staleHeartbeatAfterMs / 2 }),
      ended: Promise.resolve(),
    };
    running.ended = processClaimed(running)
      .catch((error: unknown) => {
        deps.logger.error({ err: error, operationId: key }, 'git-worker: an operation could not be brought to an end');
      })
      .finally(() => {
        runningOperations.delete(key);
        // There is room again, and the project's next operation may be waiting.
        wake?.();
      });
    runningOperations.set(key, running);
    return true;
  }

  async function loop(): Promise<void> {
    while (running) {
      if (runningOperations.size >= deps.maxConcurrentOperations) {
        await Promise.race([...runningOperations.values()].map(({ ended }) => ended));
        continue;
      }
      let claimed = false;
      try {
        claimed = await startNext();
      } catch (error) {
        deps.logger.error({ err: error }, 'git-worker: run loop iteration failed');
      }

      if (!running) break;
      if (!claimed) {
        await sleep(deps.pollIntervalMs);
      }
    }
    await Promise.all([...runningOperations.values()].map(({ ended }) => ended));
  }

  return {
    start() {
      if (running) return;
      running = true;
      iteration = loop();
    },
    async stop() {
      running = false;
      wake?.();
      await iteration;
    },
  };
}
