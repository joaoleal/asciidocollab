import { randomUUID } from 'node:crypto';
import { test, expect, request as playwrightRequest } from '@playwright/test';
import type { Page } from '@playwright/test';
import {
  discoverAuthorizationServerMetadata,
  discoverOAuthProtectedResourceMetadata,
  exchangeAuthorization,
  registerClient,
  startAuthorization,
  UnauthorizedError,
} from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import type { OAuthClientInformationMixed, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import {
  allowOnConsentPage,
  callbackAnswer,
  listenForCallback,
  openChangeAccess,
  publicAddress,
  removeClient,
  revokeAgent,
  revokeTokens,
  required,
  stringAt,
} from './helpers/agent';
import type { CallbackListener } from './helpers/agent';
import { createAdocFile, editorContent, openFile, openProject, waitCollabSynced } from './helpers/editor';
import { initializeViaUi, requireEmptyRemote } from './helpers/git';
import { callTool, edgeAddress, edgeFetch } from './helpers/mcp';
import { cleanupProject, createProject } from './helpers/test-project';
import { ensureTestUser, loginAdminViaApi, TEST_USER } from './helpers/test-user';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

const SCOPE = 'projects:read files:read files:write';
const COMMAND = 'Use the old command to install it.';
const NEW_COMMAND = 'Use the new command to install it.';
const INSTALL = `= Installing\n\n${COMMAND}\n\nThe server needs a lot of memory.\n`;

test.describe.configure({ mode: 'serial' });

/** What a test of the browser sign-in works with. */
interface Assistant {
  /** The public base URL it knows the server by. */
  readonly issuer: string;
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
    await body({ issuer: await publicAddress(agentContext), name, callback });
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
 * @param issuer - The public base URL the assistant was given an address under.
 * @returns The MCP server's address and the authorization server's metadata.
 */
async function discover(issuer: string) {
  const mcpUrl = `${issuer}/mcp`;
  const refused = await fetch(edgeAddress(issuer, mcpUrl), { method: 'POST' });
  expect(refused.status).toBe(401);
  const challenge = refused.headers.get('www-authenticate') ?? '';
  expect(challenge).toMatch(/^Bearer /);
  const resourceMetadataUrl = /resource_metadata="([^"]+)"/.exec(challenge)?.[1];
  expect(resourceMetadataUrl).toBe(`${issuer}/.well-known/oauth-protected-resource/mcp`);

  const resource = await discoverOAuthProtectedResourceMetadata(mcpUrl, { resourceMetadataUrl }, edgeFetch(issuer));
  expect(resource).toMatchObject({ resource: mcpUrl, authorization_servers: [issuer], bearer_methods_supported: ['header'] });

  const metadata = await discoverAuthorizationServerMetadata(issuer, { fetchFn: edgeFetch(issuer) });
  if (metadata === undefined) throw new Error('the authorization server has no metadata');
  expect(metadata.issuer).toBe(issuer);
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
  const { issuer, name, callback } = assistant;
  const registered = await registerClient(issuer, {
    metadata,
    clientMetadata: {
      client_name: name,
      redirect_uris: [callback.redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_method: 'none',
    },
    fetchFn: edgeFetch(issuer),
  });
  expect(registered.redirect_uris).toEqual([callback.redirectUri]);

  await page.goto('/dashboard/admin/agents');
  await page.getByLabel('Search programs').fill(name);
  const row = page.getByRole('listitem', { name });
  await expect(row).toContainText('Waiting for approval');
  await row.getByRole('button', { name: 'Approve' }).click();
  await expect(row.getByText('Approved', { exact: true })).toBeVisible();
  return registered;
}

test('an assistant given only the MCP address signs in through the browser, edits a file a person has open, and is refused once revoked', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const stamp = Date.now();
  const bookName = `Assistant Book ${stamp}`;
  const secondName = `Second Book ${stamp}`;

  await withAssistant(page, `E2E assistant ${stamp}`, async (assistant) => {
    const { issuer, name, callback } = assistant;
    const bookId = await createProject(page, bookName);
    const secondId = await createProject(page, secondName);
    let client: Client | undefined;
    try {
      const installId = await createAdocFile(page, bookId, 'install.adoc', INSTALL);
      // Direct edits need a repository: it is how a change applied without review is undone.
      await initializeViaUi(page, bookId, requireEmptyRemote('e2e-agent-mcp'), `e2e-agent-mcp-${stamp}`);
      await required(
        'allow direct edits',
        await page.request.put(`${API_URL}/projects/${bookId}/agent-policy`, { data: { mode: 'ALLOWED', allowDirectEdits: true } }),
      );

      await required(
        'allow suggestions in the second project',
        await page.request.put(`${API_URL}/projects/${secondId}/agent-policy`, { data: { mode: 'SUGGEST_ONLY' } }),
      );

      const { mcpUrl, metadata } = await test.step('the MCP address alone leads to the authorization server', () => discover(issuer));
      const clientInformation = await test.step('it registers itself, and an administrator approves it', () =>
        registerAndApprove(page, assistant, metadata));

      const accessToken = await test.step('a person allows it into one project, and the code buys a Bearer token', async () => {
        const state = randomUUID();
        const { authorizationUrl, codeVerifier } = await startAuthorization(issuer, {
          metadata,
          clientInformation,
          redirectUrl: callback.redirectUri,
          scope: SCOPE,
          state,
          resource: mcpUrl,
        });
        await page.goto(edgeAddress(issuer, authorizationUrl));
        await allowOnConsentPage(page, name, bookName, { alsoAllow: ['Edit files directly'] });
        const answer = await callbackAnswer(page, callback);
        expect(answer.get('error')).toBeNull();
        expect(answer.get('state')).toBe(state);
        expect(answer.get('iss')).toBe(issuer);

        const exchange = (verifier: string) =>
          exchangeAuthorization(issuer, {
            metadata,
            clientInformation,
            authorizationCode: answer.get('code') ?? '',
            codeVerifier: verifier,
            redirectUri: callback.redirectUri,
            resource: mcpUrl,
            fetchFn: edgeFetch(issuer),
          });
        // Whoever saw the code go by has no verifier, and does not spend it for the assistant either.
        await expect(exchange(`${codeVerifier.slice(1)}x`)).rejects.toMatchObject({ errorCode: 'invalid_grant' });
        const tokens = await exchange(codeVerifier);
        expect(tokens.token_type).toBe('Bearer');
        return tokens.access_token;
      });

      const connect = async () => {
        const connected = new Client({ name, version: '1.0.0' });
        await connected.connect(new StreamableHTTPClientTransport(new URL(mcpUrl), { fetch: edgeFetch(issuer, () => accessToken) }));
        return connected;
      };

      await test.step('the token is read from its header only, never from the address', async () => {
        const inAddress = await fetch(edgeAddress(issuer, `${mcpUrl}?access_token=${encodeURIComponent(accessToken)}`), { method: 'POST' });
        expect(inAddress.status).toBe(401);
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

      /** The words before the answer of the assistant's next call. */
      const noticeOfNextCall = async (): Promise<unknown> => {
        const result = await session.callTool({ name: 'list_projects', arguments: {} });
        const blocks: unknown[] = Array.isArray(result.content) ? result.content : [];
        return blocks[0];
      };

      await test.step('given another project, with the password, it is told and works there without signing in again', async () => {
        const dialog = await openChangeAccess(page, name);
        await dialog.getByRole('checkbox', { name: secondName }).check();
        await expect(dialog.getByRole('region', { name: 'What you are adding' })).toContainText(`Project ${secondName}`);
        await dialog.getByRole('button', { name: 'Change access' }).click();
        const password = page.getByRole('dialog', { name: 'Enter your password again' });
        await password.getByLabel('Password').fill(TEST_USER.password);
        await password.getByRole('button', { name: 'Confirm password' }).click();
        await expect(page.getByRole('dialog')).toHaveCount(0);

        expect(await noticeOfNextCall()).toMatchObject({
          text: expect.stringContaining(`Your access changed. You now also work in "${secondName}" (${secondId}).`),
        });
        const projects = await callTool(session, 'list_projects', {});
        expect(projects).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ id: secondId })]) });
      });

      await test.step('losing direct edits needs no password; it is told, and its next edit is refused', async () => {
        const dialog = await openChangeAccess(page, name);
        await dialog.getByRole('checkbox', { name: 'Edit files directly' }).uncheck();
        await dialog.getByRole('button', { name: 'Change access' }).click();
        await expect(page.getByRole('dialog')).toHaveCount(0);

        expect(await noticeOfNextCall()).toMatchObject({ text: expect.stringContaining('You may no longer edit files directly (files:write).') });
        const file = await callTool(session, 'read_file', { projectId: bookId, fileId: installId });
        const refused = await session.callTool({
          name: 'edit_file',
          arguments: {
            projectId: bookId,
            fileId: installId,
            baseVersion: Number(stringAt(file, 'version').replaceAll('"', '')),
            edits: [{ anchor: { occurrence: { text: NEW_COMMAND, n: 1 } }, expected: NEW_COMMAND, replacement: COMMAND }],
          },
        });
        expect(refused.isError).toBe(true);
      });

      await test.step('once the person revokes it, its session and its token are refused', async () => {
        await page.goto('/dashboard/account?section=agents');
        await revokeAgent(page, name);

        // The call that finds the access gone answers with an error and ends the session.
        const refused = await session.callTool({ name: 'read_file', arguments: { projectId: bookId, fileId: installId } });
        expect(refused.isError).toBe(true);
        expect(JSON.stringify(refused.content)).not.toContain(NEW_COMMAND);
        await expect(session.listTools()).rejects.toMatchObject({ code: 401 });
        await expect(connect()).rejects.toMatchObject({ code: 401 });
      });
    } finally {
      await client?.close();
      await cleanupProject(page, bookId);
      await cleanupProject(page, secondId);
    }
  });
});

test('an assistant a person denies is told so and gets no access', async ({ page }) => {
  test.setTimeout(90_000);
  await withAssistant(page, `E2E denied assistant ${Date.now()}`, async (assistant) => {
    const { issuer, name, callback } = assistant;
    const { mcpUrl, metadata } = await discover(issuer);
    const clientInformation = await registerAndApprove(page, assistant, metadata);
    const state = randomUUID();
    const { authorizationUrl } = await startAuthorization(issuer, {
      metadata,
      clientInformation,
      redirectUrl: callback.redirectUri,
      scope: SCOPE,
      state,
      resource: mcpUrl,
    });

    await page.goto(edgeAddress(issuer, authorizationUrl));
    await expect(page.getByText(`${name} wants to work in your projects`)).toBeVisible({ timeout: 15_000 });
    await page.getByRole('button', { name: 'Deny' }).click();

    const answer = await callbackAnswer(page, callback);
    expect(answer.get('error')).toBe('access_denied');
    expect(answer.get('state')).toBe(state);
    expect(answer.get('iss')).toBe(issuer);
    expect(answer.get('code')).toBeNull();

    await page.goto('/dashboard/account?section=agents');
    await page.getByLabel('Search agents').fill(name);
    await expect(page.getByText('No agent matches.')).toBeVisible();
  });
});

/** The address Claude Code publishes about itself; the server ships it approved. */
const CLAUDE_CODE_ID = 'https://claude.ai/oauth/claude-code-client-metadata';

/** What the MCP SDK asks of a program that signs in: this one keeps everything in memory and opens the test's browser. */
class PublishedProgram implements OAuthClientProvider {
  /** The program's client id, sent instead of registering. */
  readonly clientMetadataUrl = CLAUDE_CODE_ID;
  /** Where the SDK wants the browser to go, once it asked. */
  authorizationUrl: URL | undefined;
  private information: OAuthClientInformationMixed | undefined;
  private held: OAuthTokens | undefined;
  private verifier = '';

  /**
   * @param redirectUrl - Where the program listens.
   */
  constructor(readonly redirectUrl: string) {}

  /** What a registration would send; it is never sent. */
  get clientMetadata() {
    return { client_name: 'Claude Code', redirect_uris: [this.redirectUrl] };
  }

  /** The client id once the SDK settled on it. */
  clientInformation() {
    return this.information;
  }

  /** Keeps the client id the SDK settled on. */
  saveClientInformation(information: OAuthClientInformationMixed) {
    this.information = information;
  }

  /** The tokens held. */
  tokens() {
    return this.held;
  }

  /** Keeps the tokens the code bought. */
  saveTokens(tokens: OAuthTokens) {
    this.held = tokens;
  }

  /** Notes the page to open. */
  redirectToAuthorization(url: URL) {
    this.authorizationUrl = url;
  }

  /** Keeps the PKCE verifier. */
  saveCodeVerifier(verifier: string) {
    this.verifier = verifier;
  }

  /** The PKCE verifier. */
  codeVerifier() {
    return this.verifier;
  }
}

test('Claude Code connects with the MCP address alone: no registration, and no administrator', async ({ page, request }) => {
  test.setTimeout(90_000);
  const stamp = Date.now();
  // The instance allows self-registration here, so this also shows that the program does not use it.
  await withAssistant(page, `E2E unused ${stamp}`, async ({ issuer, callback }) => {
    const bookName = `Claude Code Book ${stamp}`;
    const bookId = await createProject(page, bookName);
    const program = new PublishedProgram(callback.redirectUri);
    let client: Client | undefined;
    try {
      await required('allow suggestions', await page.request.put(`${API_URL}/projects/${bookId}/agent-policy`, { data: { mode: 'SUGGEST_ONLY' } }));
      const transport = () => new StreamableHTTPClientTransport(new URL(`${issuer}/mcp`), { authProvider: program, fetch: edgeFetch(issuer) });

      const first = transport();
      await expect(new Client({ name: 'claude-code', version: '1.0.0' }).connect(first)).rejects.toBeInstanceOf(UnauthorizedError);
      const { authorizationUrl } = program;
      if (authorizationUrl === undefined) throw new Error('the SDK opened no sign-in page');
      expect(authorizationUrl.searchParams.get('client_id')).toBe(CLAUDE_CODE_ID);

      await page.goto(edgeAddress(issuer, authorizationUrl));
      await allowOnConsentPage(page, 'Claude Code', bookName);
      const answer = await callbackAnswer(page, callback);
      await first.finishAuth(answer.get('code') ?? '');

      client = new Client({ name: 'claude-code', version: '1.0.0' });
      await client.connect(transport());
      expect(await callTool(client, 'list_projects', {})).toMatchObject({ items: [{ id: bookId }] });
    } finally {
      await client?.close();
      await cleanupProject(page, bookId);
      const refreshToken = program.tokens()?.refresh_token;
      if (refreshToken !== undefined) await revokeTokens(request, CLAUDE_CODE_ID, refreshToken);
    }
  });
});
