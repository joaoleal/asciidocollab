import type { Logger } from 'pino';
import type { AuditLogRepository, GitOperation, GitOperationRepository } from '@asciidocollab/domain';
import {
  recordAuditSuccess,
  AUDIT_GIT_OPERATION_SUCCEEDED,
  AUDIT_GIT_OPERATION_FAILED,
  AUDIT_GIT_OPERATION_ABORTED,
} from '@asciidocollab/domain';
import type { GitOperationTransitionTarget, GitOperationTransitionInput } from '@asciidocollab/domain';
import { dispatchGitOperation, WORKING_TREE_RECOVERY_FAILED_ERROR_CODE } from './dispatch/git-operation-dispatcher.js';
import type { GitOperationHandlerRegistry, GitOperationOutcome } from './dispatch/git-operation-dispatcher.js';

/**
 * Operation kinds whose handlers only move refs — a `FETCH` updates remote-tracking refs, a `PUSH`
 * sends existing commits — and never read or write working-tree content, so they skip the per-job
 * working-tree recovery: an interrupted merge or a stale index lock cannot affect them, and the
 * background remote refresh enqueues a FETCH for every connected repository every sweep, so that hot
 * path stays the fetch alone.
 */
const REF_ONLY_OPERATION_KINDS: ReadonlySet<GitOperation['kind']> = new Set(['FETCH', 'PUSH']);

/** A terminal `GitOperationOutcome` — every variant except `awaitingConflict`, which is not terminal. */
type TerminalGitOperationOutcome = Exclude<GitOperationOutcome, { kind: 'awaitingConflict' }>;

/** Maps a terminal outcome to the `GitOperation` state the run loop transitions to. */
function terminalStateFor(outcome: TerminalGitOperationOutcome): GitOperationTransitionTarget {
  if (outcome.kind === 'succeeded') return 'SUCCEEDED';
  if (outcome.kind === 'failed') return 'FAILED';
  return 'ABORTED';
}

/**
 * Builds the transition input for a terminal outcome: the failure's error code, or a successful
 * pull's drift summary (persisted on the row so the triggering user can be warned). Undefined when
 * the outcome carries neither.
 */
function transitionInputFor(outcome: TerminalGitOperationOutcome): GitOperationTransitionInput | undefined {
  if (outcome.kind === 'failed') return { errorCode: outcome.errorCode };
  if (outcome.kind === 'succeeded' && outcome.driftSummary) return { driftSummary: outcome.driftSummary };
  return undefined;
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
 * terminal outcome, records an `AuditLog` entry. Up to `maxConcurrentOperations` run side by side, so
 * that one project's long import does not hold up everybody else's pull; beyond that nothing is
 * claimed, which leaves the rest to other workers. Sleeps a bounded `pollIntervalMs` between claim
 * attempts that find nothing to do, so the loop never busy-spins.
 *
 * @param deps - The loop's collaborators; see {@link GitWorkerLoopDeps}.
 * @returns The loop, not yet started.
 */
export function createGitWorkerLoop(deps: GitWorkerLoopDeps): GitWorkerLoop {
  let running = false;
  let iteration: Promise<void> = Promise.resolve();
  let wake: (() => void) | null = null;
  /** What this worker is running right now, by operation id. Never rejects. */
  const runningOperations = new Map<string, Promise<void>>();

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

  async function processClaimed(operation: GitOperation): Promise<void> {
    const heartbeatTimer = setInterval(() => {
      deps.gitOperationRepository.heartbeat(operation.id).catch((error: unknown) => {
        deps.logger.warn({ err: error, operationId: operation.id.value }, 'git-worker heartbeat refresh failed');
      });
    }, deps.heartbeatIntervalMs);

    let outcome: GitOperationOutcome;
    try {
      // Failing fast here (rather than letting recoverWorkingTree's throw propagate uncaught) keeps
      // a working tree that can't be recovered from getting stuck RUNNING for the stale-heartbeat
      // sweep to repeatedly, silently retry — see the error code's own docs.
      if (!REF_ONLY_OPERATION_KINDS.has(operation.kind)) {
        await deps.recoverWorkingTree(operation);
      }
      outcome = await dispatchGitOperation(operation, deps.handlers);
    } catch {
      outcome = { kind: 'failed', errorCode: WORKING_TREE_RECOVERY_FAILED_ERROR_CODE };
    } finally {
      clearInterval(heartbeatTimer);
    }

    await applyOutcome(operation, outcome);
  }

  async function applyOutcome(operation: GitOperation, outcome: GitOperationOutcome): Promise<void> {
    if (outcome.kind === 'awaitingConflict') {
      const result = await deps.gitOperationRepository.transition(operation.id, 'AWAITING_CONFLICT');
      if (!result.success) {
        deps.logger.error(
          { err: result.error, operationId: operation.id.value },
          'git-worker: illegal transition to AWAITING_CONFLICT',
        );
      }
      return; // Not terminal — no AuditLog entry (see GitOperationOutcome's doc comment).
    }

    const toState = terminalStateFor(outcome);
    const result = await deps.gitOperationRepository.transition(
      operation.id,
      toState,
      transitionInputFor(outcome),
    );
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
    if (runningOperations.has(key)) {
      // Its heartbeats went unrecorded for so long that it looked abandoned. It is not: claiming it
      // has just renewed the heartbeat, and running it twice would let both loose on one working tree.
      deps.logger.warn({ operationId: key }, 'git-worker: claimed an operation that is still running here');
      return false;
    }
    const ended = processClaimed(operation)
      .catch((error: unknown) => {
        deps.logger.error({ err: error, operationId: key }, 'git-worker: an operation could not be brought to an end');
      })
      .finally(() => {
        runningOperations.delete(key);
        // There is room again, and the project's next operation may be waiting.
        wake?.();
      });
    runningOperations.set(key, ended);
    return true;
  }

  async function loop(): Promise<void> {
    while (running) {
      if (runningOperations.size >= deps.maxConcurrentOperations) {
        await Promise.race(runningOperations.values());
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
    await Promise.all(runningOperations.values());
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
