import fp from 'fastify-plugin';
import type { FastifyInstance } from 'fastify';

/** How often the agent sweeps run. Expiry is also enforced on every use, so this only bounds table growth and notice delay. */
export const AGENT_SWEEP_INTERVAL_MS = 60_000;

/**
 * Runs one pass of the agent sweeps: expired credential rows, then expired, idle and quota-paused
 * grants, then unfinished accepts and old suggestions. Each sweep is atomic in the store, so concurrent passes on several API processes are safe.
 *
 * @param app - The Fastify instance carrying the agent container.
 * @returns Resolves once every sweep ran.
 */
export async function runAgentSweeps(app: FastifyInstance): Promise<void> {
  const credentials = await app.agent.sweepCredentials.execute();
  const grants = await app.agent.sweepGrants.execute();
  const suggestions = await app.agent.sweepSuggestions.execute();
  if (suggestions.outdated + suggestions.removedComments > 0) app.log.info({ suggestions }, 'agent sweep changed review items');
  if (grants.expired + grants.idle + grants.resumed > 0) app.log.info({ credentials, grants }, 'agent sweep changed grants');
}

/**
 * Schedules the agent sweeps on a fixed interval; the timer never keeps the process alive and is
 * cleared on close.
 *
 * @param app - The Fastify instance carrying the agent container.
 */
async function plugin(app: FastifyInstance): Promise<void> {
  const timer = setInterval(() => {
    void runAgentSweeps(app).catch((error: unknown) => app.log.warn({ err: error }, 'agent sweep failed'));
  }, AGENT_SWEEP_INTERVAL_MS);
  timer.unref();
  app.addHook('onClose', (_instance, done) => {
    clearInterval(timer);
    done();
  });
}

/** Fastify plugin running the agent credential, grant and suggestion sweeps. */
export const agentSweepsPlugin = fp(plugin, { name: 'agent-sweeps' });
