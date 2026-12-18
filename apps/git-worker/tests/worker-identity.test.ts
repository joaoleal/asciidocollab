import pino from 'pino';
import { holdWorkerIdentity, WorkerIdentityInUseError } from '../src/worker-identity.js';
import { InMemoryWorkerPresence } from './helpers/in-memory-worker-presence.js';

const WORKER_ID = 'git-worker-a';
const ALIVE_WINDOW_MS = 60_000;
const BEAT_INTERVAL_MS = 15_000;
const logger = pino({ level: 'silent' });

describe('holding the worker identity', () => {
  let time: number;
  let presence: InMemoryWorkerPresence;
  const sleeps: number[] = [];

  beforeEach(() => {
    jest.useFakeTimers();
    time = Date.parse('2026-12-01T10:00:00Z');
    sleeps.length = 0;
    presence = new InMemoryWorkerPresence(() => time);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  function hold(onLost: () => void = () => {}) {
    return holdWorkerIdentity({
      workerId: WORKER_ID,
      presence,
      aliveWindowMs: ALIVE_WINDOW_MS,
      beatIntervalMs: BEAT_INTERVAL_MS,
      logger,
      onLost,
      now: () => time,
      sleep: async (ms) => {
        sleeps.push(ms);
        time += ms;
      },
    });
  }

  it('takes an identity nobody holds at once', async () => {
    const held = await hold();

    expect(sleeps).toEqual([]);
    expect(presence.records.get(WORKER_ID)?.instanceId).toBe(held.instanceId);
    await held.leave();
  });

  it('takes an identity whose last process stopped renewing it longer ago than the alive window, at once', async () => {
    presence.records.set(WORKER_ID, { instanceId: 'crashed-long-ago', heartbeatAt: new Date(time - ALIVE_WINDOW_MS) });

    const held = await hold();

    expect(sleeps).toEqual([]);
    expect(presence.records.get(WORKER_ID)?.instanceId).toBe(held.instanceId);
    await held.leave();
  });

  it('takes the identity of a process that crashed a moment ago once its record has stood still for the alive window', async () => {
    presence.records.set(WORKER_ID, { instanceId: 'just-crashed', heartbeatAt: new Date(time - 1000) });

    const held = await hold();

    expect(sleeps.reduce((total, ms) => total + ms, 0)).toBe(ALIVE_WINDOW_MS);
    expect(Math.max(...sleeps)).toBeLessThanOrEqual(BEAT_INTERVAL_MS);
    expect(presence.records.get(WORKER_ID)?.instanceId).toBe(held.instanceId);
    await held.leave();
  });

  it('refuses to start while another process still renews the identity', async () => {
    presence.records.set(WORKER_ID, { instanceId: 'still-running', heartbeatAt: new Date(time - 1000) });
    let reads = 0;
    presence.onRead = () => {
      reads += 1;
      if (reads === 3) presence.renewAsOther(WORKER_ID, 'still-running');
    };

    await expect(hold()).rejects.toBeInstanceOf(WorkerIdentityInUseError);
    expect(presence.records.get(WORKER_ID)?.instanceId).toBe('still-running');
  });

  it('names the identity and the setting in its refusal', () => {
    const refusal = new WorkerIdentityInUseError(WORKER_ID);

    expect(refusal.message).toContain(`"${WORKER_ID}"`);
    expect(refusal.message).toContain('ASCIIDOCOLLAB_GIT_WORKER_ID');
  });

  it('starts as soon as the previous process gives the identity up while it waits', async () => {
    presence.records.set(WORKER_ID, { instanceId: 'shutting-down', heartbeatAt: new Date(time - 1000) });
    let reads = 0;
    presence.onRead = () => {
      reads += 1;
      if (reads === 2) presence.records.delete(WORKER_ID);
    };

    const held = await hold();

    expect(sleeps).toHaveLength(1);
    expect(presence.records.get(WORKER_ID)?.instanceId).toBe(held.instanceId);
    await held.leave();
  });

  it('refuses to start when another process takes the identity between the last look and its own claim', async () => {
    jest.spyOn(presence, 'take').mockResolvedValue(false);

    await expect(hold()).rejects.toBeInstanceOf(WorkerIdentityInUseError);
  });

  it('renews the identity while it runs', async () => {
    const held = await hold();
    const beat = jest.spyOn(presence, 'beat');

    await jest.advanceTimersByTimeAsync(BEAT_INTERVAL_MS * 3);

    expect(beat).toHaveBeenCalledTimes(3);
    expect(beat).toHaveBeenCalledWith(WORKER_ID, held.instanceId);
    await held.leave();
  });

  it('stops the process once another one has taken the identity, and only once', async () => {
    const onLost = jest.fn();
    const held = await hold(onLost);

    presence.renewAsOther(WORKER_ID, 'the-other-process');
    await jest.advanceTimersByTimeAsync(BEAT_INTERVAL_MS * 3);

    expect(onLost).toHaveBeenCalledTimes(1);
    await held.leave();
    expect(presence.records.get(WORKER_ID)?.instanceId).toBe('the-other-process');
  });

  it('stops the process once an operator released the identity', async () => {
    const onLost = jest.fn();
    await hold(onLost);

    presence.records.delete(WORKER_ID);
    await jest.advanceTimersByTimeAsync(BEAT_INTERVAL_MS);

    expect(onLost).toHaveBeenCalledTimes(1);
  });

  it('keeps going when a renewal fails to reach the database', async () => {
    const onLost = jest.fn();
    const held = await hold(onLost);
    jest.spyOn(presence, 'beat').mockRejectedValueOnce(new Error('the database is away'));

    await jest.advanceTimersByTimeAsync(BEAT_INTERVAL_MS * 2);

    expect(onLost).not.toHaveBeenCalled();
    expect(presence.records.get(WORKER_ID)?.instanceId).toBe(held.instanceId);
    await held.leave();
  });

  it('gives the identity up on leaving, so the next process starts at once, and renews it no more', async () => {
    const held = await hold();
    const beat = jest.spyOn(presence, 'beat');

    await held.leave();
    await jest.advanceTimersByTimeAsync(BEAT_INTERVAL_MS * 2);

    expect(presence.records.has(WORKER_ID)).toBe(false);
    expect(beat).not.toHaveBeenCalled();
  });
});
