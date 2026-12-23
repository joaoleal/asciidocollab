import { randomUUID } from 'node:crypto';
import { test, expect, request as playwrightRequest } from '@playwright/test';
import type { Page } from '@playwright/test';
import {
  discoverAuthorizationServerMetadata,
  discoverOAuthProtectedResourceMetadata,
  exchangeAuthorization,
  registerClient,
  startAuthorization,
} from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { allowOnConsentPage, newDemoAgent, removeClient, required, stringAt } from './helpers/agent';
import type { DemoAgent } from './helpers/agent';
import { createAdocFile, editorContent, openFile, openProject, waitCollabSynced } from './helpers/editor';
import { initializeViaUi, requireEmptyRemote } from './helpers/git';
import { agentFetch, callTool, edgeAddress, listenForCallback } from './helpers/mcp';
import type { CallbackListener } from './helpers/mcp';
import { cleanupProject, createProject } from './helpers/test-project';
import { ensureTestUser, loginAdminViaApi } from './helpers/test-user';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

const SCOPE = 'projects:read files:read files:write';
const COMMAND = 'Use the old command to install it.';
const NEW_COMMAND = 'Use the new command to install it.';
const INSTALL = `= Installing\n\n${COMMAND}\n\nThe server needs a lot of memory.\n`;

test.describe.configure({ mode: 'serial' });

/** What a test of the browser sign-in works with. */
interface Assistant {
  /** The assistant's key and the addresses it uses. */
  readonly agent: DemoAgent;
  /** The unique name it registers under. */
  readonly name: string;
  /** Where the browser brings the authorization answer. */
  readonly callback: CallbackListener;
}

/**
 * Runs a test as the signed-in administrator with agents on and open to registering themselves, then puts
 * the instance back as it was.
 *
 * @param page - The browser page; it holds the administrator session.
 * @param name - The assistant's unique name.
 * @param body - The test.
 */
async function withAssistant(page: Page, name: string, body: (assistant: Assistant) => Promise<void>): Promise<void> {
  await ensureTestUser();
  await loginAdminViaApi(page);
  const settings = await required('read agent settings', await page.request.get(`${API_URL}/admin/agents/settings`));
  const previous = {
    mode: stringAt(settings, 'mode'),
    clientSelfRegistration: settings !== null && typeof settings === 'object' && Reflect.get(settings, 'clientSelfRegistration') === true,
  };
  const agentContext = await playwrightRequest.newContext();
  const callback = await listenForCallback();
  try {
    await required(
      'open the instance to agents',
      await page.request.patch(`${API_URL}/admin/agents/settings`, { data: { mode: 'on', clientSelfRegistration: true } }),
    );
    await body({ agent: await newDemoAgent(agentContext, API_URL), name, callback });
  } finally {
    await callback.close();
    await agentContext.dispose();
    await removeClient(page, name);
    await page.request.patch(`${API_URL}/admin/agents/settings`, { data: previous });
  }
}

/**
 * Finds the authorization server from nothing but the MCP server's address, as an assistant does.
 *
 * @param agent - The assistant.
 * @returns The MCP server's address and the authorization server's metadata.
 */
async function discover(agent: DemoAgent) {
  const mcpUrl = `${agent.issuer}/mcp`;
  const refused = await fetch(edgeAddress(agent, mcpUrl), { method: 'POST' });
  expect(refused.status).toBe(401);
  const challenge = refused.headers.get('www-authenticate') ?? '';
  expect(challenge).toMatch(/^DPoP /);
  const resourceMetadataUrl = /resource_metadata="([^"]+)"/.exec(challenge)?.[1];
  expect(resourceMetadataUrl).toBe(`${agent.issuer}/.well-known/oauth-protected-resource/mcp`);

  const resource = await discoverOAuthProtectedResourceMetadata(mcpUrl, { resourceMetadataUrl }, agentFetch(agent));
  expect(resource).toMatchObject({ resource: mcpUrl, authorization_servers: [agent.issuer], dpop_bound_access_tokens_required: true });

  const metadata = await discoverAuthorizationServerMetadata(agent.issuer, { fetchFn: agentFetch(agent) });
  if (metadata === undefined) throw new Error('the authorization server has no metadata');
  expect(metadata.issuer).toBe(agent.issuer);
  return { mcpUrl, metadata };
}

/**
 * Registers the assistant by itself and has the administrator approve it on the administration page.
 *
 * @param page - Holds the administrator session.
 * @param assistant - The assistant.
 * @param metadata - The authorization server's metadata.
 * @returns What the server registered.
 */
async function registerAndApprove(page: Page, assistant: Assistant, metadata: Awaited<ReturnType<typeof discover>>['metadata']) {
  const { agent, name, callback } = assistant;
  const registered = await registerClient(agent.issuer, {
    metadata,
    clientMetadata: {
      client_name: name,
      redirect_uris: [callback.redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_method: 'none',
    },
    fetchFn: agentFetch(agent),
  });
  expect(registered.redirect_uris).toEqual([callback.redirectUri]);

  await page.goto('/dashboard/admin/agents');
  await page.getByLabel('Search agents').fill(name);
  const row = page.getByRole('listitem', { name });
  await expect(row).toContainText('Waiting for approval');
  await row.getByRole('button', { name: 'Approve' }).click();
  await expect(row.getByText('Approved', { exact: true })).toBeVisible();
  return registered;
}

/**
 * Waits until the browser has brought the authorization answer to the assistant and shows its page, so a
 * later navigation does not interrupt it.
 *
 * @param page - The page the person decided on.
 * @param callback - Where the assistant listens.
 * @returns The answer's parameters.
 */
async function callbackAnswer(page: Page, callback: CallbackListener): Promise<URLSearchParams> {
  await expect(page.getByText('You can close this page.')).toBeVisible();
  return callback.received;
}

test('an assistant given only the MCP address signs in through the browser, edits a file a person has open, and is refused once revoked', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const stamp = Date.now();
  const bookName = `Assistant Book ${stamp}`;

  await withAssistant(page, `E2E assistant ${stamp}`, async (assistant) => {
    const { agent, name, callback } = assistant;
    const bookId = await createProject(page, bookName);
    let client: Client | undefined;
    try {
      const installId = await createAdocFile(page, bookId, 'install.adoc', INSTALL);
      // Direct edits need a repository: it is how a change applied without review is undone.
      await initializeViaUi(page, bookId, requireEmptyRemote('e2e-agent-mcp'), `e2e-agent-mcp-${stamp}`);
      await required(
        'allow direct edits',
        await page.request.put(`${API_URL}/projects/${bookId}/agent-policy`, { data: { mode: 'ALLOWED', allowDirectEdits: true } }),
      );

      const { mcpUrl, metadata } = await test.step('the MCP address alone leads to the authorization server', () => discover(agent));
      const clientInformation = await test.step('it registers itself, and an administrator approves it', () =>
        registerAndApprove(page, assistant, metadata));

      const accessToken = await test.step('a person allows it into one project, and the code buys a token bound to its key', async () => {
        const state = randomUUID();
        const { authorizationUrl, codeVerifier } = await startAuthorization(agent.issuer, {
          metadata,
          clientInformation,
          redirectUrl: callback.redirectUri,
          scope: SCOPE,
          state,
          resource: mcpUrl,
        });
        await page.goto(edgeAddress(agent, authorizationUrl));
        await allowOnConsentPage(page, name, bookName, { alsoAllow: ['Edit files directly'] });
        const answer = await callbackAnswer(page, callback);
        expect(answer.get('error')).toBeNull();
        expect(answer.get('state')).toBe(state);
        expect(answer.get('iss')).toBe(agent.issuer);

        const exchange = (verifier: string) =>
          exchangeAuthorization(agent.issuer, {
            metadata,
            clientInformation,
            authorizationCode: answer.get('code') ?? '',
            codeVerifier: verifier,
            redirectUri: callback.redirectUri,
            resource: mcpUrl,
            fetchFn: agentFetch(agent),
          });
        // Whoever saw the code go by has no verifier, and does not spend it for the assistant either.
        await expect(exchange(`${codeVerifier.slice(1)}x`)).rejects.toMatchObject({ errorCode: 'invalid_grant' });
        const tokens = await exchange(codeVerifier);
        expect(tokens.token_type).toBe('DPoP');
        return tokens.access_token;
      });

      const connect = async () => {
        const connected = new Client({ name, version: '1.0.0' });
        await connected.connect(new StreamableHTTPClientTransport(new URL(mcpUrl), { fetch: agentFetch(agent, accessToken) }));
        return connected;
      };

      await test.step('the token is refused without a proof', async () => {
        const copied = await fetch(edgeAddress(agent, mcpUrl), { method: 'POST', headers: { authorization: `DPoP ${accessToken}` } });
        expect(copied.status).toBe(401);
      });

      const session = await test.step('it opens a session and reads the project it was given', async () => {
        client = await connect();
        const { tools } = await client.listTools();
        expect(tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(['list_projects', 'read_file', 'edit_file']));
        const projects = await callTool(client, 'list_projects', {});
        expect(projects).toMatchObject({ items: [{ id: bookId }] });
        const file = await callTool(client, 'read_file', { projectId: bookId, fileId: installId });
        expect(file).toMatchObject({ untrusted: true, text: INSTALL });
        return client;
      });

      await test.step('its edit shows in the editor a person has open, under its name', async () => {
        await openProject(page, bookId);
        await openFile(page, 'install.adoc', COMMAND);
        await waitCollabSynced(page);
        const file = await callTool(session, 'read_file', { projectId: bookId, fileId: installId });
        await callTool(session, 'edit_file', {
          projectId: bookId,
          fileId: installId,
          baseVersion: Number(stringAt(file, 'version').replaceAll('"', '')),
          edits: [{ anchor: { occurrence: { text: COMMAND, n: 1 } }, expected: COMMAND, replacement: NEW_COMMAND }],
        });
        await expect(editorContent(page)).toContainText(NEW_COMMAND);
        await expect(editorContent(page)).not.toContainText(COMMAND);
        await expect(editorContent(page).getByRole('img', { name: new RegExp(`^Changed by ${name} for `) })).toHaveCount(1, { timeout: 15_000 });
      });

      await test.step('once the person revokes it, its session and its token are refused', async () => {
        await page.goto('/dashboard/account?section=agents');
        const card = page.getByRole('listitem', { name });
        await card.getByRole('button', { name: 'Revoke' }).click();
        await page.getByRole('dialog').getByRole('button', { name: 'Revoke' }).click();
        await expect(card.getByText('Revoked')).toBeVisible();

        // The call that finds the access gone answers with an error and ends the session.
        const refused = await session.callTool({ name: 'read_file', arguments: { projectId: bookId, fileId: installId } });
        expect(refused.isError).toBe(true);
        expect(JSON.stringify(refused.content)).not.toContain(NEW_COMMAND);
        await expect(session.listTools()).rejects.toMatchObject({ code: 404 });
        await expect(connect()).rejects.toMatchObject({ code: 401 });
      });
    } finally {
      await client?.close();
      await cleanupProject(page, bookId);
    }
  });
});

test('an assistant a person denies is told so and gets no access', async ({ page }) => {
  test.setTimeout(90_000);
  await withAssistant(page, `E2E denied assistant ${Date.now()}`, async (assistant) => {
    const { agent, name, callback } = assistant;
    const { mcpUrl, metadata } = await discover(agent);
    const clientInformation = await registerAndApprove(page, assistant, metadata);
    const state = randomUUID();
    const { authorizationUrl } = await startAuthorization(agent.issuer, {
      metadata,
      clientInformation,
      redirectUrl: callback.redirectUri,
      scope: SCOPE,
      state,
      resource: mcpUrl,
    });

    await page.goto(edgeAddress(agent, authorizationUrl));
    await expect(page.getByText(`${name} wants to work in your projects`)).toBeVisible({ timeout: 15_000 });
    await page.getByRole('button', { name: 'Deny' }).click();

    const answer = await callbackAnswer(page, callback);
    expect(answer.get('error')).toBe('access_denied');
    expect(answer.get('state')).toBe(state);
    expect(answer.get('iss')).toBe(agent.issuer);
    expect(answer.get('code')).toBeNull();

    await page.goto('/dashboard/account?section=agents');
    await page.getByLabel('Search agents').fill(name);
    await expect(page.getByText('No agent matches.')).toBeVisible();
  });
});
