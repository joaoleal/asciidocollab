import type { FastifyInstance } from 'fastify';
import { authPluginWrapped } from '../plugins/auth';
import { originCheckPlugin } from '../plugins/origin-check';
import { rateLimitPluginWrapped } from '../plugins/rate-limit';
import { corsPluginWrapped } from '../plugins/cors';
import { httpsRedirectPluginWrapped } from '../plugins/https-redirect';
import { errorHandler, notFoundHandler } from '../plugins/error-handler';
import { fileTreeEventBusPlugin } from '../plugins/file-tree-event-bus';
import { projectEventPublisherPlugin } from '../plugins/project-event-publisher';
import { agentStreamRegistryPlugin } from '../plugins/agent-stream-registry';
import { contentWriteTrackerPlugin } from '../plugins/content-write-tracker';
import { gitOperationWatcherPlugin } from '../plugins/git-operation-watcher';
import { failedSignInPurge } from '../plugins/failed-sign-in-purge';
import { deletedFilesCleanUp } from '../plugins/deleted-files-clean-up';
import { recordCleanUp } from '../plugins/record-clean-up';
import { requireUuidPathParameters } from '../plugins/uuid-path-parameters';

/**
 * Registers all Fastify plugins and the global error/not-found handlers in the
 * exact order required by the server bootstrap.
 *
 * @param app - The Fastify instance to register plugins onto.
 */
export async function registerPlugins(app: FastifyInstance): Promise<void> {
  // First: an onRoute hook governs only the routes registered after it.
  requireUuidPathParameters(app);
  await app.register(fileTreeEventBusPlugin);
  await app.register(projectEventPublisherPlugin);
  await app.register(agentStreamRegistryPlugin);
  await app.register(contentWriteTrackerPlugin);
  await app.register(gitOperationWatcherPlugin);
  await app.register(failedSignInPurge);
  await app.register(recordCleanUp);
  await app.register(deletedFilesCleanUp);

  app.setErrorHandler(errorHandler);
  app.setNotFoundHandler(notFoundHandler);

  await app.register(httpsRedirectPluginWrapped);
  await app.register(corsPluginWrapped);
  await app.register(authPluginWrapped);
  await app.register(rateLimitPluginWrapped);
  await app.register(originCheckPlugin);
}
