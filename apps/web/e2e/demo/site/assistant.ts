import { randomUUID } from 'node:crypto';
import { request, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { agentRequest, authorizeUrl, callbackAnswer, exchangeMcpToken, listenForCallback, pkcePair, publicAddress, required, stringAt, tokenRequest } from '../../helpers/agent';
import { TEST_USER, ensureTestUser } from '../../helpers/test-user';

/**
 * The AI assistant in the website's clips and screenshots. It signs in and works through the same
 * interface as a real one; what it says is written here, so a recording needs no AI account and comes
 * out the same every time.
 */

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

/** A program every server allows from the start, by the page its maker publishes. */
export const ASSISTANT = { id: 'https://claude.ai/oauth/claude-code-client-metadata', name: 'Claude Code' };

/** What the assistant asks for on the consent page. */
const SCOPE = 'projects:read files:read review:read review:write files:write files:create files:delete git:read git:commit';

/** One text the assistant suggests in place of another. */
export interface Rewording {
  /** The line, counted from 1. */
  readonly line: number;
  /** The text there now. */
  readonly from: string;
  /** What it suggests. */
  readonly to: string;
  /** What the change is about. */
  readonly title: string;
  /** Why, as its card shows it. */
  readonly reason: string;
}

/** What the assistant suggests in the chapter about the first document. */
export const REWORDINGS: readonly Rewording[] = [
  {
    line: 53,
    from: 'Do not skip a level.',
    to: 'Do not skip a level: go from two signs to three, not to four.',
    title: 'Clearer advice on levels',
    reason: 'Says what to do as well as what to avoid.',
  },
  {
    line: 57,
    from: 'You never write it by hand.',
    to: 'It changes by itself when you change a heading.',
    title: 'When the contents change',
    reason: 'Readers may expect to update the table themselves.',
  },
];

/** An assistant that waits for a person to allow it. */
export interface PendingAssistant {
  /** The page it opens in the person's browser. */
  readonly consentUrl: string;
  /**
   * Takes the person's answer from the browser and connects.
   *
   * @param page - The page the person answered on.
   * @returns The connected assistant.
   */
  connect(page: Page): Promise<Assistant>;
  /**
   * Stops waiting.
   *
   * @returns Once its port is free.
   */
  close(): Promise<void>;
}

/** A connected assistant. */
export class Assistant {
  /**
   * @param context - A request context without anyone's cookies.
   * @param accessToken - What its requests carry; it lives five minutes.
   */
  constructor(private readonly context: APIRequestContext, private readonly accessToken: string) {}

  /**
   * Suggests changes to one file, each with its own reason.
   *
   * @param projectId - The project.
   * @param fileId - The file.
   * @param changes - The changes.
   */
  async suggest(projectId: string, fileId: string, changes: readonly Rewording[]): Promise<void> {
    for (const { line, from, to, title, reason } of changes) {
      const answer = await agentRequest(this.context, 'POST', `/agent/v1/projects/${projectId}/proposals`, {
        accessToken: this.accessToken,
        json: { title, rationale: reason, suggestions: [{ fileId, anchor: { lines: [line, line] }, expected: from, op: 'REPLACE', text: to }] },
      });
      if (answer.status !== 201) throw new Error(`The assistant's suggestion was refused: ${answer.status} ${answer.text}`);
    }
  }
}

/**
 * Turns assistants on for the server, as its administrator.
 *
 * @param browser - Browser to sign in with.
 */
export async function allowAssistantsOnServer(browser: Browser): Promise<void> {
  await ensureTestUser();
  const context = await browser.newContext();
  try {
    await required('sign in as the administrator', await context.request.post(`${API_URL}/auth/login`, { data: { email: TEST_USER.email, password: TEST_USER.password } }));
    await required('turn assistants on', await context.request.patch(`${API_URL}/admin/agents/settings`, { data: { mode: 'on' } }));
  } finally {
    await context.close();
  }
}

/**
 * Shows a server's own address on the page that says how to connect, in place of the recording stack's.
 *
 * @param page - The page.
 */
export async function showPublicAddress(page: Page): Promise<void> {
  await page.route('**/auth/me/agents/connect', async (route) => {
    const response = await route.fetch();
    const body: Record<string, unknown> = await response.json();
    await route.fulfill({ response, json: { ...body, serverUrl: 'https://docs.example.com/mcp' } });
  });
}

/**
 * Lets assistants suggest changes in a project, as its owner.
 *
 * @param page - The owner's page.
 * @param projectId - The project.
 */
export async function allowSuggestions(page: Page, projectId: string): Promise<void> {
  await required('allow suggestions', await page.request.put(`${API_URL}/projects/${projectId}/agent-policy`, { data: { mode: 'SUGGEST_ONLY' } }));
}

/**
 * Lets assistants change files themselves in a project, as its owner.
 *
 * @param page - The owner's page.
 * @param projectId - The project.
 */
export async function allowDirectEdits(page: Page, projectId: string): Promise<void> {
  await required('allow direct edits', await page.request.put(`${API_URL}/projects/${projectId}/agent-policy`, { data: { mode: 'ALLOWED', allowDirectEdits: true } }));
}

/**
 * Starts an assistant that wants to connect, as the program does on a person's computer.
 *
 * @returns The assistant, waiting for the person's answer.
 */
export async function assistantAsking(): Promise<PendingAssistant> {
  const callback = await listenForCallback();
  const context = await request.newContext();
  const { verifier, challenge } = pkcePair();
  return {
    consentUrl: authorizeUrl({ clientId: ASSISTANT.id, redirectUri: callback.redirectUri, scope: SCOPE, challenge, state: randomUUID() }),
    close: () => callback.close(),
    connect: async (page) => {
      const answer = await callbackAnswer(page, callback);
      const tokens = await tokenRequest(context, {
        grant_type: 'authorization_code',
        code: answer.get('code') ?? '',
        redirect_uri: callback.redirectUri,
        code_verifier: verifier,
        client_id: ASSISTANT.id,
        resource: `${await publicAddress(context)}/mcp`,
      });
      if (tokens.status !== 200) throw new Error(`The assistant got no token: ${tokens.status} ${tokens.text}`);
      const exchanged = await exchangeMcpToken(context, stringAt(tokens.body, 'access_token'));
      if (exchanged.status !== 200) throw new Error(`The assistant's token was refused: ${exchanged.status} ${exchanged.text}`);
      return new Assistant(context, stringAt(exchanged.body, 'accessToken'));
    },
  };
}
