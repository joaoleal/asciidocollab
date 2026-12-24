import fp from 'fastify-plugin';
import type { FastifyInstance } from 'fastify';

/** How often the agent sweeps run. Expiry is also enforced on every use, so this only bounds table growth and notice delay. */
export const AGENT_SWEEP_INTERVAL_MS = 60_000;

/** One sweep: its name in the log and how to run it, giving what it changed or null for nothing worth a line. */
type Sweep = readonly [name: string, run: (app: FastifyInstance) => Promise<object | null>];

/** Every sweep of the agent interface, in the order they run. */
const SWEEPS: readonly Sweep[] = [
  ['credentials', async ({ agent }) => {
    await agent.sweepCredentials.execute();
    return null;
  }],
  ['grants', async ({ agent }) => {
    const grants = await agent.sweepGrants.execute();
    return grants.expired + grants.idle + grants.resumed > 0 ? grants : null;
  }],
  ['suggestions', async ({ agent }) => {
    const suggestions = await agent.sweepSuggestions.execute();
    return suggestions.outdated + suggestions.removedComments > 0 ? suggestions : null;
  }],
  ['direct edits', async ({ agent }) => {
    const recorded = await agent.sweepEdits.execute();
    return recorded > 0 ? { recorded } : null;
  }],
  ['pending actions', async ({ agent }) => {
    const actions = await agent.sweepPendingActions.execute();
    return actions.expired + actions.unsettled > 0 ? actions : null;
  }],
  ['change markers', async ({ agent }) => {
    const deleted = await agent.sweepChangeMarkers.execute();
    return deleted > 0 ? { deleted } : null;
  }],
  ['edit sessions', async ({ agent }) => {
    const deleted = await agent.sweepEditSessions.execute();
    return deleted > 0 ? { deleted } : null;
  }],
  ['staged files', async ({ agent }) => {
    const removed = await agent.sweepStagedAssets.execute();
    return removed > 0 ? { removed } : null;
  }],
];

/**
 * Runs one pass of the agent sweeps. Each sweep is atomic in the store, so concurrent passes on several
 * API processes are safe, and one that fails is logged and keeps none of the others from running.
 *
 * @param app - The Fastify instance carrying the agent container.
 * @returns Resolves once every sweep ran.
 */
export async function runAgentSweeps(app: FastifyInstance): Promise<void> {
  for (const [name, run] of SWEEPS) {
    try {
      const changed = await run(app);
      if (changed !== null) app.log.info({ sweep: name, changed }, 'agent sweep changed records');
    } catch (error) {
      app.log.warn({ err: error, sweep: name }, 'agent sweep failed');
    }
  }
}

/**
 * Schedules the agent sweeps on a fixed interval; the timer never keeps the process alive and is
 * cleared on close.
 *
 * @param app - The Fastify instance carrying the agent container.
 */
async function plugin(app: FastifyInstance): Promise<void> {
  const timer = setInterval(() => {
    void runAgentSweeps(app);
  }, AGENT_SWEEP_INTERVAL_MS);
  timer.unref();
  app.addHook('onClose', (_instance, done) => {
    clearInterval(timer);
    done();
  });
}

/** Fastify plugin running every agent sweep. */
export const agentSweepsPlugin = fp(plugin, { name: 'agent-sweeps' });
