import { AgentClient } from '@asciidocollab/domain';
import { startTestContainer, stopTestContainer } from '@asciidocollab/testing';
import { addPreconfiguredAgentClients } from '../../src/bootstrap/preconfigured-agent-clients';
import { PRECONFIGURED_AGENT_CLIENTS } from '../../src/config/preconfigured-agent-clients';
import { buildServer } from '../../src/index';
import { setupTestEnvironment } from '../helpers/test-environment';

const logger = { info: jest.fn(), warn: jest.fn() };
const COUNT = PRECONFIGURED_AGENT_CLIENTS.length;

beforeEach(() => {
  jest.clearAllMocks();
});

describe('adding the preconfigured programs at start', () => {
  it('tries again in the background when the database does not answer, without failing the start', async () => {
    const execute = jest.fn().mockRejectedValueOnce(new Error('connection refused')).mockResolvedValue(COUNT);
    const stop = await addPreconfiguredAgentClients({ seed: { execute }, logger, retryDelayMs: 5 });
    expect(logger.warn).toHaveBeenCalledTimes(1);
    await new Promise((resolve) => setTimeout(resolve, 100));
    stop();
    expect(execute).toHaveBeenCalledTimes(2);
    expect(logger.info).toHaveBeenCalledWith({ added: COUNT }, expect.any(String));
  });

  it('does not hold the start for a database that hangs', async () => {
    const execute = jest.fn(() => new Promise<number>(() => {}));
    const stop = await addPreconfiguredAgentClients({ seed: { execute }, logger, waitMs: 5 });
    stop();
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('stops trying once the server stops', async () => {
    const execute = jest.fn().mockRejectedValue(new Error('connection refused'));
    const stop = await addPreconfiguredAgentClients({ seed: { execute }, logger, retryDelayMs: 5 });
    stop();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(execute).toHaveBeenCalledTimes(1);
  });
});

describe('the preconfigured programs in the database', () => {
  let testContext: Awaited<ReturnType<typeof startTestContainer>>;
  const servers: Awaited<ReturnType<typeof buildServer>>[] = [];

  /**
   * Starts an API process on the test database, as far as adding the programs.
   *
   * @returns The server.
   */
  async function start() {
    const app = await buildServer({ prisma: testContext.client });
    servers.push(app);
    const stop = await addPreconfiguredAgentClients({ seed: app.agent.seedClients, logger });
    stop();
    return app;
  }

  beforeAll(async () => {
    setupTestEnvironment();
    testContext = await startTestContainer();
  }, 120_000);

  afterAll(async () => {
    for (const app of servers) await app.close();
    await stopTestContainer(testContext);
  });

  it('are added once, approved, by two processes starting together', async () => {
    await Promise.all([start(), start()]);
    expect(logger.warn).not.toHaveBeenCalled();
    const rows = await testContext.client.agentClient.findMany();
    expect(rows.map(({ clientId }) => clientId).toSorted()).toEqual(PRECONFIGURED_AGENT_CLIENTS.map(({ clientId }) => clientId).toSorted());
    expect(new Set(rows.map(({ state, createdVia }) => `${state} ${createdVia}`))).toEqual(new Set(['APPROVED PRECONFIGURED']));
  });

  it('stay removed, suspended or as they were through a restart, which adds only what is missing', async () => {
    const app = await start();
    const { clients } = app.agent;
    const change = async (index: number, apply: (client: AgentClient) => AgentClient) => {
      const stored = await clients.findByClientId(PRECONFIGURED_AGENT_CLIENTS[index]?.clientId ?? '');
      if (stored === null) throw new Error('The program was not added');
      await clients.change(stored.id, apply);
      return stored.clientId;
    };
    const removed = await change(0, (client) => client.remove(new Date()));
    const suspended = await change(1, (client) => client.suspend(new Date()));
    const missing = PRECONFIGURED_AGENT_CLIENTS[2]?.clientId ?? '';
    await testContext.client.agentClient.delete({ where: { clientId: missing } });

    const restarted = await start();

    const after = await Promise.all([removed, suspended, missing].map((clientId) => restarted.agent.clients.findByClientId(clientId)));
    expect(after.map((client) => client?.state)).toEqual(['REMOVED', 'SUSPENDED', 'APPROVED']);
    expect(await testContext.client.agentClient.count()).toBe(COUNT);
  });
});
