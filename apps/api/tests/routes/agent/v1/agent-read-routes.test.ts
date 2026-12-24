import {
  AgentRefusal,
  AgentRefusedError,
  CollaborativeDocumentUnavailableError,
  FileNodeId,
  ProjectAgentPolicy,
  ProjectId,
  ValidationError,
} from '@asciidocollab/domain';
import type { AgentInstanceDefaults } from '@asciidocollab/domain';
import type { FastifyInstance } from 'fastify';
import {
  AGENT_HEADERS,
  FILE_ID,
  GRANT_ID,
  INTERNAL_SECRET,
  MCP_SERVER_HEADERS,
  OTHER_PROJECT_ID,
  PAUSED_TOKEN,
  PROJECT_ID,
  buildAgentV1Server,
  notInGrant,
  refusedForRole,
  type AgentV1Server,
} from './agent-v1-server';

const PROJECTS_URL = '/agent/v1/projects';
const PROJECT_URL = `/agent/v1/projects/${PROJECT_ID}`;
const FILES_URL = `${PROJECT_URL}/files`;
const FILE_URL = `${FILES_URL}/${FILE_ID}`;
const OUTLINE_URL = `${FILE_URL}/outline`;
const SEARCH_URL = `${PROJECT_URL}/search?q=needle`;
const SHA = 'a'.repeat(64);

const DEFAULTS: AgentInstanceDefaults = {
  readMaxBytes: 1_048_576,
  batchMaxChanges: 100,
  batchMaxBytes: 262_144,
  searchMaxResults: 200,
  editsPerDay: 2000,
  openSuggestionsPerProject: 500,
  suggestionsPerProposal: 200,
  maxGrantLifetimeDays: 90,
  idleRevokeDays: 30,
  deletionThresholdPercent: 20,
  deletionThresholdChars: 2000,
};

let server: AgentV1Server;

/**
 * Sends a GET as the authenticated agent and keeps only the status.
 *
 * @param url - The path and query.
 * @returns The status code.
 */
async function statusOf(url: string): Promise<number> {
  const response = await get(server.app, url);
  return response.statusCode;
}

beforeEach(async () => {
  server = await buildAgentV1Server();
});

afterEach(async () => {
  await server.app.close();
});

/**
 * Sends a GET as the authenticated agent.
 *
 * @param app - The server.
 * @param url - The path and query.
 * @param headers - Extra headers.
 * @returns The response.
 */
async function get(app: FastifyInstance, url: string, headers: Record<string, string> = {}) {
  return app.inject({ method: 'GET', url, headers: { ...AGENT_HEADERS, ...headers } });
}

/**
 * A granted project as the use case returns it.
 *
 * @param id - The project id.
 * @returns The project view.
 */
function grantedProject(id: string) {
  return {
    id: ProjectId.create(id),
    name: 'Book',
    role: 'editor',
    policy: ProjectAgentPolicy.defaultFor(ProjectId.create(id), DEFAULTS),
    effective: ['read', 'review.write'],
  };
}

/**
 * A text file read as the use case returns it.
 *
 * @returns The text read.
 */
function textRead() {
  return {
    success: true,
    value: {
      kind: 'text',
      id: FileNodeId.create(FILE_ID),
      path: 'docs/a.adoc',
      mediaType: 'text/asciidoc',
      version: 1_765_360_800_123,
      text: { untrusted: true, text: 'two\nthree' },
      lines: { from: 2, to: 3, total: 3 },
      tag: '1765360800123;lines=2-3',
      unchanged: false,
    },
  };
}

/**
 * A binary read as the use case returns it.
 *
 * @param mediaType - The stored type.
 * @param path - The file path.
 * @returns The binary read.
 */
function binaryRead(mediaType: string, path: string) {
  return {
    success: true,
    value: {
      kind: 'binary',
      id: FileNodeId.create(FILE_ID),
      path,
      mediaType,
      size: 6,
      sha256: SHA,
      bytes: Buffer.from('<svg/>'),
    },
  };
}

describe('the agent interface', () => {
  describe('to anyone but the MCP server', () => {
    const wrong = { ...AGENT_HEADERS, 'x-agent-internal-secret': `${INTERNAL_SECRET.slice(1)}x` };
    const missing = { authorization: AGENT_HEADERS.authorization };

    it.each([
      ['a route, without the secret', PROJECTS_URL, missing],
      ['a route, with a wrong secret', PROJECTS_URL, wrong],
      ['the OpenAPI document', '/agent/v1/openapi.json', missing],
      ['a path that does not exist', '/agent/v1/nothing', missing],
      ['a request a browser session or page would be refused for', PROJECTS_URL, { ...missing, cookie: 'sessionId=abc', origin: 'https://evil.example' }],
    ])('answers %s exactly as an unknown route', async (_case, url, headers) => {
      const unknown = await server.app.inject({ method: 'GET', url: '/nothing-here', headers });
      const answer = await server.app.inject({ method: 'GET', url, headers });
      expect(answer.statusCode).toBe(404);
      expect(answer.body).toBe(unknown.body);
      expect({ ...answer.headers, date: '' }).toEqual({ ...unknown.headers, date: '' });
      expect(server.stubs.listProjects).not.toHaveBeenCalled();
    });

    it('answers a write the same way before it reads the body', async () => {
      const answer = await server.app.inject({
        method: 'POST',
        url: `${PROJECT_URL}/proposals`,
        headers: { ...missing, 'content-type': 'application/json' },
        payload: '{ not json',
      });
      expect(answer.statusCode).toBe(404);
      expect(answer.json()).toEqual({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
    });

    it('answers nobody while no secret is configured, not even an empty one', async () => {
      const unconfigured = await buildAgentV1Server({ internalSecret: '' });
      const answers = await Promise.all(
        [AGENT_HEADERS, { ...missing, 'x-agent-internal-secret': '' }].map((headers) =>
          unconfigured.app.inject({ method: 'GET', url: PROJECTS_URL, headers }),
        ),
      );
      await unconfigured.app.close();
      expect(answers.map(({ statusCode }) => statusCode)).toEqual([404, 404]);
    });

    it('answers the MCP server a problem for a path that does not exist', async () => {
      const answer = await get(server.app, '/agent/v1/nothing');
      expect(answer.statusCode).toBe(404);
      expect(answer.headers['content-type']).toContain('application/problem+json');
    });
  });

  describe('authentication', () => {
    it('answers a request without a token with 401 and a Bearer challenge', async () => {
      const response = await server.app.inject({ method: 'GET', url: PROJECTS_URL, headers: MCP_SERVER_HEADERS });
      expect(response.statusCode).toBe(401);
      expect(response.headers['www-authenticate']).toBe('Bearer');
      expect(server.stubs.listProjects).not.toHaveBeenCalled();
    });

    it('refuses an unknown token', async () => {
      const response = await server.app.inject({
        method: 'GET',
        url: PROJECT_URL,
        headers: { ...MCP_SERVER_HEADERS, authorization: 'Bearer stolen' },
      });
      expect(response.statusCode).toBe(401);
      expect(response.headers['www-authenticate']).toBe('Bearer error="invalid_token"');
      expect(server.stubs.getProject).not.toHaveBeenCalled();
    });

    it('locks an address out for bad tokens', async () => {
      const strict = await buildAgentV1Server({ failedAuthentication: 2 });
      const statuses: number[] = [];
      for (const token of ['wrong', 'wrong', 'wrong']) {
        const response = await get(strict.app, PROJECTS_URL, { authorization: `Bearer ${token}` });
        statuses.push(response.statusCode);
      }
      await strict.app.close();
      expect(statuses).toEqual([401, 401, 429]);
    });

    it('counts a request of a paused grant against its limits', async () => {
      const strict = await buildAgentV1Server({ perGrant: 2 });
      const answers = [];
      for (let index = 0; index < 3; index += 1) {
        answers.push(await get(strict.app, PROJECTS_URL, { authorization: `Bearer ${PAUSED_TOKEN}` }));
      }
      await strict.app.close();
      expect(answers.map((answer) => answer.statusCode)).toEqual([403, 403, 429]);
      expect(answers[0]?.json()).toMatchObject({ refusal: { reason: 'grant_state' } });
      expect(answers[0]?.headers['ratelimit']).toContain('"grant-read";r=1');
      expect(strict.stubs.listProjects).not.toHaveBeenCalled();
    });

    it('refuses a browser session cookie even beside a valid token', async () => {
      const response = await get(server.app, FILES_URL, { cookie: 'sessionId=abc' });
      expect(response.statusCode).toBe(401);
      expect(server.stubs.listFiles).not.toHaveBeenCalled();
    });

    it('refuses a request from a web page', async () => {
      const response = await get(server.app, FILE_URL, { origin: 'https://evil.example' });
      expect(response.statusCode).toBe(403);
      expect(server.stubs.readFile).not.toHaveBeenCalled();
    });
  });

  describe('GET /projects', () => {
    it('lists the granted projects with role, policy and capabilities, linking the next page', async () => {
      server.stubs.listProjects.mockResolvedValue({ success: true, value: { items: [grantedProject(PROJECT_ID)], next: PROJECT_ID } });
      const response = await get(server.app, `${PROJECTS_URL}?limit=1`);
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.items[0]).toMatchObject({
        id: PROJECT_ID,
        name: 'Book',
        role: 'editor',
        policy: { mode: expect.any(String) },
        effective: { capabilities: ['read', 'review.write'] },
      });
      expect(response.headers.link).toMatch(/^<\/agent\/v1\/projects\?limit=1&cursor=[\w-]+>; rel="next"$/);
      expect(response.headers.ratelimit).toBeDefined();
      expect(response.headers['agent-limits']).toBe('read=1048576; batch=100,262144; upload=10485760');
      expect(server.stubs.listProjects).toHaveBeenCalledWith(
        expect.objectContaining({ principal: expect.objectContaining({ grantId: expect.anything() }) }),
        { after: null, limit: 1 },
      );
    });

    it('passes the decoded cursor back to the listing', async () => {
      server.stubs.listProjects.mockResolvedValue({ success: true, value: { items: [], next: null } });
      const cursor = Buffer.from(PROJECT_ID).toString('base64url');
      const response = await get(server.app, `${PROJECTS_URL}?cursor=${cursor}`);
      expect(response.statusCode).toBe(200);
      expect(response.headers.link).toBeUndefined();
      expect(server.stubs.listProjects).toHaveBeenCalledWith(expect.anything(), { after: PROJECT_ID, limit: 50 });
    });

    it('refuses a page larger than 200', async () => {
      const response = await get(server.app, `${PROJECTS_URL}?limit=201`);
      expect(response.statusCode).toBe(400);
      expect(response.headers['content-type']).toContain('application/problem+json');
    });

    it('answers a grant that cannot be used with its refusal', async () => {
      server.stubs.listProjects.mockResolvedValue(refusedForRole());
      const response = await get(server.app, PROJECTS_URL);
      expect(response.statusCode).toBe(403);
      expect(response.json().refusal.reason).toBe('role');
    });
  });

  describe('GET /projects/:projectId', () => {
    it('shows a granted project', async () => {
      server.stubs.getProject.mockResolvedValue({ success: true, value: grantedProject(PROJECT_ID) });
      const response = await get(server.app, PROJECT_URL);
      expect(response.statusCode).toBe(200);
      expect(response.json().id).toBe(PROJECT_ID);
    });

    it('answers a project outside the grant and a missing one with the same 404', async () => {
      server.stubs.getProject.mockResolvedValue(notInGrant());
      const outside = await get(server.app, `/agent/v1/projects/${OTHER_PROJECT_ID}`);
      const missing = await get(server.app, PROJECT_URL);
      expect(outside.statusCode).toBe(404);
      expect(outside.body).toBe(missing.body);
    });

    it('answers a refusal with 403 and its reason', async () => {
      server.stubs.getProject.mockResolvedValue(refusedForRole());
      const response = await get(server.app, PROJECT_URL);
      expect(response.statusCode).toBe(403);
    });
  });

  describe('GET /projects/:projectId/files', () => {
    it('lists files with kind, type, size and version', async () => {
      server.stubs.listFiles.mockResolvedValue({
        success: true,
        value: {
          items: [
            { id: FileNodeId.create(FILE_ID), path: 'docs/a.png', kind: 'binary', mediaType: 'image/png', size: 3, version: `sha256:${SHA}` },
          ],
          next: null,
        },
      });
      const response = await get(server.app, FILES_URL);
      expect(response.statusCode).toBe(200);
      expect(response.json().items).toEqual([
        { id: FILE_ID, path: 'docs/a.png', kind: 'binary', mediaType: 'image/png', size: 3, version: `sha256:${SHA}` },
      ]);
    });

    it('answers 404 for a project outside the grant', async () => {
      server.stubs.listFiles.mockResolvedValue(notInGrant());
      expect(await statusOf(FILES_URL)).toBe(404);
    });

    it('answers 403 for a refused project', async () => {
      server.stubs.listFiles.mockResolvedValue(refusedForRole());
      expect(await statusOf(FILES_URL)).toBe(403);
    });
  });

  describe('GET /projects/:projectId/files/:fileId', () => {
    it('sends text as the body, marked untrusted, with its version and line span', async () => {
      server.stubs.readFile.mockResolvedValue(textRead());
      const response = await get(server.app, `${FILE_URL}?lines=2-3`);
      expect(response.statusCode).toBe(200);
      expect(response.body).toBe('two\nthree');
      expect(response.headers['content-type']).toBe('text/plain; charset=utf-8');
      expect(response.headers['agent-content-trust']).toBe('untrusted');
      expect(response.headers.etag).toBe('"1765360800123;lines=2-3"');
      expect(response.headers['agent-lines']).toBe('2-3/3');
      expect(server.stubs.readFile).toHaveBeenCalledWith(expect.anything(), {
        projectId: ProjectId.create(PROJECT_ID),
        fileNodeId: FileNodeId.create(FILE_ID),
        lines: { from: 2, to: 3 },
        held: [],
      });
    });

    it('hands the use case a request origin naming the acting agent, which every audit entry for it records', async () => {
      server.stubs.readFile.mockResolvedValue(textRead());
      await get(server.app, FILE_URL);
      expect(server.stubs.readFile).toHaveBeenCalledWith(
        expect.objectContaining({
          context: expect.objectContaining({ agent: { grantId: GRANT_ID, clientId: '550e8400-e29b-41d4-a716-446655440021', agentName: 'Writer' } }),
        }),
        expect.anything(),
      );
    });

    it('answers 304 when the agent already holds what the read would send', async () => {
      const held = textRead();
      server.stubs.readFile.mockResolvedValue({ ...held, value: { ...held.value, unchanged: true } });
      const response = await get(server.app, `${FILE_URL}?lines=2-3`, { 'if-none-match': 'W/"1765360800123;lines=2-3", "other"' });
      expect(response.statusCode).toBe(304);
      expect(response.body).toBe('');
      expect(response.headers.etag).toBe('"1765360800123;lines=2-3"');
      expect(server.stubs.readFile.mock.calls[0]?.[1]).toMatchObject({ held: ['1765360800123;lines=2-3', 'other'] });
    });

    it('sends the text when the tag the agent holds is another one', async () => {
      server.stubs.readFile.mockResolvedValue(textRead());
      const response = await get(server.app, FILE_URL, { 'if-none-match': '"1765360800123;lines=1-1"' });
      expect(response.statusCode).toBe(200);
      expect(response.body).toBe('two\nthree');
    });

    it('refuses a malformed line range before reading', async () => {
      const response = await get(server.app, `${FILE_URL}?lines=ten`);
      expect(response.statusCode).toBe(400);
      expect(server.stubs.readFile).not.toHaveBeenCalled();
    });

    it('sends an SVG as a sandboxed download with its digest as the version', async () => {
      server.stubs.readFile.mockResolvedValue(binaryRead('image/svg+xml', 'docs/logo.svg'));
      const response = await get(server.app, FILE_URL);
      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toBe('image/svg+xml');
      expect(response.headers['content-disposition']).toBe("attachment; filename*=UTF-8''logo.svg");
      expect(response.headers['content-security-policy']).toBe("sandbox; default-src 'none'; style-src 'unsafe-inline'");
      expect(response.headers['x-content-type-options']).toBe('nosniff');
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.headers.etag).toBe(`"sha256:${SHA}"`);
      expect(response.rawPayload.equals(Buffer.from('<svg/>'))).toBe(true);
    });

    it('sends HTML as a download and an image inline', async () => {
      server.stubs.readFile.mockResolvedValue(binaryRead('text/html', 'docs/page.html'));
      const html = await get(server.app, FILE_URL);
      expect(html.headers['content-disposition']).toContain('attachment');
      server.stubs.readFile.mockResolvedValue(binaryRead('image/png', 'docs/a.png'));
      const png = await get(server.app, FILE_URL);
      expect(png.headers['content-disposition']).toBeUndefined();
      expect(png.headers['content-security-policy']).toBeUndefined();
    });

    it('sends every type the app does not show inline as a download, however it is written', async () => {
      server.stubs.readFile.mockResolvedValue(binaryRead('text/xml', 'docs/page.xml'));
      const xml = await get(server.app, FILE_URL);
      expect(xml.headers['content-disposition']).toContain('attachment');
      server.stubs.readFile.mockResolvedValue(binaryRead('Image/SVG+XML; charset=utf-8', 'docs/logo.svg'));
      const svg = await get(server.app, FILE_URL);
      expect(svg.headers['content-disposition']).toContain('attachment');
      expect(svg.headers['content-security-policy']).toBe("sandbox; default-src 'none'; style-src 'unsafe-inline'");
    });

    it('answers a missing file and an out-of-grant file with the same 404', async () => {
      server.stubs.readFile.mockResolvedValue(notInGrant());
      const first = await get(server.app, FILE_URL);
      const second = await get(server.app, `/agent/v1/projects/${OTHER_PROJECT_ID}/files/${FILE_ID}`);
      expect(first.statusCode).toBe(404);
      expect(first.body).toBe(second.body);
    });

    it('answers 403 for a refused read', async () => {
      server.stubs.readFile.mockResolvedValue(refusedForRole());
      expect(await statusOf(FILE_URL)).toBe(403);
    });

    it('answers a read over the limit with 422', async () => {
      server.stubs.readFile.mockResolvedValue({ success: false, error: new AgentRefusedError(AgentRefusal.create('limit')) });
      const response = await get(server.app, FILE_URL);
      expect(response.statusCode).toBe(422);
      expect(response.json().refusal.reason).toBe('limit');
    });

    it('answers a line range past the end with 400', async () => {
      server.stubs.readFile.mockResolvedValue({ success: false, error: new ValidationError('past the end') });
      expect(await statusOf(`${FILE_URL}?lines=9-10`)).toBe(400);
    });

    it('answers 503 when the live document cannot be read', async () => {
      server.stubs.readFile.mockResolvedValue({ success: false, error: new CollaborativeDocumentUnavailableError() });
      expect(await statusOf(FILE_URL)).toBe(503);
    });
  });

  describe('GET /projects/:projectId/files/:fileId/outline', () => {
    it('lists sections with untrusted titles and the version as entity tag', async () => {
      server.stubs.outline.mockResolvedValue({
        success: true,
        value: {
          id: FileNodeId.create(FILE_ID),
          path: 'docs/a.adoc',
          version: 42,
          sections: [{ id: '_intro', level: 1, title: { untrusted: true, text: 'Intro' }, lines: { from: 1, to: 9 } }],
        },
      });
      const response = await get(server.app, OUTLINE_URL);
      expect(response.statusCode).toBe(200);
      expect(response.headers['agent-content-trust']).toBe('untrusted');
      expect(response.headers.etag).toBe('"42"');
      expect(response.json().sections[0]).toEqual({ id: '_intro', level: 1, title: { untrusted: true, text: 'Intro' }, lines: { from: 1, to: 9 } });
      const again = await get(server.app, OUTLINE_URL, { 'if-none-match': '"42"' });
      expect(again.statusCode).toBe(304);
    });

    it('answers 404 outside the grant and 403 for a refusal', async () => {
      server.stubs.outline.mockResolvedValueOnce(notInGrant()).mockResolvedValueOnce(refusedForRole());
      expect(await statusOf(OUTLINE_URL)).toBe(404);
      expect(await statusOf(OUTLINE_URL)).toBe(403);
    });
  });

  describe('GET /projects/:projectId/search', () => {
    it('returns matches with untrusted text, counted in the search family', async () => {
      server.stubs.search.mockResolvedValue({
        success: true,
        value: {
          files: [
            {
              fileNodeId: FileNodeId.create(FILE_ID),
              path: 'docs/a.adoc',
              matchCount: 1,
              matches: [{ line: 1, column: 5, lineText: { untrusted: true, text: 'the needle' }, match: { untrusted: true, text: 'needle' } }],
            },
          ],
          totalMatches: 1,
          capped: false,
        },
      });
      const response = await get(server.app, SEARCH_URL);
      expect(response.statusCode).toBe(200);
      expect(response.headers['agent-content-trust']).toBe('untrusted');
      expect(response.headers['ratelimit-policy']).toContain('grant-search');
      expect(response.json().files[0]).toMatchObject({ fileId: FILE_ID, matchCount: 1 });
      expect(server.stubs.search).toHaveBeenCalledWith(expect.anything(), ProjectId.create(PROJECT_ID), {
        text: 'needle',
        mode: 'literal',
        caseSensitive: false,
        wholeWord: false,
      });
    });

    it('refuses a missing query before searching', async () => {
      expect(await statusOf(`${PROJECT_URL}/search`)).toBe(400);
      expect(server.stubs.search).not.toHaveBeenCalled();
    });

    it('answers 404 outside the grant and 403 for a refusal', async () => {
      server.stubs.search.mockResolvedValueOnce(notInGrant()).mockResolvedValueOnce(refusedForRole());
      expect(await statusOf(SEARCH_URL)).toBe(404);
      expect(await statusOf(SEARCH_URL)).toBe(403);
    });
  });

  describe('GET /me', () => {
    it('describes the grant with its quotas and today’s use', async () => {
      const response = await get(server.app, '/agent/v1/me');
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        grant: {
          id: GRANT_ID,
          scopes: ['projects:read', 'files:read'],
          projects: [PROJECT_ID, OTHER_PROJECT_ID],
          pathPatterns: ['docs/**'],
          expiresAt: '2027-01-01T00:00:00.000Z',
          quotas: { editsPerDay: 50, openSuggestionsPerProject: 20, suggestionsPerProposal: 10 },
          usedToday: { edits: 3 },
        },
        client: { name: 'Writer' },
      });
    });

    it('names the state of the grant with every answer, so that a change of access is noticed', async () => {
      const me = await get(server.app, '/agent/v1/me');
      const state = me.headers['agent-access'];
      expect(new Date(String(state)).toISOString()).toBe(state);
      const search = await get(server.app, SEARCH_URL);
      expect(search.headers['agent-access']).toBe(state);
    });
  });

  describe('GET /openapi.json', () => {
    it('documents every agent route to the MCP server, with both credentials', async () => {
      const response = await server.app.inject({ method: 'GET', url: '/agent/v1/openapi.json', headers: MCP_SERVER_HEADERS });
      expect(response.statusCode).toBe(200);
      const document = response.json();
      expect(document.openapi).toBe('3.1.0');
      const agentRoutes = server.routes.filter((route) => route.url.startsWith('/agent/v1/') && route.url !== '/agent/v1/openapi.json');
      expect(agentRoutes.length).toBeGreaterThanOrEqual(7);
      for (const route of agentRoutes) {
        const path = route.url.slice('/agent/v1'.length).replaceAll(/:(\w+)/g, '{$1}');
        for (const method of [route.method].flat()) {
          if (method === 'HEAD') continue;
          expect({ path, method, documented: method.toLowerCase() in (document.paths[path] ?? {}) }).toEqual({ path, method, documented: true });
        }
      }
      expect(document.paths['/openapi.json']).toBeUndefined();
      expect(document.security).toEqual([{ service: [], bearer: [] }]);
      expect(response.body).not.toMatch(/dpop/i);
    });
  });
});
