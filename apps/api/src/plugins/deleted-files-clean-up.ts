import fp from 'fastify-plugin';
import type { FastifyInstance } from 'fastify';
import { SettleSetAsideFilesUseCase } from '@asciidocollab/domain';

/** How often files of unfinished deletions are looked for, in ms, for those another process left. */
export const DELETED_FILES_INTERVAL_MS = 600_000;

/**
 * Settles the files of deletions that a process did not live to finish: back to a node that is still there, gone
 * with one that is not. Run before the API listens, so that nobody finds a file without its content.
 *
 * @param app - The Fastify instance with the repositories and the stores.
 * @returns Resolves once it is done or its failure logged.
 */
export async function settleDeletedFiles(app: FastifyInstance): Promise<void> {
  const useCase = new SettleSetAsideFilesUseCase({
    fileNodeRepo: app.repos.fileNode,
    projectRepo: app.repos.project,
    fileStore: app.stores.fileStore,
    logger: { warn: (message, { error, ...meta } = {}) => app.log.warn({ ...meta, err: error }, message) },
  });
  try {
    const { putBack, removed } = await useCase.execute();
    if (putBack + removed > 0) app.log.info({ putBack, removed }, 'settled the files of unfinished deletions');
  } catch (error) {
    app.log.warn({ err: error }, 'could not look for the files of unfinished deletions');
  }
}

/**
 * Settles them on a fixed interval, never twice at once. The timer keeps no process alive and is cleared on close.
 *
 * @param app - The Fastify instance with the repositories and the stores.
 */
async function plugin(app: FastifyInstance): Promise<void> {
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    void settleDeletedFiles(app).finally(() => {
      running = false;
    });
  }, DELETED_FILES_INTERVAL_MS);
  timer.unref();
  app.addHook('onClose', (_instance, done) => {
    clearInterval(timer);
    done();
  });
}

/** Fastify plugin that finishes what a process ended in the middle of. */
export const deletedFilesCleanUp = fp(plugin, { name: 'deleted-files-clean-up' });
