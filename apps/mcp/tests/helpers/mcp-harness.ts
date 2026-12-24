/**
 * @file Starts the real MCP server in front of the agent interface stand-in, and connects agents to it
 * through the real MCP SDK client, each sending its Bearer token the way an MCP client must.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AgentApiClient } from '../../src/agent-api-client.js';
import type { AgentApiSession } from '../../src/agent-api-client.js';
import { MAX_ANSWER_BYTES } from '../../src/answers.js';
import { createMcpHttpServer } from '../../src/server.js';
import type { McpHttpServer, McpServerSettings } from '../../src/server.js';
import { FakeAgentApi, TEST_INTERNAL_SECRET } from './fake-agent-api.js';

export const PUBLIC_URL = 'https://docs.example.test';
export const MCP_URL = `${PUBLIC_URL}/mcp`;

/** An agent: the MCP token it holds now. */
export interface TestAgent {
  token: string;
}

/** The started pair. */
export interface McpHarness {
  readonly api: FakeAgentApi;
  readonly mcp: McpHttpServer;
  /** The local address of `/mcp`, where requests are actually sent. */
  readonly localUrl: string;
  /**
   * Makes an agent with an MCP token the stand-in knows.
   *
   * @param grantId - The grant the token acts under.
   * @param token - The token; a fresh one by default.
   * @param personId - Whose grant it is; a person of that grant alone by default.
   * @returns The agent.
   */
  agent(grantId: string, token?: string, personId?: string): TestAgent;
  /**
   * Connects an agent with the MCP SDK client, every request carrying the token the agent then holds.
   *
   * @param agent - The agent.
   * @returns The connected client and its transport.
   */
  connect(agent: TestAgent): Promise<{ client: Client; transport: StreamableHTTPClientTransport }>;
  /**
   * Words the credentials of one MCP request.
   *
   * @param agent - The agent.
   * @returns The `Authorization` header.
   */
  authHeaders(agent: TestAgent): Record<string, string>;
  /**
   * Stops the clients, the MCP server and the stand-in.
   *
   * @returns Resolves once all are stopped.
   */
  stop(): Promise<void>;
}

/**
 * Words the credentials of one MCP request.
 *
 * @param agent - The agent.
 * @returns The `Authorization` header.
 */
function authHeaders(agent: TestAgent): Record<string, string> {
  return { authorization: `Bearer ${agent.token}` };
}

/** Settings the tests start from. */
export const TEST_SETTINGS: McpServerSettings = {
  publicUrl: PUBLIC_URL,
  allowedOrigins: [PUBLIC_URL],
  maxSessions: 50,
  maxSessionsPerGrant: 10,
  maxSessionsPerPerson: 50,
  maxConcurrentRequestsPerPerson: 16,
  maxSubscriptionsPerSession: 20,
  sessionIdleMs: 30 * 60_000,
  streamMaxAgeMs: 2 * 60 * 60_000,
  failedAuthentication: { max: 30, windowMs: 60_000 },
  maxUploadBytes: 1_048_576,
  trustedProxies: [],
  maxBodyReads: { total: 8, perAddress: 4, perPerson: 2 },
};

/** Holds the MCP server's reading of `/me` until a test lets it go. */
export interface MeGate {
  /**
   * Called each time the server has read `/me`; the read resumes when the returned promise settles.
   *
   * @returns When the read may go on.
   */
  readonly held: () => Promise<void>;
}

/**
 * An agent-interface client whose sessions wait on a gate after reading `/me`, so a test can make many
 * opens resume in the same turn of the event loop, as answers parsed together would.
 */
class GatedAgentApiClient extends AgentApiClient {
  /**
   * @param options - The client options.
   * @param gate - What each `/me` read waits on.
   */
  constructor(
    options: ConstructorParameters<typeof AgentApiClient>[0],
    private readonly gate: MeGate,
  ) {
    super(options);
  }

  /**
   * Opens a session whose `/me` reads wait on the gate.
   *
   * @returns The session.
   */
  override openSession(): AgentApiSession {
    const session = super.openSession();
    const call = session.call.bind(session);
    session.call = async (request, subject) => {
      const answer = await call(request, subject);
      if (request.path === '/me') await this.gate.held();
      return answer;
    };
    return session;
  }
}

/**
 * Starts the stand-in API and the MCP server.
 *
 * @param overrides - Settings to change.
 * @param meGate - Holds every `/me` read until the test lets it go; none by default.
 * @param requestTimeoutMs - How long one call to the stand-in may take.
 * @returns The harness.
 */
export async function startMcpHarness(overrides: Partial<McpServerSettings> = {}, meGate?: MeGate, requestTimeoutMs = 5000): Promise<McpHarness> {
  const api = new FakeAgentApi(PUBLIC_URL);
  await api.start();
  const clientOptions: ConstructorParameters<typeof AgentApiClient>[0] = {
    apiUrl: api.apiUrl,
    internalSecret: TEST_INTERNAL_SECRET,
    requestTimeoutMs,
    maxResponseBytes: MAX_ANSWER_BYTES,
  };
  const client = meGate === undefined ? new AgentApiClient(clientOptions) : new GatedAgentApiClient(clientOptions, meGate);
  const mcp = createMcpHttpServer({ ...TEST_SETTINGS, ...overrides }, { client });
  const port = await mcp.listen(0, '127.0.0.1');
  const localUrl = `http://127.0.0.1:${port}/mcp`;
  let tokens = 0;
  const clients: Client[] = [];

  return {
    api,
    mcp,
    localUrl,
    agent(grantId, token, personId) {
      tokens += 1;
      const agent: TestAgent = { token: token ?? `mcp-token-${tokens}` };
      api.issueMcpToken(agent.token, grantId, personId);
      return agent;
    },
    async connect(agent) {
      const transport = new StreamableHTTPClientTransport(new URL(localUrl), {
        fetch: async (url, init) => {
          const headers = new Headers(init?.headers);
          for (const [name, value] of Object.entries(authHeaders(agent))) headers.set(name, value);
          return fetch(url, { ...init, headers });
        },
      });
      const sdkClient = new Client({ name: 'parity-test', version: '1.0.0' });
      await sdkClient.connect(transport);
      clients.push(sdkClient);
      return { client: sdkClient, transport };
    },
    authHeaders,
    async stop() {
      await Promise.all(clients.map(async (connected) => connected.close()));
      await mcp.close();
      await api.stop();
    },
  };
}
