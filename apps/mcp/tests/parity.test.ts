/**
 * @file The MCP server says what the agent interface says. Each tool, called through the real MCP SDK
 * client, must make exactly the call an agent would make directly for the same grant, and answer with
 * exactly what the agent interface answered: its result, its refusal, and its notice of what others
 * changed.
 */
import { discoverOAuthServerInfo } from '@modelcontextprotocol/sdk/client/auth.js';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { MCP_URL, PUBLIC_URL, startMcpHarness } from './helpers/mcp-harness.js';
import type { McpHarness } from './helpers/mcp-harness.js';
import type { CannedAnswer } from './helpers/fake-agent-api.js';

const GRANT = '550e8400-e29b-41d4-a716-446655440101';
const P = '550e8400-e29b-41d4-a716-446655440201';
const F = '550e8400-e29b-41d4-a716-446655440301';
const ITEM = '550e8400-e29b-41d4-a716-446655440401';
const SUGGESTION = '550e8400-e29b-41d4-a716-446655440501';
const SESSION = '550e8400-e29b-41d4-a716-446655440601';
const ACTION = '550e8400-e29b-41d4-a716-446655440701';
const PNG = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
const ANCHOR = { lines: [2, 2] };

/** One tool and the direct call to the agent interface it stands for. */
interface ToolCase {
  readonly tool: string;
  readonly arguments: Record<string, unknown>;
  readonly method: string;
  /** Path and query under `/agent/v1`, as an agent would send them. */
  readonly url: string;
  /** The JSON body an agent would send. */
  readonly json?: unknown;
  /** The raw body and its type an agent would send. */
  readonly raw?: { readonly bytes: Buffer; readonly contentType: string };
  /** Further headers an agent would send. */
  readonly headers?: Record<string, string>;
}

const CASES: readonly ToolCase[] = [
  { tool: 'list_projects', arguments: { limit: 10 }, method: 'GET', url: '/projects?limit=10' },
  { tool: 'get_project', arguments: { projectId: P }, method: 'GET', url: `/projects/${P}` },
  { tool: 'whoami', arguments: {}, method: 'GET', url: '/me' },
  { tool: 'list_files', arguments: { projectId: P, cursor: 'next-1' }, method: 'GET', url: `/projects/${P}/files?cursor=next-1` },
  { tool: 'read_file', arguments: { projectId: P, fileId: F, lines: '1-2' }, method: 'GET', url: `/projects/${P}/files/${F}?lines=1-2` },
  { tool: 'file_outline', arguments: { projectId: P, fileId: F }, method: 'GET', url: `/projects/${P}/files/${F}/outline` },
  {
    tool: 'search',
    arguments: { projectId: P, q: 'a b', mode: 'regex', caseSensitive: true, wholeWord: false },
    method: 'GET',
    url: `/projects/${P}/search?q=a+b&mode=regex&caseSensitive=true&wholeWord=false`,
  },
  { tool: 'changes_since', arguments: { projectId: P, fileId: F, since: 3 }, method: 'GET', url: `/projects/${P}/files/${F}/changes?since=3` },
  { tool: 'who_is_here', arguments: { projectId: P, fileId: F }, method: 'GET', url: `/projects/${P}/files/${F}/presence` },
  {
    tool: 'list_review_items',
    arguments: { projectId: P, file: F, kind: 'comment', state: 'open', limit: 5 },
    method: 'GET',
    url: `/projects/${P}/review-items?file=${F}&kind=comment&state=open&limit=5`,
  },
  { tool: 'suggestion_decisions', arguments: { projectId: P, limit: 5 }, method: 'GET', url: `/projects/${P}/suggestion-decisions?limit=5` },
  {
    tool: 'reply',
    arguments: { projectId: P, itemId: ITEM, body: 'Done.', mentions: [{ displayName: 'Ana', kind: 'person' }] },
    method: 'POST',
    url: `/projects/${P}/review-items/${ITEM}/replies`,
    json: { body: 'Done.', mentions: [{ displayName: 'Ana', kind: 'person' }] },
  },
  {
    tool: 'propose_changes',
    arguments: {
      projectId: P,
      title: 'Fix typo',
      rationale: 'Spelling',
      suggestions: [{ op: 'REPLACE', fileId: F, anchor: ANCHOR, expected: 'teh', text: 'the' }],
    },
    method: 'POST',
    url: `/projects/${P}/proposals`,
    json: { title: 'Fix typo', rationale: 'Spelling', suggestions: [{ op: 'REPLACE', fileId: F, anchor: ANCHOR, expected: 'teh', text: 'the' }] },
  },
  {
    tool: 'withdraw_suggestions',
    arguments: { projectId: P, ids: [SUGGESTION] },
    method: 'POST',
    url: `/projects/${P}/suggestions/withdraw`,
    json: { ids: [SUGGESTION] },
  },
  {
    tool: 'replace_suggestion',
    arguments: { projectId: P, suggestionId: SUGGESTION, fileId: F, anchor: ANCHOR, expected: 'teh', op: 'REPLACE', text: 'the' },
    method: 'POST',
    url: `/projects/${P}/suggestions/${SUGGESTION}/replace`,
    json: { fileId: F, anchor: ANCHOR, expected: 'teh', op: 'REPLACE', text: 'the' },
  },
  {
    tool: 'stage_asset',
    arguments: { projectId: P, mimeType: 'image/png', base64: PNG.toString('base64') },
    method: 'POST',
    url: `/projects/${P}/staged-assets`,
    raw: { bytes: PNG, contentType: 'image/png' },
  },
  {
    tool: 'edit_file',
    arguments: { projectId: P, fileId: F, baseVersion: 3, mode: 'atomic', edits: [{ anchor: ANCHOR, expected: 'teh', replacement: 'the' }] },
    method: 'POST',
    url: `/projects/${P}/files/${F}/edits`,
    json: { baseVersion: 3, mode: 'atomic', edits: [{ anchor: ANCHOR, expected: 'teh', replacement: 'the' }] },
  },
  {
    tool: 'create_file',
    arguments: { projectId: P, path: 'chapters/new.adoc', content: '= New\n' },
    method: 'POST',
    url: `/projects/${P}/files`,
    json: { path: 'chapters/new.adoc', content: '= New\n' },
  },
  {
    tool: 'upload_file',
    arguments: { projectId: P, path: 'images/logo.png', mimeType: 'image/png', base64: PNG.toString('base64') },
    method: 'POST',
    url: `/projects/${P}/uploads?path=images%2Flogo.png`,
    raw: { bytes: PNG, contentType: 'image/png' },
  },
  {
    tool: 'replace_binary',
    arguments: { projectId: P, fileId: F, mimeType: 'image/png', base64: PNG.toString('base64'), version: 'sha256:abc' },
    method: 'PUT',
    url: `/projects/${P}/files/${F}/content`,
    raw: { bytes: PNG, contentType: 'image/png' },
    headers: { 'if-match': '"sha256:abc"' },
  },
  { tool: 'delete_file', arguments: { projectId: P, fileId: F }, method: 'DELETE', url: `/projects/${P}/files/${F}` },
  {
    tool: 'move_file',
    arguments: { projectId: P, fileId: F, newPath: 'chapters/moved.adoc' },
    method: 'POST',
    url: `/projects/${P}/files/${F}/move`,
    json: { newPath: 'chapters/moved.adoc' },
  },
  {
    tool: 'open_edit_session',
    arguments: { projectId: P, files: [F], regions: [{ fileId: F, lines: [1, 3] }], activity: 'EDITING' },
    method: 'POST',
    url: `/projects/${P}/edit-sessions`,
    json: { files: [F], regions: [{ fileId: F, lines: [1, 3] }], activity: 'EDITING' },
  },
  {
    tool: 'update_edit_session',
    arguments: { projectId: P, sessionId: SESSION, activity: 'READING' },
    method: 'PATCH',
    url: `/projects/${P}/edit-sessions/${SESSION}`,
    json: { activity: 'READING' },
  },
  { tool: 'close_edit_session', arguments: { projectId: P, sessionId: SESSION }, method: 'DELETE', url: `/projects/${P}/edit-sessions/${SESSION}` },
  { tool: 'git_status', arguments: { projectId: P }, method: 'GET', url: `/projects/${P}/git/status` },
  { tool: 'git_log', arguments: { projectId: P, path: 'a.adoc', limit: 5 }, method: 'GET', url: `/projects/${P}/git/log?path=a.adoc&limit=5` },
  { tool: 'git_diff', arguments: { projectId: P, from: 'abc1234', to: 'def5678' }, method: 'GET', url: `/projects/${P}/git/diff?from=abc1234&to=def5678` },
  {
    tool: 'git_commit',
    arguments: { projectId: P, message: 'Fix typo', files: ['a.adoc'] },
    method: 'POST',
    url: `/projects/${P}/git/commits`,
    json: { message: 'Fix typo', files: ['a.adoc'] },
  },
  { tool: 'request_push', arguments: { projectId: P }, method: 'POST', url: `/projects/${P}/git/push-requests` },
  { tool: 'pending_action_status', arguments: { projectId: P, actionId: ACTION }, method: 'GET', url: `/projects/${P}/pending-actions/${ACTION}` },
];

/** Tools that destroy or overwrite what people made, or reach outside the project. */
const DESTRUCTIVE = ['delete_file', 'move_file', 'replace_binary', 'request_push'];

/**
 * The route pattern of a call's path: ids become wildcards.
 *
 * @param url - Path and query.
 * @returns The pattern the stand-in matches.
 */
function patternOf(url: string): string {
  return (url.split('?', 1)[0] ?? url).replaceAll(/[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}/g, '{id}');
}

/**
 * The text blocks of a tool result.
 *
 * @param result - The result.
 * @returns Each block's text, or its type when it has none.
 */
function texts(result: Awaited<ReturnType<Client['callTool']>>): string[] {
  const content: unknown = result.content;
  if (!Array.isArray(content)) return [];
  return content.map((block: unknown) => {
    const text: unknown = block !== null && typeof block === 'object' ? Reflect.get(block, 'text') : undefined;
    return typeof text === 'string' ? text : 'not text';
  });
}

describe('the MCP server and the agent interface, for the same grant', () => {
  let h: McpHarness;
  let client: Client;
  beforeEach(async () => {
    h = await startMcpHarness();
    h.api.route('GET', '/me', (call) => ({
      status: 200,
      headers: { 'agent-limits': 'read=1048576; batch=100,262144; upload=1048576' },
      json: { grant: { id: call.grantId, projects: [P] } },
    }));
    ({ client } = await h.connect(h.agent(GRANT)));
  });
  afterEach(async () => {
    await h.stop();
  });

  it('is found from its address alone: the challenge names its metadata, which names the authorization server', async () => {
    const challenge = await fetch(h.localUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    const toStandIn = async (url: string | URL, init?: RequestInit): Promise<Response> =>
      fetch(String(url).replace(PUBLIC_URL, h.api.apiUrl), init);

    const info = await discoverOAuthServerInfo(MCP_URL, { fetchFn: toStandIn });

    expect(challenge.status).toBe(401);
    expect(challenge.headers.get('www-authenticate')).toContain(`resource_metadata="${PUBLIC_URL}/.well-known/oauth-protected-resource/mcp"`);
    expect(info.resourceMetadata?.resource).toBe(MCP_URL);
    expect(info.authorizationServerUrl).toBe(PUBLIC_URL);
    expect(info.authorizationServerMetadata?.token_endpoint).toBe(`${PUBLIC_URL}/oauth/token`);
  });

  it('offers one tool for every agent route, and no other', async () => {
    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name).toSorted()).toEqual(CASES.map((entry) => entry.tool).toSorted());
  });

  it('marks the tools that destroy or overwrite as destructive, and the reads as read-only', async () => {
    const { tools } = await client.listTools();
    const reads = CASES.filter((entry) => entry.method === 'GET').map((entry) => entry.tool);

    expect(tools.filter((tool) => tool.annotations?.destructiveHint === true).map((tool) => tool.name).toSorted()).toEqual(DESTRUCTIVE.toSorted());
    expect(tools.filter((tool) => tool.annotations?.readOnlyHint === true).map((tool) => tool.name).toSorted()).toEqual(reads.toSorted());
  });

  it('gives every list a tool takes a greatest length, so a long one is refused at once', async () => {
    const { tools } = await client.listTools();
    const endless: string[] = [];
    let lists = 0;
    const look = (value: unknown, path: string): void => {
      if (value === null || typeof value !== 'object') return;
      if (Reflect.get(value, 'type') === 'array') {
        lists += 1;
        if (typeof Reflect.get(value, 'maxItems') !== 'number') endless.push(path);
      }
      for (const [name, inner] of Object.entries(value)) look(inner, `${path}.${name}`);
    };
    for (const tool of tools) look(tool.inputSchema, tool.name);

    expect(endless).toEqual([]);
    expect(lists).toBeGreaterThan(5);
  });

  it.each(CASES)('makes the direct call of `$tool` and answers what it answered', async (entry) => {
    const answer = { tool: entry.tool, items: [{ id: F }] };
    h.api.route(entry.method, patternOf(entry.url), () => ({ status: 200, json: answer }));

    const result = await client.callTool({ name: entry.tool, arguments: entry.arguments });

    const call = h.api.calls.at(-1);
    expect(call?.method).toBe(entry.method);
    expect(call?.url).toBe(`/agent/v1${entry.url}`);
    if (entry.json === undefined && entry.raw === undefined) expect(call?.body.length).toBe(0);
    if (entry.json !== undefined) expect(JSON.parse(call?.body.toString('utf8') ?? 'null')).toEqual(entry.json);
    if (entry.raw !== undefined) {
      expect(call?.body.equals(entry.raw.bytes)).toBe(true);
      expect(call?.headers['content-type']).toBe(entry.raw.contentType);
    }
    for (const [name, value] of Object.entries(entry.headers ?? {})) expect(call?.headers[name]).toBe(value);
    expect(result.isError).toBeUndefined();
    expect(texts(result)).toEqual([JSON.stringify(answer)]);
  });

  it.each(CASES)('gives the refusal of `$tool` as the agent interface worded it', async (entry) => {
    const problem = {
      type: 'https://asciidocollab.dev/problems/forbidden',
      title: 'Forbidden',
      status: 403,
      detail: 'The project keeps this away from agents.',
      refusal: { reason: 'project_switch' },
    };
    h.api.route(entry.method, patternOf(entry.url), () => ({ status: 403, json: problem }));

    const result = await client.callTool({ name: entry.tool, arguments: entry.arguments });

    expect(result.isError).toBe(true);
    expect(texts(result)).toEqual([JSON.stringify(problem)]);
  });

  it('starts a result with the notice of what others changed, from the JSON answer', async () => {
    const changes = [{ fileId: F, path: 'a.adoc', from: 3, to: 5, inClaimedRegion: true }];
    h.api.route('GET', '/projects/{id}/files/{id}/outline', () => ({ status: 200, json: { sections: [], changes } }));

    const result = await client.callTool({ name: 'file_outline', arguments: { projectId: P, fileId: F } });

    expect(texts(result)[0]).toContain(JSON.stringify(changes));
    expect(texts(result)[1]).toBe(JSON.stringify({ sections: [], changes }));
  });

  it('starts a result with the notice of what others changed, from the header of an answer without JSON', async () => {
    h.api.route('GET', '/projects/{id}/files/{id}', () => ({
      status: 200,
      headers: { 'content-type': 'text/plain; charset=utf-8', etag: '"5"', 'agent-lines': '1-1/1', 'agent-changes': 'files=2; overlapping=1' },
      bytes: Buffer.from('= Title\n'),
    }));

    const result = await client.callTool({ name: 'read_file', arguments: { projectId: P, fileId: F } });

    expect(texts(result)[0]).toContain('Others changed 2 files');
    expect(JSON.parse(texts(result)[1] ?? 'null')).toEqual({ untrusted: true, text: '= Title\n', version: '"5"', lines: '1-1/1' });
  });

  it('reads a binary file as an embedded resource with its stored type', async () => {
    h.api.route('GET', '/projects/{id}/files/{id}', (): CannedAnswer => ({
      status: 200,
      headers: { 'content-type': 'image/png', etag: '"sha256:abc"' },
      bytes: PNG,
    }));

    const result = await client.callTool({ name: 'read_file', arguments: { projectId: P, fileId: F } });

    expect(result.content).toEqual([
      { type: 'resource', resource: { uri: `asciidocollab://projects/${P}/files/${F}`, mimeType: 'image/png', blob: PNG.toString('base64') } },
    ]);
  });

  it('refuses arguments the agent interface could not take, without calling it', async () => {
    const before = h.api.calls.length;

    const result = await client.callTool({ name: 'get_project', arguments: { projectId: 'not-an-id' } });

    expect(result.isError).toBe(true);
    expect(h.api.calls).toHaveLength(before);
  });

  it('says so when the agent interface cannot be reached', async () => {
    await h.api.stop();

    const result = await client.callTool({ name: 'get_project', arguments: { projectId: P } });

    expect(result.isError).toBe(true);
    expect(texts(result)[0]).toContain('could not be reached');
  });
});
