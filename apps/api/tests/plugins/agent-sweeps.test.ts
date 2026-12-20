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

  it('keeps sweeping after a pass fails', async () => {
    const sweepGrants = jest.fn().mockRejectedValueOnce(new Error('database away')).mockResolvedValue(NOTHING_CHANGED);
    const { app } = await sweepingApp(sweepGrants);

    await jest.advanceTimersByTimeAsync(AGENT_SWEEP_INTERVAL_MS * 2);
    expect(sweepGrants).toHaveBeenCalledTimes(2);
    await app.close();
  });
});
