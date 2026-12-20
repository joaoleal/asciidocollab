import { test, expect, request as playwrightRequest, type APIRequestContext, type Page } from '@playwright/test';
import { agentRequest, newDemoAgent, type DemoAgent } from './helpers/agent';
import { ensureTestUser, loginAdminViaApi } from './helpers/test-user';
import { cleanupProject, createProject, createTestFile } from './helpers/test-project';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';

/** Paths a personal or non-expiring token would be issued from, if the API had such a route. */
const PERSONAL_TOKEN_PATHS = ['/auth/me/tokens', '/auth/me/api-tokens', '/auth/me/personal-access-tokens', '/auth/tokens', '/api/tokens'];

test.describe.configure({ mode: 'serial' });

/**
 * Fails with the answer's body when a setup call does not succeed.
 *
 * @param what - What the call was for.
 * @param response - The answer.
 * @param response.ok - Whether it succeeded.
 * @param response.status - Its status.
 * @param response.text - Reads its body.
 * @returns The parsed JSON body.
 */
async function required(
  what: string,
  response: { ok: () => boolean; status: () => number; text: () => Promise<string> },
): Promise<unknown> {
  const text = await response.text();
  if (!response.ok()) throw new Error(`${what} failed: ${response.status()} ${text}`);
  return text === '' ? null : JSON.parse(text);
}

/**
 * Reads a string member of a parsed JSON body.
 *
 * @param body - The parsed body.
 * @param path - Member names, outermost first.
 * @returns The string found.
 */
function stringAt(body: unknown, ...path: string[]): string {
  let current: unknown = body;
  for (const name of path) current = current !== null && typeof current === 'object' ? Reflect.get(current, name) : undefined;
  if (typeof current !== 'string') throw new Error(`expected a string at ${path.join('.')}`);
  return current;
}

/**
 * Polls the token endpoint for the device code until tokens come, at the interval the server asks for.
 *
 * @param agentContext - A request context without cookies.
 * @param agent - The agent polling.
 * @param clientId - Its client id.
 * @param deviceCode - The device code.
 * @returns The token endpoint's successful body.
 */
async function pollForTokens(
  agentContext: APIRequestContext,
  agent: DemoAgent,
  clientId: string,
  deviceCode: string,
): Promise<{ access_token: string; token_type: string; expires_in: number }> {
  let interval = 1;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const answer = await agentRequest(agentContext, agent, 'POST', '/oauth/token', {
      form: { grant_type: DEVICE_GRANT, device_code: deviceCode, client_id: clientId },
    });
    const body = answer.body;
    if (answer.status === 200 && body !== null && typeof body === 'object') {
      return {
        access_token: stringAt(body, 'access_token'),
        token_type: stringAt(body, 'token_type'),
        expires_in: Number(Reflect.get(body, 'expires_in')),
      };
    }
    const error = body !== null && typeof body === 'object' ? Reflect.get(body, 'error') : undefined;
    if (error === 'slow_down') interval += 5;
    else if (error !== 'authorization_pending') throw new Error(`device flow ended: ${answer.status} ${JSON.stringify(body)}`);
    await new Promise((resolve) => setTimeout(resolve, interval * 1000));
  }
  throw new Error('device flow: no tokens after 30 polls');
}

/**
 * The ids of the projects an agent API page lists.
 *
 * @param body - The page's parsed body.
 * @returns Each project's id.
 */
function listedIds(body: unknown): string[] {
  const data: unknown = body !== null && typeof body === 'object' ? Reflect.get(body, 'data') : undefined;
  if (!Array.isArray(data)) throw new Error('expected a data array');
  return data.map((item: unknown) => stringAt(item, 'id'));
}

/**
 * Removes the spec's client, sending the state the administrator would be shown.
 *
 * @param page - Holds the administrator session.
 * @param clientName - The client's unique name.
 */
async function removeClient(page: Page, clientName: string): Promise<void> {
  const listed = await page.request.get(`${API_URL}/admin/agents/clients?q=${encodeURIComponent(clientName)}`);
  if (!listed.ok()) return;
  const { items }: { items: { id: string; name: string; updatedAt: string; grantCount: number }[] } = await listed.json();
  for (const client of items.filter((item) => item.name === clientName)) {
    await page.request.post(`${API_URL}/admin/agents/clients/${client.id}/remove`, {
      data: { updatedAt: client.updatedAt, grantCount: client.grantCount },
    });
  }
}

test('an agent connects by device code for one project, reads only it, and loses access when revoked', async ({ page }) => {
  test.setTimeout(120_000);
  await ensureTestUser();
  await loginAdminViaApi(page);

  const stamp = Date.now();
  const clientName = `E2E agent ${stamp}`;
  const bookName = `Agent Book ${stamp}`;
  const settings = await required('read agent settings', await page.request.get(`${API_URL}/admin/agents/settings`));
  const previousMode = stringAt(settings, 'mode');
  const projectIds: string[] = [];
  const agentContext = await playwrightRequest.newContext();

  try {
    await required('turn agents on', await page.request.patch(`${API_URL}/admin/agents/settings`, { data: { mode: 'on' } }));
    const bookId = await createProject(page, bookName);
    projectIds.push(bookId);
    const secretId = await createProject(page, `Agent Secret ${stamp}`);
    projectIds.push(secretId);
    await createTestFile(page, bookId, null, 'install.adoc');
    for (const projectId of [bookId, secretId]) {
      await required(
        'allow suggestions',
        await page.request.put(`${API_URL}/projects/${projectId}/agent-policy`, { data: { mode: 'SUGGEST_ONLY' } }),
      );
    }
    const registered = await required(
      'register the client',
      await page.request.post(`${API_URL}/admin/agents/clients`, {
        data: { name: clientName, redirectUris: [], grantTypes: [DEVICE_GRANT, 'refresh_token'], confidential: false },
      }),
    );
    const clientId = stringAt(registered, 'client', 'clientId');
    if (stringAt(registered, 'client', 'state') !== 'APPROVED') {
      await required(
        'approve the client',
        await page.request.post(`${API_URL}/admin/agents/clients/${stringAt(registered, 'client', 'id')}/approve`),
      );
    }

    const agent = await newDemoAgent(agentContext, API_URL);
    let accessToken = '';

    await test.step('the user approves the device code for one project', async () => {
      const started = await required(
        'start the device flow',
        await agentContext.post(`${API_URL}/oauth/device_authorization`, {
          form: { client_id: clientId, scope: 'projects:read files:read', resource: `${agent.issuer}/agent/v1` },
        }),
      );
      await page.goto(`/device?user_code=${encodeURIComponent(stringAt(started, 'user_code'))}`);
      await page.getByRole('button', { name: 'Continue' }).click();
      await expect(page.getByText(`${clientName} wants to work in your projects`)).toBeVisible({ timeout: 15_000 });
      await page.getByLabel('Search projects').fill(bookName);
      await page.getByLabel(bookName, { exact: true }).check();
      await page.getByRole('button', { name: 'Allow' }).click();
      await expect(page).toHaveURL(/\/device\?status=approved/);

      const tokens = await pollForTokens(agentContext, agent, clientId, stringAt(started, 'device_code'));
      expect(tokens.token_type).toBe('DPoP');
      expect(tokens.expires_in).toBeGreaterThan(0);
      expect(tokens.expires_in).toBeLessThanOrEqual(600);
      accessToken = tokens.access_token;
    });

    await test.step('the agent reads the granted project and gets 404 for the other', async () => {
      const projects = await agentRequest(agentContext, agent, 'GET', '/agent/v1/projects', { accessToken });
      expect(projects.status).toBe(200);
      expect(listedIds(projects.body)).toEqual([bookId]);
      const files = await agentRequest(agentContext, agent, 'GET', `/agent/v1/projects/${bookId}/files`, { accessToken });
      expect(files.status).toBe(200);
      expect(JSON.stringify(files.body)).toContain('install.adoc');
      const secret = await agentRequest(agentContext, agent, 'GET', `/agent/v1/projects/${secretId}`, { accessToken });
      expect(secret.status).toBe(404);
    });

    await test.step('a copied token without its proof is refused', async () => {
      for (const scheme of ['DPoP', 'Bearer']) {
        const copied = await agentContext.get(`${API_URL}/agent/v1/projects`, {
          headers: { authorization: `${scheme} ${accessToken}` },
        });
        expect(copied.status()).toBe(401);
      }
    });

    await test.step('the browser session is refused on the agent API', async () => {
      const withCookie = await page.request.get(`${API_URL}/agent/v1/projects`);
      expect(withCookie.status()).toBe(401);
      expect(await withCookie.text()).toContain('agent_credentials_required');
    });

    await test.step('no route issues a personal or non-expiring token', async () => {
      const metadata = await required(
        'read the metadata',
        await agentContext.get(`${API_URL}/.well-known/oauth-authorization-server`),
      );
      const grantTypes: unknown = metadata !== null && typeof metadata === 'object' ? Reflect.get(metadata, 'grant_types_supported') : [];
      expect(grantTypes).not.toContain('client_credentials');
      expect(grantTypes).not.toContain('password');
      for (const grantType of ['client_credentials', 'password']) {
        const answer = await agentRequest(agentContext, agent, 'POST', '/oauth/token', {
          form: { grant_type: grantType, client_id: clientId, username: 'admin@example.com', password: 'x' },
        });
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
      const after = await agentRequest(agentContext, agent, 'GET', '/agent/v1/projects', { accessToken });
      expect(after.status).toBe(401);
    });
  } finally {
    await agentContext.dispose();
    await removeClient(page, clientName);
    await page.request.patch(`${API_URL}/admin/agents/settings`, { data: { mode: previousMode } });
    for (const projectId of projectIds) await cleanupProject(page, projectId);
  }
});
