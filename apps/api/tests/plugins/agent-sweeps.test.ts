import Fastify from 'fastify';
import { AGENT_SWEEP_INTERVAL_MS, agentSweepsPlugin } from '../../src/plugins/agent-sweeps';
import { decorateApp } from '../helpers/decorate-app';

const NOTHING_CHANGED = { expired: 0, idle: 0, resumed: 0 };

/**
 * Builds an app whose sweeps are counted.
 *
 * @param sweepGrants - What the grant sweep does.
 * @returns The app and both sweep mocks.
 */
async function sweepingApp(sweepGrants: jest.Mock) {
  const app = Fastify();
  const sweepCredentials = jest.fn().mockResolvedValue({ deleted: 0 });
  decorateApp(app, 'agent', { sweepCredentials: { execute: sweepCredentials }, sweepGrants: { execute: sweepGrants } });
  await app.register(agentSweepsPlugin);
  await app.ready();
  return { app, sweepCredentials };
}

describe('agent sweeps plugin', () => {
  // Only the interval is faked: Fastify's boot runs on the real timers and immediates.
  beforeEach(() => jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'clearTimeout', 'queueMicrotask'] }));
  afterEach(() => jest.useRealTimers());

  it('runs both sweeps on every interval and stops once the server closes', async () => {
    const sweepGrants = jest.fn().mockResolvedValue(NOTHING_CHANGED);
    const { app, sweepCredentials } = await sweepingApp(sweepGrants);

    await jest.advanceTimersByTimeAsync(AGENT_SWEEP_INTERVAL_MS * 2);
    expect(sweepCredentials).toHaveBeenCalledTimes(2);
    expect(sweepGrants).toHaveBeenCalledTimes(2);

    await app.close();
    await jest.advanceTimersByTimeAsync(AGENT_SWEEP_INTERVAL_MS * 2);
    expect(sweepGrants).toHaveBeenCalledTimes(2);
  });

  it('expires undecided requests, abandoned edits, old marks, old suggestions, ended edit sessions and staged files past their day, also when another sweep fails', async () => {
    const app = Fastify();
    const others = {
      sweepSuggestions: { execute: jest.fn().mockResolvedValue({ outdated: 0, removedComments: 0 }) },
      sweepPendingActions: { execute: jest.fn().mockResolvedValue({ expired: 1, unsettled: 1 }) },
      sweepEdits: { execute: jest.fn().mockResolvedValue(1) },
      sweepChangeMarkers: { execute: jest.fn().mockResolvedValue(0) },
      sweepEditSessions: { execute: jest.fn().mockResolvedValue(2) },
      sweepStagedAssets: { execute: jest.fn().mockResolvedValue(1) },
    };
    const failing = { execute: jest.fn().mockRejectedValue(new Error('database away')) };
    decorateApp(app, 'agent', { sweepCredentials: failing, sweepGrants: failing, ...others });
    await app.register(agentSweepsPlugin);
    await app.ready();

    await jest.advanceTimersByTimeAsync(AGENT_SWEEP_INTERVAL_MS);
    for (const { execute } of Object.values(others)) expect(execute).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it('keeps sweeping after a pass fails', async () => {
    const sweepGrants = jest.fn().mockRejectedValueOnce(new Error('database away')).mockResolvedValue(NOTHING_CHANGED);
    const { app } = await sweepingApp(sweepGrants);

    await jest.advanceTimersByTimeAsync(AGENT_SWEEP_INTERVAL_MS * 2);
    expect(sweepGrants).toHaveBeenCalledTimes(2);
    await app.close();
  });
});
