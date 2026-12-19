import type { Logger } from 'pino';
import type { GitWorkerHoldings, GitWorkerReleaseOutcome } from '@asciidocollab/infrastructure';
import { workerIdentity } from './config/git-worker-config.js';

/** The flag with which the operator confirms that the worker being released is stopped for good. */
export const WORKER_STOPPED_CONFIRMATION = '--the-worker-is-stopped-for-good';

/** Exit codes of the release command. */
export const RELEASE_EXIT = {
  /** The identity was released, or held nothing. */
  released: 0,
  /** Nothing was changed: the confirmation was missing, or the worker still runs. */
  notReleased: 1,
  /** The command line was not understood. */
  usage: 2,
} as const;

/** Where a worker identity's holdings are read and released (`PrismaGitWorkerPresence`). */
export interface WorkerReleaseStore {
  /**
   * Lists what an identity holds.
   *
   * @param workerId - The identity.
   * @returns Its recorded process, its running operations and its project guard leases.
   */
  holdings(workerId: string): Promise<GitWorkerHoldings>;
  /**
   * Releases an identity unless its process renewed it at or after `aliveSince`.
   *
   * @param workerId - The identity.
   * @param aliveSince - The start of the alive window.
   * @returns The released operations and leased projects, or the refusal.
   */
  release(workerId: string, aliveSince: Date): Promise<GitWorkerReleaseOutcome>;
}

/** What {@link releaseWorker} needs. */
export interface ReleaseWorkerOptions {
  /** The command's arguments, without `node` and the script. */
  readonly args: readonly string[];
  /** Where the identity is read and released. */
  readonly store: WorkerReleaseStore;
  /** A heartbeat this recent means the worker still runs; the stale-heartbeat time. */
  readonly aliveWindowMs: number;
  /** Receives every message for the operator. */
  readonly logger: Logger;
  /** Reads the current time in epoch milliseconds; overridden only by tests. */
  readonly now?: () => number;
}

const USAGE =
  `Usage: node dist/release-worker.js <worker id> [${WORKER_STOPPED_CONFIRMATION}]. ` +
  'Without the flag it only lists what the worker holds.';

/**
 * The release command: hands the running operations and the projects of a git worker that will not
 * come back (it was scaled down, or its machine is gone) to the workers that remain.
 *
 * No other worker resumes them by itself, and neither another worker nor the API takes over a project
 * guard lease it held, because a worker that looks dead may only be suspended, and would go on writing
 * once it resumes. Only the operator can know that it is stopped for good, so the
 * command changes nothing until they say so with {@link WORKER_STOPPED_CONFIRMATION}, and refuses even
 * then while the worker's heartbeat is still moving.
 *
 * @param options - The arguments, the store and the alive window.
 * @returns The exit code, one of {@link RELEASE_EXIT}.
 */
export async function releaseWorker(options: ReleaseWorkerOptions): Promise<number> {
  const { store, logger } = options;
  const now = options.now ?? Date.now;
  const confirmed = options.args.includes(WORKER_STOPPED_CONFIRMATION);
  const positional = options.args.filter((argument) => argument !== WORKER_STOPPED_CONFIRMATION);
  const [workerId] = positional;
  if (positional.length !== 1 || workerId === undefined || positional.some((argument) => argument.startsWith('--'))) {
    logger.error(USAGE);
    return RELEASE_EXIT.usage;
  }
  try {
    workerIdentity(workerId);
  } catch {
    logger.error({ workerId }, `Not a worker identity. ${USAGE}`);
    return RELEASE_EXIT.usage;
  }

  const holdings = await store.holdings(workerId);
  logger.info(
    {
      workerId,
      lastHeartbeatAt: holdings.presence?.heartbeatAt.toISOString() ?? null,
      operations: holdings.operations.map((operation) => ({
        id: operation.id,
        projectId: operation.projectId,
        kind: operation.kind,
        lastHeartbeatAt: operation.heartbeatAt?.toISOString() ?? null,
      })),
      projectLeases: holdings.projectLeases.map((lease) => ({
        projectId: lease.projectId,
        expiresAt: lease.expiresAt.toISOString(),
      })),
    },
    `Worker "${workerId}" holds ${holdings.operations.length} running operation(s) and ` +
      `${holdings.projectLeases.length} project lease(s); no other worker resumes them, and git actions on ` +
      'those projects are refused as busy until it is back or released.',
  );
  if (!confirmed) {
    logger.warn(
      `Nothing was changed. Stop the worker "${workerId}" for good first: remove its container or service, ` +
        'or make sure its machine is off. A paused, suspended or unreachable worker is NOT stopped: it would ' +
        'go on writing these projects once it resumes, over its successor. Then run this command again ' +
        `with ${WORKER_STOPPED_CONFIRMATION}.`,
    );
    return RELEASE_EXIT.notReleased;
  }

  const outcome = await store.release(workerId, new Date(now() - options.aliveWindowMs));
  if (!outcome.released) {
    logger.error(
      { workerId, lastHeartbeatAt: outcome.lastHeartbeatAt.toISOString() },
      `Refused: worker "${workerId}" renewed its identity within the last ${options.aliveWindowMs} ms, so it still runs. ` +
        'Nothing was changed. Stop it, wait that long and try again.',
    );
    return RELEASE_EXIT.notReleased;
  }
  logger.info(
    { workerId, operationIds: outcome.operationIds, leaseProjectIds: outcome.leaseProjectIds },
    `Released worker "${workerId}": the next worker to look resumes its ${outcome.operationIds.length} operation(s) ` +
      `and the ${outcome.leaseProjectIds.length} project(s) it kept to itself are free again.`,
  );
  return RELEASE_EXIT.released;
}
