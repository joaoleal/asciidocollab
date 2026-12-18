import pino from 'pino';
import type { GitWorkerHoldings, GitWorkerReleaseOutcome } from '@asciidocollab/infrastructure';
import { RELEASE_EXIT, WORKER_STOPPED_CONFIRMATION, releaseWorker, type WorkerReleaseStore } from '../src/worker-release.js';

const NOW = Date.parse('2026-12-01T10:00:00Z');
const ALIVE_WINDOW_MS = 60_000;
const HELD: GitWorkerHoldings = {
  presence: { instanceId: '550e8400-e29b-41d4-a716-446655440a01', heartbeatAt: new Date(NOW - 10 * 60_000) },
  operations: [
    {
      id: '550e8400-e29b-41d4-a716-446655440a02',
      projectId: '550e8400-e29b-41d4-a716-446655440a03',
      kind: 'PULL',
      heartbeatAt: new Date(NOW - 10 * 60_000),
    },
  ],
  projectLeases: [{ projectId: '550e8400-e29b-41d4-a716-446655440a04', expiresAt: new Date(NOW - 9 * 60_000) }],
};

/** A store that records what was asked of it and answers as told. */
function storeAnswering(outcome: GitWorkerReleaseOutcome) {
  const released: Array<{ workerId: string; aliveSince: Date }> = [];
  const store: WorkerReleaseStore = {
    holdings: async () => HELD,
    release: async (workerId, aliveSince) => {
      released.push({ workerId, aliveSince });
      return outcome;
    },
  };
  return { store, released };
}

/** Runs the command, collecting every message it gives the operator. */
async function run(commandLine: string[], outcome?: GitWorkerReleaseOutcome) {
  const messages: string[] = [];
  const logger = pino(
    { level: 'info' },
    {
      write: (line: string) => {
        messages.push(line);
      },
    },
  );
  const { store, released } = storeAnswering(
    outcome ?? {
      released: true,
      operationIds: [HELD.operations[0].id],
      leaseProjectIds: [HELD.projectLeases[0].projectId],
    },
  );
  const code = await releaseWorker({ args: commandLine, store, aliveWindowMs: ALIVE_WINDOW_MS, logger, now: () => NOW });
  // The messages themselves, unescaped, and every field logged with them.
  const output = messages
    .map((line) => {
      const { msg, ...fields }: { msg: string } = JSON.parse(line);
      return `${msg} ${JSON.stringify(fields)}`;
    })
    .join('\n');
  return { code, released, output };
}

describe('the command that releases a worker that will not come back', () => {
  it('only lists what the worker holds, and changes nothing, until the operator confirms it is stopped for good', async () => {
    const { code, released, output } = await run(['git-worker-b']);

    expect(code).toBe(RELEASE_EXIT.notReleased);
    expect(released).toEqual([]);
    expect(output).toContain(HELD.operations[0].id);
    expect(output).toContain(HELD.projectLeases[0].projectId);
    expect(output).toContain('holds 1 running operation(s) and 1 project lease(s)');
    expect(output).toContain('Nothing was changed');
    expect(output).toContain('NOT stopped');
    expect(output).toContain(WORKER_STOPPED_CONFIRMATION);
  });

  it('releases the worker once the operator confirms it, counting a heartbeat within the alive window as a worker that still runs', async () => {
    const { code, released, output } = await run(['git-worker-b', WORKER_STOPPED_CONFIRMATION]);

    expect(code).toBe(RELEASE_EXIT.released);
    expect(released).toEqual([{ workerId: 'git-worker-b', aliveSince: new Date(NOW - ALIVE_WINDOW_MS) }]);
    expect(output).toContain('Released worker "git-worker-b"');
    expect(output).toContain('1 operation(s) and the 1 project(s) it kept to itself');
    expect(output).toContain(HELD.projectLeases[0].projectId);
  });

  it('accepts the confirmation before the identity too', async () => {
    const { code, released } = await run([WORKER_STOPPED_CONFIRMATION, 'git-worker-b']);

    expect(code).toBe(RELEASE_EXIT.released);
    expect(released).toHaveLength(1);
  });

  it('reports a refusal when the worker still renews its identity', async () => {
    const lastHeartbeatAt = new Date(NOW - 1000);
    const { code, output } = await run(['git-worker-b', WORKER_STOPPED_CONFIRMATION], { released: false, lastHeartbeatAt });

    expect(code).toBe(RELEASE_EXIT.notReleased);
    expect(output).toContain('Refused');
    expect(output).toContain(lastHeartbeatAt.toISOString());
  });

  it.each([
    ['no identity', []],
    ['two identities', ['git-worker-b', 'git-worker-c', WORKER_STOPPED_CONFIRMATION]],
    ['an unknown flag', ['git-worker-b', '--force']],
    ['a mistyped identity', ['git worker b']],
  ])('refuses %s without touching anything', async (_case, commandLine) => {
    const { code, released } = await run(commandLine);

    expect(code).toBe(RELEASE_EXIT.usage);
    expect(released).toEqual([]);
  });

  it('lists a worker that holds nothing and never renewed its identity', async () => {
    const messages: string[] = [];
    const logger = pino({ level: 'info' }, { write: (line: string) => void messages.push(line) });
    const store: WorkerReleaseStore = {
      holdings: async () => ({
        presence: null,
        operations: [{ ...HELD.operations[0], heartbeatAt: null }],
        projectLeases: [],
      }),
      release: async () => ({ released: true, operationIds: [], leaseProjectIds: [] }),
    };

    const code = await releaseWorker({ args: ['git-worker-b'], store, aliveWindowMs: ALIVE_WINDOW_MS, logger });

    expect(code).toBe(RELEASE_EXIT.notReleased);
    expect(messages.join('')).toContain('"lastHeartbeatAt":null');
  });
});
