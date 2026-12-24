import { test, expect, request as playwrightRequest } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  LOOPBACK_CALLBACK,
  addClient,
  agentRequest,
  authorizeUrl,
  exchangeMcpToken,
  pkcePair,
  publicAddress,
  removeClient,
  required,
  serviceSecretHeader,
  signIn,
  stringAt,
  tokenRequest,
} from './helpers/agent';
import { callTool, edgeFetch } from './helpers/mcp';
import { ensureTestUser, loginAdminViaApi } from './helpers/test-user';
import { cleanupProject, createProject, createTestFile } from './helpers/test-project';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

/** Paths a personal or non-expiring token would be issued from, if the API had such a route. */
const PERSONAL_TOKEN_PATHS = ['/auth/me/tokens', '/auth/me/api-tokens', '/auth/me/personal-access-tokens', '/auth/tokens', '/api/tokens'];

test.describe.configure({ mode: 'serial' });

/**
 * The ids of the projects an agent API page lists.
 *
 * @param body - The page's parsed body.
 * @returns Each project's id.
 */
function listedIds(body: unknown): string[] {
  const items: unknown = body !== null && typeof body === 'object' ? Reflect.get(body, 'items') : undefined;
  if (!Array.isArray(items)) throw new Error('expected an items array');
  return items.map((item: unknown) => stringAt(item, 'id'));
}

/** One program as the administration lists it. */
interface ListedClient {
  /** Its row. */
  readonly id: string;
  /** What it sends as `client_id`. */
  readonly clientId: string;
  /** The name shown. */
  readonly name: string;
  /** Whether it may be connected. */
  readonly state: string;
  /** How it came to be listed. */
  readonly createdVia: string;
  /** Where it may receive access. */
  readonly redirectUris: string[];
  /** When its ID page was last reviewed. */
  readonly reviewedAt: string | null;
}

/**
 * Lists the programs an administrator sees.
 *
 * @param page - Holds the administrator session.
 * @param query - Text in the name or client id; empty for the first hundred.
 * @returns The programs.
 */
async function listedClients(page: Page, query = ''): Promise<ListedClient[]> {
  const response = await page.request.get(`${API_URL}/admin/agents/clients?limit=100&q=${encodeURIComponent(query)}`);
  expect(response.ok(), await response.text()).toBe(true);
  const { data }: { data: ListedClient[] } = await response.json();
  return data;
}

/** What each test works with. */
interface Setting {
  /** A request context without the browser's cookies. */
  readonly agentContext: APIRequestContext;
  /** The unique number names end in. */
  readonly stamp: number;
}

/**
 * Runs a test as the signed-in administrator with agents on, then puts the instance setting back.
 *
 * @param page - The browser page; it holds the administrator session.
 * @param body - The test.
 */
async function withAgentsOn(page: Page, body: (setting: Setting) => Promise<void>): Promise<void> {
  await ensureTestUser();
  await loginAdminViaApi(page);
  const settings = await required('read agent settings', await page.request.get(`${API_URL}/admin/agents/settings`));
  const previousMode = stringAt(settings, 'mode');
  const agentContext = await playwrightRequest.newContext();
  try {
    await required('turn agents on', await page.request.patch(`${API_URL}/admin/agents/settings`, { data: { mode: 'on' } }));
    await body({ agentContext, stamp: Date.now() });
  } finally {
    await agentContext.dispose();
    await page.request.patch(`${API_URL}/admin/agents/settings`, { data: { mode: previousMode } });
  }
}

/**
 * Makes a project that lets agents suggest.
 *
 * @param page - Holds the owner's session.
 * @param name - Its unique name.
 * @returns Its id.
 */
async function createAgentProject(page: Page, name: string): Promise<string> {
  const projectId = await createProject(page, name);
  await required(
    'allow suggestions',
    await page.request.put(`${API_URL}/projects/${projectId}/agent-policy`, { data: { mode: 'SUGGEST_ONLY' } }),
  );
  return projectId;
}

test('an assistant signs in through the browser for one project, reads only it, and loses access when revoked', async ({ page }) => {
  test.setTimeout(120_000);
  await withAgentsOn(page, async ({ agentContext, stamp }) => {
    const clientName = `E2E agent ${stamp}`;
    const bookName = `Agent Book ${stamp}`;
    const projectIds: string[] = [];
    try {
      const bookId = await createAgentProject(page, bookName);
      projectIds.push(bookId);
      const secretId = await createAgentProject(page, `Agent Secret ${stamp}`);
      projectIds.push(secretId);
      await createTestFile(page, bookId, null, 'install.adoc');
      const clientId = await addClient(page, clientName);

      const mcpToken = await test.step('the user allows it into one project', async () => {
        const tokens = await signIn(page, agentContext, { id: clientId, name: clientName }, bookName, 'projects:read files:read');
        expect(tokens.body).toMatchObject({ token_type: 'Bearer', scope: 'projects:read files:read' });
        const expiresIn = Number(tokens.body !== null && typeof tokens.body === 'object' ? Reflect.get(tokens.body, 'expires_in') : Number.NaN);
        expect(expiresIn).toBeGreaterThan(0);
        expect(expiresIn).toBeLessThanOrEqual(600);
        return tokens.mcpToken;
      });

      const accessToken = await test.step('the MCP server exchanges its token for one that lives at most five minutes', async () => {
        const exchanged = await exchangeMcpToken(agentContext, mcpToken);
        expect(exchanged.status).toBe(200);
        const expiresIn = Number(exchanged.body !== null && typeof exchanged.body === 'object' ? Reflect.get(exchanged.body, 'expiresIn') : Number.NaN);
        expect(expiresIn).toBeGreaterThan(0);
        expect(expiresIn).toBeLessThanOrEqual(300);
        return stringAt(exchanged.body, 'accessToken');
      });

      await test.step('the agent reads the granted project and gets 404 for the other', async () => {
        const projects = await agentRequest(agentContext, 'GET', '/agent/v1/projects', { accessToken });
        expect(projects.status).toBe(200);
        expect(listedIds(projects.body)).toEqual([bookId]);
        const files = await agentRequest(agentContext, 'GET', `/agent/v1/projects/${bookId}/files`, { accessToken });
        expect(files.status).toBe(200);
        expect(JSON.stringify(files.body)).toContain('install.adoc');
        const secret = await agentRequest(agentContext, 'GET', `/agent/v1/projects/${secretId}`, { accessToken });
        expect(secret.status).toBe(404);
      });

      await test.step('nobody but the MCP server finds the agent interface or the exchange, whatever token they hold', async () => {
        const unknown = await agentContext.get(`${API_URL}/no-such-route`);
        expect(unknown.status()).toBe(404);
        for (const token of [accessToken, mcpToken]) {
          const direct = await agentContext.get(`${API_URL}/agent/v1/projects`, { headers: { authorization: `Bearer ${token}` } });
          expect(direct.status()).toBe(404);
          expect(await direct.json()).toEqual(await unknown.json());
        }
        const exchange = await agentContext.post(`${API_URL}/internal/agent/exchange`, { data: { token: mcpToken } });
        expect(exchange.status()).toBe(404);
        expect(await exchange.text()).not.toContain('accessToken');
      });

      await test.step('the assistant’s own token is refused on the agent interface, the service secret notwithstanding', async () => {
        const unexchanged = await agentRequest(agentContext, 'GET', '/agent/v1/projects', { accessToken: mcpToken });
        expect(unexchanged.status).toBe(401);
        expect(JSON.stringify(unexchanged.body)).toContain('invalid_token');
      });

      await test.step('the browser session is refused on the agent API', async () => {
        const direct = await page.request.get(`${API_URL}/agent/v1/projects`);
        expect(direct.status()).toBe(404);
        const withCookie = await page.request.get(`${API_URL}/agent/v1/projects`, { headers: serviceSecretHeader() });
        expect(withCookie.status()).toBe(401);
        expect(await withCookie.text()).toContain('agent_credentials_required');
      });

      await test.step('no route issues a personal or non-expiring token', async () => {
        const metadata = await required(
          'read the metadata',
          await agentContext.get(`${API_URL}/.well-known/oauth-authorization-server`),
        );
        const grantTypes: unknown = metadata !== null && typeof metadata === 'object' ? Reflect.get(metadata, 'grant_types_supported') : [];
        expect(grantTypes).toEqual(['authorization_code', 'refresh_token']);
        for (const grantType of ['client_credentials', 'password']) {
          const answer = await tokenRequest(agentContext, { grant_type: grantType, client_id: clientId, username: 'admin@example.com', password: 'x' });
          expect(answer.status).toBe(400);
          expect(JSON.stringify(answer.body)).toContain('unsupported_grant_type');
        }
        for (const path of PERSONAL_TOKEN_PATHS) {
          const answer = await page.request.post(`${API_URL}${path}`, { data: { name: 'personal' } });
          expect(answer.status(), path).toBe(404);
        }
      });

      await test.step('revoking on the account page takes effect on the next request', async () => {
        await page.goto('/dashboard/account?section=agents');
        const card = page.getByRole('listitem', { name: clientName });
        await card.getByRole('button', { name: 'Revoke' }).click();
        await page.getByRole('dialog').getByRole('button', { name: 'Revoke' }).click();
        await expect(card.getByText('Revoked')).toBeVisible();
        const after = await agentRequest(agentContext, 'GET', '/agent/v1/projects', { accessToken });
        expect(after.status).toBe(401);
        const exchangedAgain = await exchangeMcpToken(agentContext, mcpToken);
        expect(exchangedAgain.status).toBe(401);
      });
    } finally {
      await removeClient(page, clientName);
      for (const projectId of projectIds) await cleanupProject(page, projectId);
    }
  });
});

test('a renewed token goes on in the same session, and a spent refresh token shown again disconnects the assistant', async ({ page }) => {
  test.setTimeout(120_000);
  await withAgentsOn(page, async ({ agentContext, stamp }) => {
    const clientName = `E2E renewing agent ${stamp}`;
    const bookName = `Renewing Book ${stamp}`;
    const bookId = await createAgentProject(page, bookName);
    let client: Client | undefined;
    try {
      const issuer = await publicAddress(agentContext);
      const clientId = await addClient(page, clientName);
      const first = await signIn(page, agentContext, { id: clientId, name: clientName }, bookName, 'projects:read files:read');
      let token = first.mcpToken;
      const transport = new StreamableHTTPClientTransport(new URL(`${issuer}/mcp`), { fetch: edgeFetch(issuer, () => token) });
      client = new Client({ name: clientName, version: '1.0.0' });
      await client.connect(transport);
      const sessionId = transport.sessionId;
      expect(sessionId).toBeDefined();
      expect(await callTool(client, 'list_projects', {})).toMatchObject({ items: [{ id: bookId }] });

      const renew = () => tokenRequest(agentContext, { grant_type: 'refresh_token', refresh_token: first.refreshToken, client_id: clientId, resource: `${issuer}/mcp` });
      const renewed = await renew();
      expect(renewed.status, renewed.text).toBe(200);
      token = stringAt(renewed.body, 'access_token');
      expect(token).not.toBe(first.mcpToken);
      expect(stringAt(renewed.body, 'refresh_token')).not.toBe(first.refreshToken);
      expect(await callTool(client, 'list_projects', {})).toMatchObject({ items: [{ id: bookId }] });
      expect(transport.sessionId).toBe(sessionId);

      const replayed = await renew();
      expect(replayed.status).toBe(400);
      expect(JSON.stringify(replayed.body)).toContain('invalid_grant');
      const exchanged = await exchangeMcpToken(agentContext, token);
      expect(exchanged.status).toBe(401);
      const newest = await tokenRequest(agentContext, {
        grant_type: 'refresh_token',
        refresh_token: stringAt(renewed.body, 'refresh_token'),
        client_id: clientId,
        resource: `${issuer}/mcp`,
      });
      expect(newest.status).toBe(400);
      await page.goto('/dashboard/account?section=agents');
      await expect(page.getByRole('listitem', { name: clientName }).getByText('Revoked')).toBeVisible();
    } finally {
      await client?.close();
      await removeClient(page, clientName);
      await cleanupProject(page, bookId);
    }
  });
});

/** Every program the server ships approved, by client id. */
const PRECONFIGURED = [
  'https://claude.ai/oauth/claude-code-client-metadata',
  'https://vscode.dev/oauth/client-metadata.json',
  'https://github.com/copilot/cli/client-metadata.json',
  'https://chatgpt.com/oauth/codex/client.json',
  'https://antigravity.google/oauth/client-metadata.json',
  'https://opencode.ai/oauth/opencode/client.json',
  'asciidocollab-cursor',
  'asciidocollab-gemini-cli',
  'asciidocollab-junie',
  'asciidocollab-copilot-cli',
];

const CONNECT_PAGE = '/dashboard/account/agents/connect';

test('the common programs are there from the start, and one an administrator takes away can no longer be chosen', async ({ page }) => {
  test.setTimeout(90_000);
  await withAgentsOn(page, async ({ stamp }) => {
    const ownName = `E2E listed agent ${stamp}`;
    const programs = page.getByRole('list', { name: 'Programs' });
    const junie = programs.getByRole('button', { name: 'JetBrains Junie' });
    const listed = await listedClients(page);
    const shipped = listed.filter((client) => client.createdVia === 'PRECONFIGURED');
    expect(shipped.map((client) => client.clientId).toSorted()).toEqual(PRECONFIGURED.toSorted());
    expect(shipped.map((client) => client.state)).toEqual(shipped.map(() => 'APPROVED'));
    const junieId = shipped.find((client) => client.clientId === 'asciidocollab-junie')?.id;
    if (junieId === undefined) throw new Error('JetBrains Junie is not listed');

    try {
      await addClient(page, ownName);
      await page.goto('/dashboard/account?section=agents');
      await page.getByRole('link', { name: 'Connect an assistant' }).click();
      await expect(page).toHaveURL(CONNECT_PAGE);
      for (const name of ['Claude Code', 'Visual Studio Code', 'GitHub Copilot CLI', 'Codex', 'Google Antigravity', 'opencode', 'Cursor', 'Gemini CLI', 'JetBrains Junie', ownName]) {
        await expect(programs.getByRole('button', { name })).toBeVisible();
      }

      await removeClient(page, ownName);
      // Removing is final, so the shipped entry is suspended instead, which leaves the list the same way.
      await required('suspend', await page.request.post(`${API_URL}/admin/agents/clients/${junieId}/suspend`));
      await page.reload();
      await expect(programs.getByRole('button', { name: 'Cursor' })).toBeVisible();
      await expect(programs.getByRole('button', { name: ownName })).toHaveCount(0);
      await expect(junie).toHaveCount(0);

      await required('reinstate', await page.request.post(`${API_URL}/admin/agents/clients/${junieId}/reinstate`));
      await page.reload();
      await expect(junie).toBeVisible();
    } finally {
      await removeClient(page, ownName);
      const [current] = await listedClients(page, 'asciidocollab-junie');
      if (current?.state === 'SUSPENDED') await page.request.post(`${API_URL}/admin/agents/clients/${junieId}/reinstate`);
    }
  });
});

test('the page shows the exact settings for Cursor, with this server’s address', async ({ page }) => {
  await withAgentsOn(page, async ({ agentContext }) => {
    const issuer = await publicAddress(agentContext);
    await page.goto(CONNECT_PAGE);
    await page.getByRole('list', { name: 'Programs' }).getByRole('button', { name: 'Cursor' }).click();
    const instructions = page.getByRole('region', { name: 'Instructions' });
    await expect(instructions.getByRole('heading', { name: 'Cursor' })).toBeVisible();
    const [file, settings] = await instructions.locator('pre').allTextContents();
    expect(file).toBe('~/.cursor/mcp.json');
    expect(JSON.parse(settings ?? '')).toEqual({
      mcpServers: { asciidocollab: { url: `${issuer}/mcp`, auth: { CLIENT_ID: 'asciidocollab-cursor' } } },
    });
  });
});

test('a program nobody knows waits for an administrator, and its ID page is not read for the asking', async ({ page }) => {
  await withAgentsOn(page, async ({ stamp }) => {
    const host = `assistant-${stamp}.example.com`;
    const clientId = `https://${host}/oauth/client.json`;
    try {
      const ask = authorizeUrl({ clientId, redirectUri: LOOPBACK_CALLBACK, scope: 'projects:read', challenge: pkcePair().challenge });
      // Asking twice makes one request.
      for (let time = 0; time < 2; time += 1) {
        await page.goto(ask);
        await expect(page.getByRole('heading', { name: 'An administrator must approve this program' })).toBeVisible();
        expect(page.url()).toBe(ask);
      }

      // Everything a read would have filled in is missing, and nothing says that one was tried.
      const requests = await listedClients(page, clientId);
      expect(requests).toMatchObject([
        { clientId, name: host, state: 'PENDING', createdVia: 'METADATA_DOCUMENT', redirectUris: [], reviewedAt: null },
      ]);

      await page.goto('/dashboard/admin/agents');
      const row = page.getByRole('list', { name: 'Waiting for approval' }).getByRole('listitem', { name: host });
      await expect(row).toContainText(`Its ID page on ${host} has not been read yet.`);
      await expect(row).toContainText('Requested by');
      await expect(row.getByRole('button', { name: 'Review' })).toBeEnabled();
      await expect(row.getByRole('button', { name: 'Approve' })).toBeDisabled();

      await page.goto(CONNECT_PAGE);
      await expect(page.getByRole('button', { name: 'Another assistant' })).toBeVisible();
      await expect(page.getByRole('button', { name: host })).toHaveCount(0);
    } finally {
      await removeClient(page, host);
    }
  });
});

/**
 * Opens the consent page as a program would, without deciding anything there.
 *
 * @param page - The signed-in person's browser.
 * @param clientId - The program's client id.
 * @param redirectUri - Where it wants its answer.
 */
async function openConsent(page: Page, clientId: string, redirectUri: string): Promise<void> {
  await page.goto(authorizeUrl({ clientId, redirectUri, scope: 'projects:read files:read', challenge: pkcePair().challenge }));
}

test('consent tells a verified maker from a claimed name, and says where access goes', async ({ page }) => {
  await withAgentsOn(page, async ({ stamp }) => {
    const claimedName = `E2E claiming agent ${stamp}`;
    try {
      const claimedId = await addClient(page, claimedName);
      await openConsent(page, claimedId, 'http://localhost:51234/callback');
      await expect(page.getByText(`A program calling itself ${claimedName} wants to work in your projects`)).toBeVisible();
      await expect(page.getByText(`Name not verified. The program calls itself ${claimedName}`)).toBeVisible();
      await expect(page.getByText('To a program on this computer (localhost:51234). Continue only if you started this connection yourself.')).toBeVisible();

      await openConsent(page, 'https://claude.ai/oauth/claude-code-client-metadata', 'http://localhost:51234/callback');
      await expect(page.getByText('Claude Code wants to work in your projects', { exact: true })).toBeVisible();
      await expect(page.getByText('Verified: this program is published by claude.ai.')).toBeVisible();
      await expect(page.getByText('Name not verified')).toHaveCount(0);

      await openConsent(page, 'https://antigravity.google/oauth/client-metadata.json', 'https://antigravity.google/oauth-callback');
      await expect(page.getByText('Verified: this program is published by antigravity.google.')).toBeVisible();
      await expect(page.getByText('To the website antigravity.google. Continue only if you expect that site.')).toBeVisible();
    } finally {
      await removeClient(page, claimedName);
    }
  });
});
