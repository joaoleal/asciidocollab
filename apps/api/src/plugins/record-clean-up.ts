import fp from 'fastify-plugin';
import type { FastifyInstance } from 'fastify';
import { SweepExpiredRecordsUseCase } from '@asciidocollab/domain';
import { SystemClock } from '@asciidocollab/infrastructure';

const MINUTE_MS = 60_000;

/** The longest wait a timer takes; anything longer would fire at once, over and over. */
const TIMER_MAX_MS = 2 ** 31 - 1;

/**
 * Runs one clean-up of old records and logs what it deleted.
 *
 * @param app - The Fastify instance with the configuration and the repositories.
 * @returns Resolves once every kind was cleaned up or its failure logged.
 */
export async function runRecordCleanUp(app: FastifyInstance): Promise<void> {
  const { retentionDays, batchSize } = app.config.cleanUp;
  const useCase = new SweepExpiredRecordsUseCase({
    records: app.repos.expiredRecords,
    retentionDays,
    batchSize,
    clock: new SystemClock(),
    logger: { warn: (message, { error, ...meta } = {}) => app.log.warn({ ...meta, err: error }, message) },
  });
  const deleted = await useCase.execute();
  if (Object.keys(deleted).length > 0) app.log.info({ deleted }, 'deleted old records');
}

/**
 * Cleans up on a fixed interval, never twice at once. The timer keeps no process alive and is cleared on close.
 *
 * @param app - The Fastify instance with the configuration and the repositories.
 */
async function plugin(app: FastifyInstance): Promise<void> {
  let running = false;
  const cleanUp = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      await runRecordCleanUp(app);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void cleanUp(), Math.min(app.config.cleanUp.intervalMinutes * MINUTE_MS, TIMER_MAX_MS));
  timer.unref();
  app.addHook('onClose', (_instance, done) => {
    clearInterval(timer);
    done();
  });
}

/** Fastify plugin that deletes records nobody deletes by hand, once they are old enough. */
export const recordCleanUp = fp(plugin, { name: 'record-clean-up' });
