import Fastify from 'fastify';
import { createShutdown } from '../../src/lib/graceful-shutdown';

const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };

/** Records the order things happen in. */
function recorder() {
  const steps: string[] = [];
  return {
    steps,
    server: (name: string) => ({
      close: async () => {
        steps.push(`close ${name}`);
      },
    }),
    disconnect: async () => {
      steps.push('disconnect');
    },
    exit: (code: number) => {
      steps.push(`exit ${code}`);
    },
  };
}

describe('createShutdown', () => {
  beforeEach(() => jest.clearAllMocks());

  it('closes every server, then releases the database, then ends the process', async () => {
    const { steps, server, disconnect, exit } = recorder();
    await createShutdown({ servers: [server('public'), server('internal')], disconnect, exit, logger })();
    expect(steps).toEqual(['close public', 'close internal', 'disconnect', 'exit 0']);
  });

  it('stops a real server from listening', async () => {
    const app = Fastify();
    app.get('/health', async () => 'ok');
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const { steps, disconnect, exit } = recorder();
    const before = await fetch(`${address}/health`);
    expect(before.status).toBe(200);

    await createShutdown({ servers: [app], disconnect, exit, logger })();

    await expect(fetch(`${address}/health`)).rejects.toThrow();
    expect(steps).toEqual(['disconnect', 'exit 0']);
  });

  it('runs once, however many signals arrive', async () => {
    const { steps, server, disconnect, exit } = recorder();
    const shutdown = createShutdown({ servers: [server('public')], disconnect, exit, logger });
    await Promise.all([shutdown(), shutdown()]);
    expect(steps).toEqual(['close public', 'disconnect', 'exit 0']);
  });

  it('ends the process with a failure when closing fails', async () => {
    const { steps, disconnect, exit } = recorder();
    const broken = { close: () => Promise.reject(new Error('cannot close')) };
    await createShutdown({ servers: [broken], disconnect, exit, logger })();
    expect(steps).toEqual(['exit 1']);
    expect(logger.error).toHaveBeenCalledTimes(1);
  });

  it('ends the process at the deadline when a server never finishes closing', async () => {
    const { disconnect } = recorder();
    const stuck = { close: () => new Promise<void>(() => {}) };
    const code = await new Promise<number>((resolve) => {
      void createShutdown({ servers: [stuck], disconnect, exit: resolve, logger, deadlineMs: 20 })();
    });
    expect(code).toBe(1);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});
