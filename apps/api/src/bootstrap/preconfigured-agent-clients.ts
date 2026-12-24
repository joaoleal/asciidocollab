import type { FastifyBaseLogger } from 'fastify';
import type { SeedPreconfiguredAgentClientsUseCase } from '@asciidocollab/domain';
import { PRECONFIGURED_AGENT_CLIENTS } from '../config/preconfigured-agent-clients';

/** Longest the start waits for the first attempt, in ms. */
const FIRST_ATTEMPT_WAIT_MS = 5000;

/** Time between two attempts while the database does not answer, in ms. */
const RETRY_DELAY_MS = 10_000;

/** What adding the programs at start needs. */
export interface PreconfiguredAgentClientsInput {
  /** Adds the programs that have no row. */
  readonly seed: Pick<SeedPreconfiguredAgentClientsUseCase, 'execute'>;
  /** Told what was added, and of an attempt that failed. */
  readonly logger: Pick<FastifyBaseLogger, 'info' | 'warn'>;
  /** Longest the start waits; tests shorten it. */
  readonly waitMs?: number;
  /** Time between attempts; tests shorten it. */
  readonly retryDelayMs?: number;
}

/**
 * Adds the preconfigured programs when the API starts, on a new database and on an upgraded one alike. A database that
 * does not answer neither fails the start nor holds it for longer than a few seconds: the attempt is made again in the
 * background until it succeeds.
 *
 * @param input - The use case and the log.
 * @returns Stops further attempts, for the shutdown.
 */
export async function addPreconfiguredAgentClients(input: PreconfiguredAgentClientsInput): Promise<() => void> {
  const { seed, logger, waitMs = FIRST_ATTEMPT_WAIT_MS, retryDelayMs = RETRY_DELAY_MS } = input;
  let retry: NodeJS.Timeout | undefined;
  let stopped = false;
  const attempt = async (): Promise<void> => {
    try {
      const added = await seed.execute(PRECONFIGURED_AGENT_CLIENTS);
      if (added > 0) logger.info({ added }, 'added the preconfigured agent clients');
    } catch (error) {
      logger.warn({ err: error }, 'could not add the preconfigured agent clients; trying again');
      if (stopped) return;
      retry = setTimeout(() => void attempt(), retryDelayMs);
      retry.unref();
    }
  };
  let wait: NodeJS.Timeout | undefined;
  const waited = new Promise<void>((resolve) => {
    wait = setTimeout(resolve, waitMs);
  });
  await Promise.race([attempt(), waited]);
  clearTimeout(wait);
  return () => {
    stopped = true;
    clearTimeout(retry);
  };
}
