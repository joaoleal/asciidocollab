import type { FastifyBaseLogger } from 'fastify';

/** How long open requests may take to finish before the process stops regardless. */
const DEFAULT_DEADLINE_MS = 10_000;

/** What {@link createShutdown} takes down, and how it ends the process. */
export interface ShutdownDeps {
  /** Every listening server of the process; they are closed together. */
  readonly servers: readonly { close(): PromiseLike<unknown> }[];
  /** Releases what the servers used, once none of them can use it any more. */
  readonly disconnect: () => Promise<void>;
  /** Records the shutdown and anything that went wrong in it. */
  readonly logger: Pick<FastifyBaseLogger, 'info' | 'warn' | 'error'>;
  /**
   * Ends the process; overridden only by tests.
   *
   * @param code - Zero after an orderly shutdown, one otherwise.
   */
  readonly exit: (code: number) => void;
  /** How long to wait before giving up on an orderly end; overridden only by tests. */
  readonly deadlineMs?: number;
}

/**
 * Builds the handler for a termination signal. Installing any handler turns off Node's own reaction
 * to the signal, so this one has to end the process in every case: after an orderly shutdown, after
 * a failed one, and when something never finishes closing.
 *
 * @param deps - The servers, the final clean-up, the logger and the way out.
 * @returns The handler. Calling it again while it runs does nothing.
 */
export function createShutdown(deps: ShutdownDeps): () => Promise<void> {
  const deadlineMs = deps.deadlineMs ?? DEFAULT_DEADLINE_MS;
  let started = false;

  return async () => {
    if (started) return;
    started = true;
    deps.logger.info('shutting down');

    const deadline = setTimeout(() => {
      deps.logger.warn({ deadlineMs }, 'shutdown took too long; stopping without waiting any further');
      deps.exit(1);
    }, deadlineMs);

    let exitCode = 0;
    try {
      await Promise.all(deps.servers.map((server) => server.close()));
      await deps.disconnect();
      deps.logger.info('shutdown complete');
    } catch (error) {
      deps.logger.error({ err: error }, 'shutdown failed');
      exitCode = 1;
    }
    clearTimeout(deadline);
    deps.exit(exitCode);
  };
}
