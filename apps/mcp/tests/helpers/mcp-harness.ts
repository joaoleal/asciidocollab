/**
 * @file Starts the real MCP server in front of the agent interface stand-in, and connects agents to it
 * through the real MCP SDK client, each signing its own DPoP proofs the way an MCP client must.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AgentApiClient } from '../../src/agent-api-client.js';
import type { AgentApiSession } from '../../src/agent-api-client.js';
import { generateDpopKey, signDpopProof } from '../../src/dpop.js';
import type { DpopKey } from '../../src/dpop.js';
import { createMcpHttpServer } from '../../src/server.js';
import type { McpHttpServer, McpServerSettings } from '../../src/server.js';
import { FakeAgentApi } from './fake-agent-api.js';

export const PUBLIC_URL = 'https://docs.example.test';
export const MCP_URL = `${PUBLIC_URL}/mcp`;

/** An agent: its key and the MCP token it holds. */
export interface TestAgent {
  readonly key: DpopKey;
  token: string;
}

/** The started pair. */
export interface McpHarness {
  readonly api: FakeAgentApi;
  readonly mcp: McpHttpServer;
  /** The local address of `/mcp`, where requests are actually sent. */
  readonly localUrl: string;
  /**
   * Makes an agent with its own key and an MCP token the stand-in knows.
   *
   * @param grantId - The grant the token acts under.
   * @param token - The token; a fresh one by default.
   * @returns The agent.
   */
  agent(grantId: string, token?: string): TestAgent;
  /**
   * Connects an agent with the MCP SDK client, every request signed with the agent's key.
   *
   * @param agent - The agent.
   * @returns The connected client and its transport.
   */
  connect(agent: TestAgent): Promise<{ client: Client; transport: StreamableHTTPClientTransport }>;
  /**
   * Signs the credentials of one MCP request.
   *
   * @param agent - The agent.
   * @param method - The HTTP method; POST by default.
   * @returns The `Authorization` and `DPoP` headers.
   */
  authHeaders(agent: TestAgent, method?: string): Record<string, string>;
  /**
   * Stops the clients, the MCP server and the stand-in.
   *
   * @returns Resolves once all are stopped.
   */
  stop(): Promise<void>;
}

/**
 * Signs the credentials of one MCP request.
 *
 * @param agent - The agent.
 * @param method - The HTTP method.
 * @returns The `Authorization` and `DPoP` headers.
 */
function authHeaders(agent: TestAgent, method = 'POST'): Record<string, string> {
  return {
    authorization: `DPoP ${agent.token}`,
    dpop: signDpopProof(agent.key, { method, url: MCP_URL, accessToken: agent.token, now: Date.now() }),
  };
}

/** Settings the tests start from. */
export const TEST_SETTINGS: McpServerSettings = {
  publicUrl: PUBLIC_URL,
  allowedOrigins: [PUBLIC_URL],
  maxSessions: 50,
  maxSessionsPerGrant: 10,
  maxConcurrentRequestsPerSession: 8,
  maxSubscriptionsPerSession: 20,
  sessionIdleMs: 30 * 60_000,
  streamMaxAgeMs: 2 * 60 * 60_000,
  failedAuthentication: { max: 30, windowMs: 60_000 },
  maxUploadBytes: 1_048_576,
  maxRememberedProofs: 100_000,
  trustedProxies: [],
  maxBodyReads: { total: 8, perAddress: 2 },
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
 * @returns The harness.
 */
export async function startMcpHarness(overrides: Partial<McpServerSettings> = {}, meGate?: MeGate): Promise<McpHarness> {
  const api = new FakeAgentApi(PUBLIC_URL);
  await api.start();
  const clientOptions: ConstructorParameters<typeof AgentApiClient>[0] = {
    apiUrl: api.apiUrl,
    publicUrl: PUBLIC_URL,
    key: generateDpopKey(),
    requestTimeoutMs: 5000,
    maxResponseBytes: 4 * 1_048_576,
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
    agent(grantId, token) {
      tokens += 1;
      const agent: TestAgent = { key: generateDpopKey(), token: token ?? `mcp-token-${tokens}` };
      api.issueMcpToken(agent.token, grantId, agent.key.thumbprint);
      return agent;
    },
    async connect(agent) {
      const transport = new StreamableHTTPClientTransport(new URL(localUrl), {
        fetch: async (url, init) => {
          const headers = new Headers(init?.headers);
          for (const [name, value] of Object.entries(authHeaders(agent, init?.method ?? 'GET'))) headers.set(name, value);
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
