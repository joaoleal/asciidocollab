import { GitOperationInProgressError, ProjectNotFoundError, RepositoryNotConnectedError } from '@asciidocollab/domain';
import type {
  GitOperation,
  GitOperationKind,
  GitOperationRepository,
  GitRepository,
  GitRepositoryRepository,
  RepositoryWebhook,
  RepositoryWebhookRepository,
} from '@asciidocollab/domain';
import type { UndoReferenceSweeper } from './undo-reference-sweeper.js';
import type { ProjectActivityTracker } from './project-activity-tracker.js';

/**
 * The minimal structured-logging surface the scheduler writes to — a structural subset of pino's
 * `Logger` (so the composition root passes its real pino logger straight through), narrowed here so
 * tests can substitute a plain capture. Diagnostics carry a project id and a safe error name only.
 */
export interface RemoteRefreshLogger {
  /**
   * Records an expected, per-repository condition (a repo with no connecting user on record).
   *
   * @param object - Structured context (a project id and a safe error name only).
   * @param message - The human-readable log message.
   */
  warn(object: object, message: string): void;
  /**
   * Records an unexpected per-repository failure that was caught so the sweep could continue.
   *
   * @param object - Structured context (a project id and the caught error).
   * @param message - The human-readable log message.
   */
  error(object: object, message: string): void;
}

/** Everything {@link createRemoteRefreshScheduler} needs to periodically enqueue remote refreshes. */
export interface RemoteRefreshSchedulerDeps {
  /** Lists every connected repository — the set each sweep iterates over. */
  gitRepositoryRepository: GitRepositoryRepository;
  /**
   * Consulted per repo for an in-flight operation (single-flight) and used to enqueue the `FETCH`
   * operation the run loop then serializes against every other git operation for that project.
   */
  gitOperationRepository: GitOperationRepository;
  /** Structured sink for per-repo diagnostics. */
  logger: RemoteRefreshLogger;
  /**
   * Milliseconds slept between sweeps of the connected repositories, and the least time between two
   * `FETCH`es of a repository somebody has open.
   */
  intervalMs: number;
  /**
   * The least time between two `FETCH`es of a repository nobody has open (per
   * {@link activityTracker}). Defaults to `intervalMs`, i.e. no distinction, when omitted.
   */
  idleIntervalMs?: number;
  /**
   * Says which projects somebody currently has open. When omitted every repository counts as open
   * and is refreshed every `intervalMs`.
   */
  activityTracker?: ProjectActivityTracker;
  /** Whether sweeps actually run. When false, the scheduler still starts/stops cleanly but performs no work. */
  enabled: boolean;
  /**
   * Maximum number of repositories processed concurrently within one sweep. Bounds per-sweep
   * enqueue work so a large connected-repository table cannot make a sweep run continuously. Must be >= 1.
   */
  maxConcurrency: number;
  /**
   * Optional belt-and-braces sweeper of orphaned `refs/adc/undo/*` undo points. Unlike the `FETCH`
   * enqueue (every cycle), the sweep runs only every {@link UNDO_SWEEP_EVERY_CYCLES}th cycle — and
   * deliberately NOT on the very first (startup) pass: the inline prune `MergeConflictOps` runs on
   * every content op already keeps stragglers rare, so spawning a `for-each-ref` subprocess per
   * connected repo every cycle (or on worker startup, competing with every other startup task) is
   * wasted work. Omitted in tests exercising only the enqueue behavior; supplied by the composition
   * root in production. Its own failures are self-contained (see {@link UndoReferenceSweeper.sweep}), and it
   * never blocks or fails the enqueue.
   */
  undoRefSweeper?: UndoReferenceSweeper;
  /**
   * The longest a repository whose refreshes keep failing is left between attempts (see
   * `createRemoteRefreshScheduler`'s failure back-off). Defaults to one hour.
   */
  maxFailureBackoffMs?: number;
  /** Reads the current time in epoch milliseconds. Defaults to `Date.now`; overridden only by tests. */
  now?: () => number;
  /**
   * Reads each repository's push webhook. When a repository's webhook is active, the provider tells
   * the server about every push, so the repository is fetched when a delivery asks for it and
   * otherwise only every {@link webhookSafetyNetIntervalMs} — open or not. Omitted: every repository
   * is polled as if it had no webhook.
   */
  webhookRepository?: Pick<RepositoryWebhookRepository, 'findByProjectId'>;
  /**
   * The least time between two `FETCH`es of a repository whose webhook is active and has asked for
   * nothing — a safety net for lost deliveries. Defaults to `idleIntervalMs`.
   */
  webhookSafetyNetIntervalMs?: number;
  /**
   * Registers webhooks for repositories that have none yet (or retries a failed registration). Called
   * for every connected repository on every sweep, before its refresh is considered; it must be cheap
   * when there is nothing to do. Its failures are logged per repository and never stop the sweep.
   */
  webhookReconciler?: WebhookReconciler;
  /**
   * Deletes the provider hooks deleted projects left behind (see
   * `SweepPendingWebhookDeregistrationsUseCase`). Run once per sweep, before the repositories are
   * visited; its failures are logged and never stop the sweep.
   */
  webhookCleanup?: WebhookCleanup;
}

/** Works off the provider hooks deleted projects left behind — see `webhooks/webhook-cleanup.ts`. */
export interface WebhookCleanup {
  /**
   * Attempts every pending deregistration that is due.
   *
   * @returns Resolves once this round of attempts is over.
   */
  sweep(): Promise<void>;
}

/** Keeps a repository's push webhook registered when possible — see `webhooks/webhook-reconciler.ts`. */
export interface WebhookReconciler {
  /**
   * Registers the repository's webhook when one is owed, or records why it cannot be.
   *
   * @param repository - A connected repository.
   * @returns Resolves once the repository's webhook state is current.
   */
  reconcile(repository: GitRepository): Promise<void>;
}

/**
 * The share of a refresh interval by which a repository's last `FETCH` may fall short and still count
 * as due. Covers the clock difference between the worker reading `now` and the process that stamped
 * the last `FETCH`'s `createdAt`; without it a repository could be skipped one sweep in two.
 */
const DUE_TOLERANCE = 0.1;

/** Default for {@link RemoteRefreshSchedulerDeps.maxFailureBackoffMs}: one hour. */
const DEFAULT_MAX_FAILURE_BACKOFF_MS = 60 * 60 * 1000;

/**
 * The operation kinds the back-off reads a repository's recent history over: its own `FETCH`es, and
 * the user actions that change what a fetch would find (the branch it fetches, or whether the remote
 * has it). Any of those since the last failed refresh ends the failure streak.
 */
const FAILURE_STREAK_KINDS: readonly GitOperationKind[] = ['FETCH', 'PUSH', 'PULL', 'BRANCH_SWITCH', 'BRANCH_CREATE'];

/**
 * How many of a repository's most recent {@link FAILURE_STREAK_KINDS} operations the back-off reads to
 * count its current failure streak. Enough that the doubled delay reaches the cap at any realistic interval; a longer
 * streak is simply treated as this long, which the cap makes indistinguishable anyway.
 */
const FAILURE_STREAK_LOOKBACK = 12;

/**
 * How often the undo-ref sweep runs, measured in refresh cycles: once every N cycles, starting a few
 * cycles in rather than on the very first (startup) one — see `sweepCycle`'s initial value — NOT every
 * cycle like the `FETCH` refresh. The inline prune makes an orphaned undo
 * ref rare, so the belt-and-braces sweep only has to reclaim the occasional straggler a mid-op crash
 * left behind — running it a tenth as often keeps that backstop while dropping the per-repo
 * `for-each-ref` subprocess off the hot path. Tuned independently of `intervalMs`, so at the
 * production refresh interval the sweep still lands often enough to bound straggler lifetime.
 */
const UNDO_SWEEP_EVERY_CYCLES = 10;

/**
 * Whether a repository's step failed only because its project was deleted, or the repository
 * disconnected, after the sweep listed it. The sweep then skips it quietly: there is nothing left to
 * refresh and nothing for an operator to look into.
 */
function isRepositoryGone(error: unknown): boolean {
  return error instanceof ProjectNotFoundError || error instanceof RepositoryNotConnectedError;
}

/** A periodic background remote-refresh scheduler. Its lifecycle mirrors the git-worker run loop's. */
export interface RemoteRefreshScheduler {
  /** Starts the scheduler. Idempotent: calling it again while already running is a no-op. */
  start(): void;
  /**
   * Stops the scheduler: wakes it from any idle sleep and waits for the current sweep to finish
   * before resolving. Idempotent. No timer is left pending afterwards.
   *
   * @returns Resolves once the scheduler has fully stopped.
   */
  stop(): Promise<void>;
}

/**
 * Builds a background scheduler that, on a timer, ENQUEUES a `FETCH` `GitOperation` for every
 * connected repository so a "behind by N — pull available" prompt surfaces on its own, without a
 * member first triggering a sync.
 *
 * ## Serialization mechanism (the reason this only enqueues)
 * The refresh's `git fetch` must never run concurrently with a user's pull/push/branch-switch on the
 * same working tree — two processes contending on `.git/*.lock` can crash the USER-facing operation.
 * Rather than invent a second lock, the scheduler routes the refresh through the ordinary operation
 * queue: it enqueues a `FETCH` (see `dispatch/fetch-handler.ts`), and the run loop's
 * `claimNextQueued` single-flight then serializes that `FETCH` against every other git operation for
 * the project — the exact same per-project serialization every user op already relies on. The
 * scheduler is purely an enqueuer; the fetch itself, and its credential decryption, happen in the
 * `FETCH` dispatch handler when the run loop claims the operation.
 *
 * Per repository — each in its own `try/catch` so one repo's failure never aborts the rest of the
 * sweep:
 *   1. Skips the repo when it already has an active `GitOperation` (QUEUED/RUNNING/AWAITING_CONFLICT).
 *      This is both the single-flight guard (never compete with an in-flight pull/push/switch) and
 *      what stops a second `FETCH` stacking behind an already-queued one.
 *   2. Skips the repo while it is backing off after failed refreshes (below).
 *   3. Skips the repo until it is due (below).
 *   4. Enqueues a `FETCH` attributed to the user who connected the repository. A repo with no
 *      connecting user on record (a legacy row) is skipped with a project-id-only warn.
 *
 * ## Cadence: per repository, never per viewer
 * A repository is due once its most recent `FETCH` — whoever asked for it, a member's "Check for
 * updates" included — is at least `intervalMs` old when somebody has the project open, or
 * `idleIntervalMs` old when nobody does. The age is read from the operation history in the database,
 * not from this process, so the bound holds across worker restarts and however many workers run a
 * scheduler: at most one `FETCH` per repository per interval (less {@link DUE_TOLERANCE} for clock
 * skew). Nothing here is per user or per tab — members only ever re-read the status a `FETCH` leaves
 * behind, so a project fifty members have open costs the provider exactly what one member's does.
 * Refreshing only open projects at the short interval is what keeps that affordable for providers'
 * rate limits on an instance with many dormant repositories.
 *
 * ## Failure back-off
 * Every `FETCH` takes the project's single operation slot, so a repository whose refresh fails for a
 * lasting reason (a deleted remote, a working tree that is gone, a remote that keeps refusing) must
 * not be retried every interval: each attempt is a recorded `FAILED` row the user never sees and a
 * moment during which their own pull/push/switch is refused. After `n` consecutive failed `FETCH`es
 * (read back from the operation history, so it survives a worker restart and is shared by every
 * worker) the next one waits `intervalMs * 2^n` from the last failure, capped at
 * `maxFailureBackoffMs`. One successful refresh ends the streak, and so does any push, pull, branch
 * switch or branch creation since — publishing the branch is exactly what cures the commonest cause. Credential rejections never reach this point —
 * the fetch handler marks those `NEEDS_REAUTH`, which drops the repository from the sweep entirely.
 *
 * ## FOLLOW-UP (multi-worker; not built here)
 * `findAllConnected()` returns every connected repository, so this sweep enqueues a `FETCH` for a
 * repo whose working tree no worker has materialized yet; whichever worker claims it fails that one
 * `FETCH` (its fetch step throws on the missing working tree) and moves on. This is an inherent multi-worker concern
 * — cheaply filtering to "repos this worker can service" is not possible at enqueue time, since any
 * worker may claim any queued operation. Spreading repositories across successive sweeps is left out
 * of scope. Scoping by viewers is built (the idle interval above), but which projects are open is
 * known only to the worker serving the API's RPC reads; another worker treats every repository as
 * idle, which can only slow its own refreshes, and the database-backed cadence still holds overall.
 *
 * Between sweeps it sleeps `intervalMs` on a wakeable timer, so {@link RemoteRefreshScheduler.stop}
 * returns promptly and leaves no timer pending.
 *
 * @param deps - The scheduler's collaborators; see {@link RemoteRefreshSchedulerDeps}.
 * @returns The scheduler, not yet started.
 */
export function createRemoteRefreshScheduler(deps: RemoteRefreshSchedulerDeps): RemoteRefreshScheduler {
  let running = false;
  let iteration: Promise<void> = Promise.resolve();
  let wake: (() => void) | null = null;
  // Counts refresh cycles so the undo-ref sweep can run only every UNDO_SWEEP_EVERY_CYCLES-th one,
  // while the FETCH refresh keeps running every cycle. Starts at 1, not 0: the check below fires when
  // this counter is a multiple of UNDO_SWEEP_EVERY_CYCLES, and starting at 0 would fire on the very
  // FIRST sweep — a `for-each-ref` subprocess per connected repo on worker startup, competing with
  // every other startup task for no reason (the inline prune already keeps stragglers rare; there is
  // nothing urgent for the backstop to catch that early). Starting at 1 defers that first sweep to the
  // UNDO_SWEEP_EVERY_CYCLES-th pass instead, while leaving the steady-state cadence (every
  // UNDO_SWEEP_EVERY_CYCLES-th cycle thereafter) unchanged.
  let sweepCycle = 1;
  const now = deps.now ?? Date.now;
  const maxFailureBackoffMs = deps.maxFailureBackoffMs ?? DEFAULT_MAX_FAILURE_BACKOFF_MS;
  const idleIntervalMs = deps.idleIntervalMs ?? deps.intervalMs;
  const webhookSafetyNetIntervalMs = deps.webhookSafetyNetIntervalMs ?? idleIntervalMs;

  /**
   * Whether `repository` is due a refresh — see "Cadence" above. Its most recent `FETCH` is the first
   * one in the newest-first `recent` history; none on record means it is due now.
   */
  function isDue(repository: GitRepository, recent: readonly GitOperation[], webhook: RepositoryWebhook | null): boolean {
    const lastFetch = recent.find((operation) => operation.kind === 'FETCH');
    // A push the provider told us about since the last FETCH was enqueued is due now, whatever the cadence.
    if (webhook?.hasUnservedRefreshRequest(lastFetch?.createdAt ?? null)) return true;
    if (lastFetch === undefined) return true;
    return now() - lastFetch.createdAt.getTime() >= cadenceFor(repository, webhook) * (1 - DUE_TOLERANCE);
  }

  /**
   * The polling cadence for a repository: only the safety net when its webhook is active (the
   * provider reports every push), otherwise the open or idle interval.
   */
  function cadenceFor(repository: GitRepository, webhook: RepositoryWebhook | null): number {
    if (webhook?.status === 'ACTIVE') return webhookSafetyNetIntervalMs;
    const open = deps.activityTracker?.isActive(repository.projectId.value) ?? true;
    return open ? deps.intervalMs : idleIntervalMs;
  }

  /**
   * Whether `repository`'s recent `FETCH`es failed recently enough that this sweep should leave it
   * alone — see "Failure back-off" above. The streak is the run of failed `FETCH`es at the head of
   * the newest-first `recent` history; the wait is measured from when the newest of them finished.
   */
  function isBackingOff(recent: readonly GitOperation[]): boolean {
    const streakEnd = recent.findIndex((operation) => operation.kind !== 'FETCH' || operation.state !== 'FAILED');
    const failureStreak = streakEnd === -1 ? recent.length : streakEnd;
    if (failureStreak === 0) return false;

    const lastFailure = recent[0];
    const lastFailedAt = (lastFailure.finishedAt ?? lastFailure.createdAt).getTime();
    const delayMs = Math.min(deps.intervalMs * 2 ** failureStreak, maxFailureBackoffMs);
    return now() - lastFailedAt < delayMs;
  }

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

  async function enqueueRefresh(repository: GitRepository): Promise<void> {
    // Single-flight: an in-flight pull/push/switch (or an already-queued FETCH) owns the project's
    // one operation slot — don't compete with it or stack a second FETCH behind it.
    const active = await deps.gitOperationRepository.findActiveOperation(repository.projectId);
    if (active !== null) return;

    const history = await deps.gitOperationRepository.findRecentByKinds(
      repository.projectId,
      FAILURE_STREAK_KINDS,
      FAILURE_STREAK_LOOKBACK,
    );
    // A member's own action withdraws a refresh still waiting in the queue. It fetched nothing, so it
    // neither counts as the last refresh nor answers a push notification nor ends a failure streak.
    const recent = history.filter((operation) => operation.kind !== 'FETCH' || operation.state !== 'ABORTED');
    if (isBackingOff(recent)) return;
    const webhook = (await deps.webhookRepository?.findByProjectId(repository.projectId)) ?? null;
    if (!isDue(repository, recent, webhook)) return;

    const triggeredByUserId = repository.connectedByUserId;
    if (triggeredByUserId === null) {
      deps.logger.warn(
        { projectId: repository.projectId.value },
        'remote-refresh: no connecting user on record, skipping enqueue',
      );
      return;
    }

    // Enqueue the FETCH; the run loop claims and serializes it. The project can still turn busy
    // after the check above — a user op enqueued in between, or a synchronous guarded action
    // (commit, disconnect, undo…) that holds no operation row but does hold the project's guard —
    // and the enqueue then refuses with GitOperationInProgressError. That is the single-flight rule
    // working, not a failure: skip quietly and let the next sweep pick the project up.
    try {
      await deps.gitOperationRepository.enqueue({
        projectId: repository.projectId,
        kind: 'FETCH',
        triggeredByUserId,
      });
    } catch (error) {
      if (error instanceof GitOperationInProgressError) return;
      throw error;
    }
  }

  async function reconcileWebhook(repository: GitRepository): Promise<void> {
    if (deps.webhookReconciler === undefined) return;
    try {
      await deps.webhookReconciler.reconcile(repository);
    } catch (error) {
      if (isRepositoryGone(error)) return;
      deps.logger.error(
        { projectId: repository.projectId.value, err: error },
        'remote-refresh: unexpected failure reconciling a repository webhook',
      );
    }
  }

  async function cleanUpDeletedProjectWebhooks(): Promise<void> {
    if (deps.webhookCleanup === undefined) return;
    try {
      await deps.webhookCleanup.sweep();
    } catch (error) {
      deps.logger.error({ err: error }, 'remote-refresh: unexpected failure deleting deleted projects\' webhooks');
    }
  }

  async function sweep(): Promise<void> {
    await cleanUpDeletedProjectWebhooks();
    const repositories = await deps.gitRepositoryRepository.findAllConnected();

    // Decide ONCE per cycle whether this pass also runs the undo-ref sweep — every
    // UNDO_SWEEP_EVERY_CYCLES-th cycle, starting a few cycles in rather than on the very first
    // (startup) pass (see `sweepCycle`'s initial value), not every cycle. The FETCH enqueue below is
    // unaffected and still runs every cycle. Computed here (before the workers fan out) so every repo
    // in one pass makes the same decision, then the counter advances for the next pass.
    const undoReferenceSweeper =
      deps.undoRefSweeper && sweepCycle % UNDO_SWEEP_EVERY_CYCLES === 0 ? deps.undoRefSweeper : undefined;
    sweepCycle += 1;

    // Bounded worker pool: at most `maxConcurrency` `enqueueRefresh` calls are ever in flight at
    // once. Each worker pulls the next repository off a shared cursor until the list is exhausted.
    // `index = nextIndex++` is a single event-loop step (no `await` between read and increment), so
    // every repository is handed to exactly one worker.
    const workerCount = Math.max(1, Math.min(deps.maxConcurrency, repositories.length));
    let nextIndex = 0;

    async function worker(): Promise<void> {
      while (running) {
        const index = nextIndex;
        nextIndex += 1;
        if (index >= repositories.length) return;
        const repository = repositories[index];
        // Belt-and-braces: on a sweep cycle, prune any orphaned undo ref this repo accumulated (a
        // crash between a content op's snapshot write and its inline prune). Runs BEFORE the enqueue
        // below on purpose: the enqueue creates a QUEUED FETCH, and the sweeper's own skip counts any
        // active operation — including that FETCH — so sweeping first is what lets a quiescent repo
        // actually be swept this pass, while a genuinely in-flight user op still trips the skip.
        // Self-contained and best-effort: its own failures are caught inside `sweep` and never
        // disturb the enqueue.
        if (undoReferenceSweeper) {
          await undoReferenceSweeper.sweep(repository);
        }
        await reconcileWebhook(repository);
        try {
          await enqueueRefresh(repository);
        } catch (error) {
          if (isRepositoryGone(error)) continue;
          // Swallow so one repo's unexpected failure never stops the sweep.
          deps.logger.error(
            { projectId: repository.projectId.value, err: error },
            'remote-refresh: unexpected failure enqueuing a repository refresh',
          );
        }
      }
    }

    await Promise.all(Array.from({ length: workerCount }, () => worker()));
  }

  async function loop(): Promise<void> {
    while (running) {
      if (deps.enabled) {
        try {
          await sweep();
        } catch (error) {
          deps.logger.error({ err: error }, 'remote-refresh: sweep failed');
        }
      }

      if (!running) return;
      await sleep(deps.intervalMs);
    }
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
