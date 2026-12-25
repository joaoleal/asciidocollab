import type { AddressInfo } from 'node:net';
import type { IncomingHttpHeaders, IncomingMessage, Server, ServerResponse } from 'node:http';
import { PassThrough } from 'node:stream';
import * as Y from 'yjs';
import { Server as CollabServer, type Extension } from '@hocuspocus/server';
import type { Logger } from 'pino';
import { AgentGrantId, DeadlineExceededError, FileNodeId, textVersion } from '@asciidocollab/domain';
import type { ActiveAgent, AgentFileActivityReport, LiveDocumentKey, ProjectId } from '@asciidocollab/domain';
import { Re2RegexEngine } from '@asciidocollab/infrastructure';
import {
  APPLY_EDITS_PATH,
  APPLY_STRUCTURED_REPLACEMENT_PATH,
  APPLY_FULL_CONTENT_PATH,
  READ_CONTENT_PATH,
  FLUSH_WRITEBACKS_PATH,
  CLOSE_PROJECT_PATH,
  READ_VERSIONED_PATH,
  AGENT_ACTIVITY_PATH,
  createApplyEditsRequestHandler,
  parseApplyEditsBody,
  parseStructuredApplyBody,
  parseApplyFullContentBody,
  parseReadContentBody,
  parseFlushWritebacksBody,
  startInternalEditServer,
  type ApplyEditsHandlerDeps,
} from '../src/internal-edit-server';
import { AGENT_PRESENCE_PATH } from '../src/presence-endpoints';
import { ANCHOR_PLACES_PATH } from '../src/suggestion-endpoints';

const PROJECT_ID = '770e8400-e29b-41d4-a716-446655440003';
const YJS_STATE_ID = '11111111-e29b-41d4-a716-446655440111';

/** Mirrors the source's hard body cap so the boundary (exactly at the cap) can be exercised. */
const MAX_BODY_BYTES = 4 * 1024 * 1024;

const regexEngine = new Re2RegexEngine();
const silentLogger = { info: () => {}, error: () => {} } as unknown as import('pino').Logger;

const JSON_HEADERS = { 'content-type': 'application/json' };

type FakeRequest = PassThrough & { method: string; url: string; headers: IncomingHttpHeaders };

interface RecordedResponse {
  statusCode?: number;
  headers?: Record<string, string>;
  body?: string;
  headersSent: boolean;
  ended: boolean;
  writeHead: (status: number, headers?: Record<string, string>) => RecordedResponse;
  end: (chunk?: string) => RecordedResponse;
}

interface HandlerDoubles {
  applyEdits: jest.Mock;
  applyStructuredReplacement: jest.Mock;
  applyFullContent: jest.Mock;
  readContent: jest.Mock;
  flushWritebacks: jest.Mock;
  closeProject: jest.Mock;
  readVersioned: jest.Mock;
  listActiveAgents: jest.Mock;
  liveEdits: ReturnType<typeof idleLiveEdits>;
  logger: { info: jest.Mock; error: jest.Mock };
  secret?: string;
}

// A readable stream stands in for IncomingMessage: readBody() needs the real 'data'/'end'/'error'
// event machinery plus pause()/removeAllListeners(), and the handler needs method/url/headers.
function fakeRequest(method: string, url: string, headers: IncomingHttpHeaders = {}): FakeRequest {
  const request = new PassThrough() as FakeRequest;
  request.method = method;
  request.url = url;
  request.headers = headers;
  return request;
}

// Records exactly what the handler wrote: status, the header object as passed, and the body string.
function recordingResponse(headersSent = false): RecordedResponse {
  const response: RecordedResponse = {
    headersSent,
    ended: false,
    writeHead: (status, headers) => {
      response.statusCode = status;
      response.headers = headers;
      response.headersSent = true;
      return response;
    },
    end: (chunk) => {
      response.body = chunk;
      response.ended = true;
      return response;
    },
  };
  return response;
}

function fakeLogger(): { info: jest.Mock; error: jest.Mock } {
  return { info: jest.fn(), error: jest.fn() };
}

function asLogger(logger: { info: jest.Mock; error: jest.Mock }): Logger {
  return logger as unknown as Logger;
}

function handlerDoubles(): HandlerDoubles {
  return {
    applyEdits: jest.fn(async () => ({ kind: 'applied', leftOut: 0 })),
    applyStructuredReplacement: jest.fn(async () => 2),
    applyFullContent: jest.fn(async () => ({ kind: 'applied' })),
    readContent: jest.fn(async () => 'live-text'),
    flushWritebacks: jest.fn(async () => 2),
    closeProject: jest.fn(async () => 3),
    readVersioned: jest.fn(async () => ({ success: true, value: { content: 'live-text', version: 1_797_768_000_000 } })),
    listActiveAgents: jest.fn(async () => []),
    liveEdits: idleLiveEdits(),
    logger: fakeLogger(),
  };
}

function asDeps(doubles: HandlerDoubles): ApplyEditsHandlerDeps {
  return doubles as unknown as ApplyEditsHandlerDeps;
}

function startHandling(doubles: HandlerDoubles, request: FakeRequest, response: RecordedResponse): Promise<void> {
  const handler = createApplyEditsRequestHandler(asDeps(doubles));
  return handler(request as unknown as IncomingMessage, response as unknown as ServerResponse);
}

async function handle(
  doubles: HandlerDoubles,
  request: FakeRequest,
  response: RecordedResponse,
  body = '',
): Promise<RecordedResponse> {
  const done = startHandling(doubles, request, response);
  request.end(body);
  await done;
  return response;
}

const deadlineExceeded = async () => ({ success: false as const, error: new DeadlineExceededError() });

// Use cases on live text, whose endpoints have tests of their own.
function idleLiveEdits() {
  return {
    anchorPlaces: { execute: async () => ({ success: true as const, value: { kind: 'evaluated' as const, places: [] } }) },
    applySuggestions: { execute: deadlineExceeded },
    undoAcceptedChanges: { execute: deadlineExceeded },
    applyAnchoredEdits: { execute: deadlineExceeded },
    recordAgentFileActivity: { execute: jest.fn(async (_report: AgentFileActivityReport) => undefined) },
    updatePresence: { execute: async () => ({ success: true as const, value: { refused: [] } }) },
    readChanges: { execute: async () => ({ success: true as const, value: { kind: 'changes' as const, version: 1, changes: [] } }) },
    reportSessions: { execute: deadlineExceeded },
    readFilePresence: { execute: async () => ({ agents: [], people: [] }) },
  };
}

// Live use cases that are never reached by the tests that start the whole server.
function idleLive() {
  return {
    ...idleLiveEdits(),
    readVersioned: { execute: jest.fn(async (_document: LiveDocumentKey) => ({ success: true as const, value: { content: '', version: 1 } })) },
    listActiveAgents: {
      execute: jest.fn(async (_projectId: ProjectId): Promise<readonly ActiveAgent[]> => [
        {
          grantId: AgentGrantId.create('550e8400-e29b-41d4-a716-446655440061'),
          fileNodeIds: [FileNodeId.create('550e8400-e29b-41d4-a716-446655440062')],
          lastActivityAt: new Date('2026-12-20T12:00:00.000Z'),
        },
      ]),
    },
  };
}

// A YjsStateStore stub — used by the read endpoint for dormant rooms; the apply-edits tests below
// never read a dormant room, so a load() that returns null is fine.
function fakeStateStore(): never {
  return { load: async () => null, save: async () => {}, delete: async () => {}, deleteAllForProject: async () => {} } as never;
}

// A fake Hocuspocus whose DirectConnection edits an in-memory string, so the real
// applyEditsToDocument runs end to end without a live collaboration server. `documents` is the
// in-memory room map the read endpoint consults; seed it via `loadedRooms` for read tests.
function fakeHocuspocus(initial = 'a', loadedRooms: Map<string, Y.Doc> = new Map()): never {
  let text = initial;
  const ytext = {
    toString: () => text,
    delete: (index: number, length: number) => {
      text = text.slice(0, index) + text.slice(index + length);
    },
    insert: (index: number, value: string) => {
      text = text.slice(0, index) + value + text.slice(index);
    },
  };
  const connection = {
    transact: async (function_: (document: { getText: () => typeof ytext }) => void) =>
      function_({ getText: () => ytext }),
    disconnect: async () => {},
  };
  return { openDirectConnection: jest.fn().mockResolvedValue(connection), documents: loadedRooms } as never;
}

/** Stands in for the files: all of them have `\n` line breaks. */
const plainTexts = {
  fileText: async (_room: string, document: Y.Doc) => document.getText('codemirror').toString(),
  matchesFile: async () => true,
};

describe('parseApplyEditsBody', () => {
  const valid = JSON.stringify({
    projectId: PROJECT_ID,
    yjsStateId: YJS_STATE_ID,
    baseVersion: textVersion('a'),
    edits: [{ from: 0, to: 1, insert: 'b' }],
  });

  it('accepts a well-formed body', () => {
    expect(parseApplyEditsBody(valid)).toEqual({
      projectId: PROJECT_ID,
      yjsStateId: YJS_STATE_ID,
      baseVersion: textVersion('a'),
      edits: [{ from: 0, to: 1, insert: 'b' }],
    });
  });

  it('takes the text the edits are for along with them', () => {
    const body = { projectId: PROJECT_ID, yjsStateId: YJS_STATE_ID, baseVersion: textVersion('a'), edits: [], baseText: 'a' };
    expect(parseApplyEditsBody(JSON.stringify(body))).toEqual(body);
    expect(parseApplyEditsBody(JSON.stringify({ ...body, baseText: 1 }))).toBeNull();
  });

  it('rejects malformed JSON', () => {
    expect(parseApplyEditsBody('{not json')).toBeNull();
  });

  it('rejects non-UUID ids (which would yield a nonsensical room name)', () => {
    expect(parseApplyEditsBody(JSON.stringify({ projectId: '../etc', yjsStateId: YJS_STATE_ID, baseVersion: 'v', edits: [] }))).toBeNull();
    expect(parseApplyEditsBody(JSON.stringify({ projectId: PROJECT_ID, yjsStateId: 'x', baseVersion: 'v', edits: [] }))).toBeNull();
  });

  const withEdits = (edits: unknown) =>
    parseApplyEditsBody(JSON.stringify({ projectId: PROJECT_ID, yjsStateId: YJS_STATE_ID, baseVersion: 'v', edits }));

  it('rejects edits that are not well-formed', () => {
    const edit = { from: 1, to: 2, insert: 'b' };
    expect(withEdits([edit])).not.toBeNull();
    for (const broken of [
      'nope', undefined, { 0: edit }, [null], [{ ...edit, from: '1' }], [{ ...edit, to: '2' }], [{ ...edit, insert: 5 }],
      [{ ...edit, from: 0.5 }], [{ ...edit, to: 2.5 }], [{ ...edit, from: -1 }], [{ ...edit, to: 0 }],
    ]) {
      expect(withEdits(broken)).toBeNull();
    }
  });

  it('rejects edits that are out of order or overlap, and takes ones that touch', () => {
    const edits = [{ from: 0, to: 2, insert: '' }, { from: 2, to: 2, insert: 'x' }];
    expect(withEdits(edits)?.edits).toEqual(edits);
    expect(withEdits(edits.toReversed())).toBeNull();
    expect(withEdits([{ from: 0, to: 2, insert: '' }, { from: 1, to: 3, insert: '' }])).toBeNull();
  });

  it('rejects a body without the version of the text, and one of an older API server that names texts instead of places', () => {
    expect(parseApplyEditsBody(JSON.stringify({ projectId: PROJECT_ID, yjsStateId: YJS_STATE_ID, edits: [] }))).toBeNull();
    const old = { projectId: PROJECT_ID, yjsStateId: YJS_STATE_ID, replacements: [{ find: 'a', replace: 'b' }] };
    expect(parseApplyEditsBody(JSON.stringify(old))).toBeNull();
  });

  // A JSON `null` is `typeof 'object'` — the record guard must reject it rather than destructure it.
  it('rejects a JSON null body', () => {
    expect(parseApplyEditsBody('null')).toBeNull();
  });

  it('rejects a non-string id even when it stringifies to a UUID', () => {
    expect(parseApplyEditsBody(JSON.stringify({ projectId: [PROJECT_ID], yjsStateId: YJS_STATE_ID, baseVersion: 'v', edits: [] }))).toBeNull();
    expect(parseApplyEditsBody(JSON.stringify({ projectId: PROJECT_ID, yjsStateId: [YJS_STATE_ID], baseVersion: 'v', edits: [] }))).toBeNull();
  });

  // The UUID pattern is anchored at BOTH ends: a room name must not be smuggled in as a prefix or
  // suffix around an otherwise valid id.
  it('rejects ids with anything before or after the UUID', () => {
    expect(parseApplyEditsBody(JSON.stringify({ projectId: `zz${PROJECT_ID}`, yjsStateId: YJS_STATE_ID, baseVersion: 'v', edits: [] }))).toBeNull();
    expect(parseApplyEditsBody(JSON.stringify({ projectId: `${PROJECT_ID}zz`, yjsStateId: YJS_STATE_ID, baseVersion: 'v', edits: [] }))).toBeNull();
    expect(parseApplyEditsBody(JSON.stringify({ projectId: PROJECT_ID, yjsStateId: `zz${YJS_STATE_ID}`, baseVersion: 'v', edits: [] }))).toBeNull();
    expect(parseApplyEditsBody(JSON.stringify({ projectId: PROJECT_ID, yjsStateId: `${YJS_STATE_ID}zz`, baseVersion: 'v', edits: [] }))).toBeNull();
  });
});

describe('parseStructuredApplyBody', () => {
  const valid = {
    projectId: PROJECT_ID,
    yjsStateId: YJS_STATE_ID,
    query: { text: 'foo', mode: 'literal', caseSensitive: true, wholeWord: false },
    replacement: 'bar',
    selections: [{ ordinal: 0, expectedText: 'foo' }],
  };

  it('accepts a well-formed body', () => {
    expect(parseStructuredApplyBody(JSON.stringify(valid))).toEqual(valid);
  });

  it('rejects a non-UUID id, an unknown mode, and a malformed selection', () => {
    expect(parseStructuredApplyBody(JSON.stringify({ ...valid, projectId: '../etc' }))).toBeNull();
    expect(parseStructuredApplyBody(JSON.stringify({ ...valid, query: { ...valid.query, mode: 'glob' } }))).toBeNull();
    expect(parseStructuredApplyBody(JSON.stringify({ ...valid, selections: [{ ordinal: -1, expectedText: 'foo' }] }))).toBeNull();
    expect(parseStructuredApplyBody(JSON.stringify({ ...valid, selections: [{ ordinal: 0 }] }))).toBeNull();
  });

  it('rejects a missing replacement or query', () => {
    expect(parseStructuredApplyBody(JSON.stringify({ ...valid, replacement: 5 }))).toBeNull();
    expect(parseStructuredApplyBody(JSON.stringify({ ...valid, query: 'nope' }))).toBeNull();
  });

  it('accepts the regex mode verbatim', () => {
    const regexQuery = { ...valid, query: { text: 'fo+', mode: 'regex', caseSensitive: false, wholeWord: true } };
    expect(parseStructuredApplyBody(JSON.stringify(regexQuery))).toEqual(regexQuery);
  });

  it('rejects malformed JSON and a JSON null body', () => {
    expect(parseStructuredApplyBody('{not json')).toBeNull();
    expect(parseStructuredApplyBody('null')).toBeNull();
  });

  it('rejects a non-string id that stringifies to a UUID, and a non-UUID yjsStateId', () => {
    expect(parseStructuredApplyBody(JSON.stringify({ ...valid, projectId: [PROJECT_ID] }))).toBeNull();
    expect(parseStructuredApplyBody(JSON.stringify({ ...valid, yjsStateId: [YJS_STATE_ID] }))).toBeNull();
    expect(parseStructuredApplyBody(JSON.stringify({ ...valid, yjsStateId: 'x' }))).toBeNull();
  });

  it('rejects a null query and a non-string query text', () => {
    expect(parseStructuredApplyBody(JSON.stringify({ ...valid, query: null }))).toBeNull();
    expect(parseStructuredApplyBody(JSON.stringify({ ...valid, query: { ...valid.query, text: 5 } }))).toBeNull();
  });

  it('rejects a non-boolean caseSensitive and a non-boolean wholeWord independently', () => {
    expect(parseStructuredApplyBody(JSON.stringify({ ...valid, query: { ...valid.query, caseSensitive: 'yes' } }))).toBeNull();
    expect(parseStructuredApplyBody(JSON.stringify({ ...valid, query: { ...valid.query, wholeWord: 'no' } }))).toBeNull();
  });

  it('rejects a non-array selections object, a null entry, and a fractional ordinal', () => {
    expect(parseStructuredApplyBody(JSON.stringify({ ...valid, selections: { ordinal: 0, expectedText: 'foo' } }))).toBeNull();
    expect(parseStructuredApplyBody(JSON.stringify({ ...valid, selections: [null] }))).toBeNull();
    expect(parseStructuredApplyBody(JSON.stringify({ ...valid, selections: [{ ordinal: 1.5, expectedText: 'foo' }] }))).toBeNull();
  });
});

describe('parseReadContentBody', () => {
  it('accepts a well-formed body', () => {
    expect(parseReadContentBody(JSON.stringify({ projectId: PROJECT_ID, yjsStateId: YJS_STATE_ID }))).toEqual({
      projectId: PROJECT_ID,
      yjsStateId: YJS_STATE_ID,
    });
  });

  it('rejects malformed JSON and non-UUID ids', () => {
    expect(parseReadContentBody('{nope')).toBeNull();
    expect(parseReadContentBody(JSON.stringify({ projectId: '../etc', yjsStateId: YJS_STATE_ID }))).toBeNull();
    expect(parseReadContentBody(JSON.stringify({ projectId: PROJECT_ID, yjsStateId: 'x' }))).toBeNull();
  });

  it('rejects a JSON null body and non-string ids that stringify to a UUID', () => {
    expect(parseReadContentBody('null')).toBeNull();
    expect(parseReadContentBody(JSON.stringify({ projectId: [PROJECT_ID], yjsStateId: YJS_STATE_ID }))).toBeNull();
    expect(parseReadContentBody(JSON.stringify({ projectId: PROJECT_ID, yjsStateId: [YJS_STATE_ID] }))).toBeNull();
  });
});

describe('parseFlushWritebacksBody', () => {
  it('accepts a body naming the project', () => {
    expect(parseFlushWritebacksBody(JSON.stringify({ projectId: PROJECT_ID }))).toEqual({ projectId: PROJECT_ID });
  });

  it('knows the git action that holds the project from everybody else', () => {
    const parse = (forRunningGitAction: unknown) => parseFlushWritebacksBody(JSON.stringify({ projectId: PROJECT_ID, forRunningGitAction }));
    expect(parse(true)).toEqual({ projectId: PROJECT_ID, forRunningGitAction: true });
    expect(parse('yes')).toEqual({ projectId: PROJECT_ID });
  });

  it('rejects malformed JSON, a JSON null body, and a non-UUID or non-string project id', () => {
    expect(parseFlushWritebacksBody('{nope')).toBeNull();
    expect(parseFlushWritebacksBody('null')).toBeNull();
    expect(parseFlushWritebacksBody(JSON.stringify({}))).toBeNull();
    expect(parseFlushWritebacksBody(JSON.stringify({ projectId: '../etc' }))).toBeNull();
    expect(parseFlushWritebacksBody(JSON.stringify({ projectId: [PROJECT_ID] }))).toBeNull();
  });
});

describe('parseApplyFullContentBody', () => {
  it('accepts a well-formed body', () => {
    expect(
      parseApplyFullContentBody(JSON.stringify({ projectId: PROJECT_ID, yjsStateId: YJS_STATE_ID, content: 'hello' })),
    ).toEqual({ projectId: PROJECT_ID, yjsStateId: YJS_STATE_ID, content: 'hello' });
  });

  it('takes the content git worked from along, an empty one included', () => {
    const body = { projectId: PROJECT_ID, yjsStateId: YJS_STATE_ID, content: 'hello', base: '' };
    expect(parseApplyFullContentBody(JSON.stringify(body))).toEqual(body);
    expect(parseApplyFullContentBody(JSON.stringify({ ...body, base: 5 }))).toBeNull();
  });

  it('takes a save whose file the collaboration server writes itself, which brings no base', () => {
    const body = { projectId: PROJECT_ID, yjsStateId: YJS_STATE_ID, content: 'hello', saved: true };
    expect(parseApplyFullContentBody(JSON.stringify(body))).toEqual(body);
    expect(parseApplyFullContentBody(JSON.stringify({ ...body, saved: 'yes' }))).toBeNull();
    expect(parseApplyFullContentBody(JSON.stringify({ ...body, base: '' }))).toBeNull();
  });

  it('takes the version of the text a save was made against along, and only with a save', () => {
    const body = { projectId: PROJECT_ID, yjsStateId: YJS_STATE_ID, content: 'hello', saved: true, baseVersion: 'sha256:abc' };
    expect(parseApplyFullContentBody(JSON.stringify(body))).toEqual(body);
    expect(parseApplyFullContentBody(JSON.stringify({ ...body, baseVersion: 5 }))).toBeNull();
    expect(parseApplyFullContentBody(JSON.stringify({ projectId: PROJECT_ID, yjsStateId: YJS_STATE_ID, content: 'hello', baseVersion: 'sha256:abc' }))).toBeNull();
  });

  // An empty target legitimately clears the document — must NOT be rejected as "missing".
  it('accepts an empty content string', () => {
    expect(
      parseApplyFullContentBody(JSON.stringify({ projectId: PROJECT_ID, yjsStateId: YJS_STATE_ID, content: '' })),
    ).toEqual({ projectId: PROJECT_ID, yjsStateId: YJS_STATE_ID, content: '' });
  });

  it('rejects malformed JSON and a JSON null body', () => {
    expect(parseApplyFullContentBody('{nope')).toBeNull();
    expect(parseApplyFullContentBody('null')).toBeNull();
  });

  it('rejects non-UUID ids', () => {
    expect(parseApplyFullContentBody(JSON.stringify({ projectId: '../etc', yjsStateId: YJS_STATE_ID, content: 'x' }))).toBeNull();
    expect(parseApplyFullContentBody(JSON.stringify({ projectId: PROJECT_ID, yjsStateId: 'x', content: 'x' }))).toBeNull();
  });

  it('rejects a non-string id that stringifies to a UUID', () => {
    expect(
      parseApplyFullContentBody(JSON.stringify({ projectId: [PROJECT_ID], yjsStateId: YJS_STATE_ID, content: 'x' })),
    ).toBeNull();
    expect(
      parseApplyFullContentBody(JSON.stringify({ projectId: PROJECT_ID, yjsStateId: [YJS_STATE_ID], content: 'x' })),
    ).toBeNull();
  });

  it('rejects a missing or non-string content', () => {
    expect(parseApplyFullContentBody(JSON.stringify({ projectId: PROJECT_ID, yjsStateId: YJS_STATE_ID }))).toBeNull();
    expect(
      parseApplyFullContentBody(JSON.stringify({ projectId: PROJECT_ID, yjsStateId: YJS_STATE_ID, content: 5 })),
    ).toBeNull();
    expect(
      parseApplyFullContentBody(JSON.stringify({ projectId: PROJECT_ID, yjsStateId: YJS_STATE_ID, content: null })),
    ).toBeNull();
  });
});

describe('internal edit server (HTTP)', () => {
  let server: Server;
  let baseUrl: string;

  async function waitListening(target: Server): Promise<void> {
    if (target.listening) return;
    await new Promise<void>((resolve) => target.once('listening', () => resolve()));
  }

  async function startWith(options: { secret?: string } = {}): Promise<void> {
    server = await startInternalEditServer({
      hocuspocus: fakeHocuspocus(),
      yjsStateStore: fakeStateStore(),
      live: idleLive(),
      fileTexts: plainTexts,
      projectRooms: { closeProject: async () => 0 },
      regexEngine,
      host: '127.0.0.1',
      port: 0,
      logger: silentLogger,
      ...options,
    });
    await waitListening(server);
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
  }

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const body = JSON.stringify({
    projectId: PROJECT_ID,
    yjsStateId: YJS_STATE_ID,
    baseVersion: textVersion('a'),
    edits: [{ from: 0, to: 1, insert: 'b' }],
  });

  it('returns 404 for the wrong method or path', async () => {
    await startWith();
    const wrongMethod = await fetch(`${baseUrl}${APPLY_EDITS_PATH}`, { method: 'GET' });
    expect(wrongMethod.status).toBe(404);
    const wrongPath = await fetch(`${baseUrl}/nope`, { method: 'POST', body });
    expect(wrongPath.status).toBe(404);
  });

  it('returns 400 for an invalid body', async () => {
    await startWith();
    const response = await fetch(`${baseUrl}${APPLY_EDITS_PATH}`, { method: 'POST', body: '{bad' });
    expect(response.status).toBe(400);
  });

  it('applies a structured replacement and returns the applied count', async () => {
    await startWith();
    const response = await fetch(`${baseUrl}${APPLY_STRUCTURED_REPLACEMENT_PATH}`, {
      method: 'POST',
      headers: { connection: 'close' },
      body: JSON.stringify({
        projectId: PROJECT_ID,
        yjsStateId: YJS_STATE_ID,
        query: { text: 'a', mode: 'literal', caseSensitive: true, wholeWord: false },
        replacement: 'Z',
        selections: [{ ordinal: 0, expectedText: 'a' }],
      }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ applied: 1 });
  });

  it('returns 400 for an invalid structured-apply body', async () => {
    await startWith();
    const response = await fetch(`${baseUrl}${APPLY_STRUCTURED_REPLACEMENT_PATH}`, {
      method: 'POST',
      headers: { connection: 'close' },
      body: JSON.stringify({ projectId: PROJECT_ID, yjsStateId: YJS_STATE_ID, query: 'nope', replacement: '', selections: [] }),
    });
    expect(response.status).toBe(400);
  });

  it('applies full content and returns { ok: true }', async () => {
    await startWith();
    const response = await fetch(`${baseUrl}${APPLY_FULL_CONTENT_PATH}`, {
      method: 'POST',
      headers: { connection: 'close' },
      body: JSON.stringify({ projectId: PROJECT_ID, yjsStateId: YJS_STATE_ID, content: 'new content' }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });

  it('returns 400 for an invalid apply-full-content body', async () => {
    await startWith();
    const response = await fetch(`${baseUrl}${APPLY_FULL_CONTENT_PATH}`, {
      method: 'POST',
      headers: { connection: 'close' },
      body: JSON.stringify({ projectId: PROJECT_ID, yjsStateId: YJS_STATE_ID, content: 5 }),
    });
    expect(response.status).toBe(400);
  });

  it('enforces the shared secret when configured', async () => {
    await startWith({ secret: 'top-secret' });
    const noSecret = await fetch(`${baseUrl}${APPLY_EDITS_PATH}`, {
      method: 'POST',
      headers: { connection: 'close' },
      body,
    });
    expect(noSecret.status).toBe(401);
    await noSecret.text(); // fully consume the response before reconnecting

    const withSecret = await fetch(`${baseUrl}${APPLY_EDITS_PATH}`, {
      method: 'POST',
      headers: { 'x-collab-internal-secret': 'top-secret', connection: 'close' },
      body,
    });
    expect(withSecret.status).toBe(200);
    expect(await withSecret.json()).toEqual({ ok: true, leftOut: 0 });
  });

  it('rejects a same-length but wrong secret (constant-time compare still denies)', async () => {
    await startWith({ secret: 'top-secret' });
    const wrong = await fetch(`${baseUrl}${APPLY_EDITS_PATH}`, {
      method: 'POST',
      headers: { 'x-collab-internal-secret': 'TOP-SECRET', connection: 'close' },
      body,
    });
    expect(wrong.status).toBe(401);
    await wrong.text();
  });

  it('rejects a missing secret on apply-full-content, and never echoes the secret back', async () => {
    await startWith({ secret: 'top-secret' });
    const noSecret = await fetch(`${baseUrl}${APPLY_FULL_CONTENT_PATH}`, {
      method: 'POST',
      headers: { connection: 'close' },
      body: JSON.stringify({ projectId: PROJECT_ID, yjsStateId: YJS_STATE_ID, content: 'x' }),
    });
    expect(noSecret.status).toBe(401);
    const noSecretBody = await noSecret.text();
    expect(noSecretBody).not.toContain('top-secret');

    const withSecret = await fetch(`${baseUrl}${APPLY_FULL_CONTENT_PATH}`, {
      method: 'POST',
      headers: { 'x-collab-internal-secret': 'top-secret', connection: 'close' },
      body: JSON.stringify({ projectId: PROJECT_ID, yjsStateId: YJS_STATE_ID, content: 'x' }),
    });
    expect(withSecret.status).toBe(200);
    const withSecretBody = await withSecret.text();
    expect(withSecretBody).not.toContain('top-secret');
  });

  it('returns 413 for a body larger than the cap without crashing the connection', async () => {
    await startWith();
    const huge = 'x'.repeat(5 * 1024 * 1024); // exceeds MAX_BODY_BYTES (4 MiB)
    const response = await fetch(`${baseUrl}${READ_CONTENT_PATH}`, {
      method: 'POST',
      headers: { connection: 'close' },
      body: huge,
    });
    expect(response.status).toBe(413);
  });

  it('rejects (does not crash) when the port is already in use', async () => {
    await startWith();
    const inUsePort = (server.address() as AddressInfo).port;
    await expect(
      startInternalEditServer({
        hocuspocus: fakeHocuspocus(),
        yjsStateStore: fakeStateStore(),
      live: idleLive(),
        fileTexts: plainTexts,
        projectRooms: { closeProject: async () => 0 },
        regexEngine,
        host: '127.0.0.1',
        port: inUsePort,
        logger: silentLogger,
      }),
    ).rejects.toMatchObject({ code: 'EADDRINUSE' });
  });

  it('reads live document content via the read-content endpoint', async () => {
    // Seed the in-memory room map with a loaded doc; the read endpoint must return its text verbatim.
    const document = new Y.Doc();
    document.getText('codemirror').insert(0, 'live-text');
    const rooms = new Map<string, Y.Doc>([[`${PROJECT_ID}/${YJS_STATE_ID}`, document]]);
    server = await startInternalEditServer({
      hocuspocus: fakeHocuspocus('a', rooms),
      yjsStateStore: fakeStateStore(),
      live: idleLive(),
      fileTexts: plainTexts,
      projectRooms: { closeProject: async () => 0 },
      regexEngine,
      host: '127.0.0.1',
      port: 0,
      logger: silentLogger,
    });
    await waitListening(server);
    const address = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${address.port}${READ_CONTENT_PATH}`, {
      method: 'POST',
      body: JSON.stringify({ projectId: PROJECT_ID, yjsStateId: YJS_STATE_ID }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ content: 'live-text' });
  });

  it('returns 400 for an invalid read-content body', async () => {
    await startWith();
    const response = await fetch(`${baseUrl}${READ_CONTENT_PATH}`, { method: 'POST', body: '{bad' });
    expect(response.status).toBe(400);
  });

  it('returns 500 when applying the edits throws', async () => {
    // openDirectConnection rejects → applyEditsToDocument throws → 500 (no secret required here).
    const hocuspocus = { openDirectConnection: jest.fn().mockRejectedValue(new Error('room boom')), documents: new Map() } as never;
    server = await startInternalEditServer({ hocuspocus, yjsStateStore: fakeStateStore(), live: idleLive(), fileTexts: plainTexts, projectRooms: { closeProject: async () => 0 }, regexEngine, host: '127.0.0.1', port: 0, logger: silentLogger });
    await waitListening(server);
    const address = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${address.port}${APPLY_EDITS_PATH}`, { method: 'POST', body });
    expect(response.status).toBe(500);
  });
});

// Drives the exported handler directly with injected deps and a recording response, so the exact
// status, header object and JSON body of every branch can be asserted (a real `fetch` response
// carries node's own headers, which hides a dropped or renamed one).
describe('createApplyEditsRequestHandler', () => {
  const applyBody = JSON.stringify({
    projectId: PROJECT_ID,
    yjsStateId: YJS_STATE_ID,
    baseVersion: textVersion('a'),
    edits: [{ from: 0, to: 1, insert: 'b' }],
  });
  const readContentBody = JSON.stringify({ projectId: PROJECT_ID, yjsStateId: YJS_STATE_ID });
  const fullContentBody = JSON.stringify({ projectId: PROJECT_ID, yjsStateId: YJS_STATE_ID, content: 'new content' });
  const structuredBody = JSON.stringify({
    projectId: PROJECT_ID,
    yjsStateId: YJS_STATE_ID,
    query: { text: 'a', mode: 'literal', caseSensitive: true, wholeWord: false },
    replacement: 'Z',
    selections: [{ ordinal: 0, expectedText: 'a' }],
  });

  it('answers apply-edits with the text the document holds when it moved on', async () => {
    const doubles = handlerDoubles();
    doubles.applyEdits = jest.fn(async () => ({ kind: 'changed', text: 'live' }));
    const response = await handle(doubles, fakeRequest('POST', APPLY_EDITS_PATH), recordingResponse(), applyBody);
    expect(response.statusCode).toBe(200);
    expect(response.body).toBe('{"changed":true,"text":"live"}');
  });

  it('answers apply-edits with { ok: true } and what was left out once the edits are made', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', APPLY_EDITS_PATH), recordingResponse(), applyBody);
    expect(response.statusCode).toBe(200);
    expect(response.headers).toEqual(JSON_HEADERS);
    expect(response.body).toBe('{"ok":true,"leftOut":0}');
    expect(doubles.applyEdits).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      yjsStateId: YJS_STATE_ID,
      baseVersion: textVersion('a'),
      edits: [{ from: 0, to: 1, insert: 'b' }],
    });
  });

  it('answers apply-edits with a JSON error object on an invalid body', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', APPLY_EDITS_PATH), recordingResponse(), '{bad');
    expect(response.statusCode).toBe(400);
    expect(response.headers).toEqual(JSON_HEADERS);
    expect(response.body).toBe('{"error":"Invalid body"}');
    expect(doubles.applyEdits).not.toHaveBeenCalled();
  });

  it('logs the cause and answers a JSON 500 when applyEdits throws', async () => {
    const doubles = handlerDoubles();
    const boom = new Error('apply boom');
    doubles.applyEdits = jest.fn(async () => {
      throw boom;
    });
    const response = await handle(doubles, fakeRequest('POST', APPLY_EDITS_PATH), recordingResponse(), applyBody);
    expect(response.statusCode).toBe(500);
    expect(response.headers).toEqual(JSON_HEADERS);
    expect(response.body).toBe('{"error":"apply-edits failed"}');
    expect(doubles.logger.error).toHaveBeenCalledWith({ err: boom }, 'apply-edits failed');
  });

  it('answers read-content with the live text as JSON', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', READ_CONTENT_PATH), recordingResponse(), readContentBody);
    expect(response.statusCode).toBe(200);
    expect(response.headers).toEqual(JSON_HEADERS);
    expect(response.body).toBe('{"content":"live-text"}');
    expect(doubles.readContent).toHaveBeenCalledWith({ projectId: PROJECT_ID, yjsStateId: YJS_STATE_ID });
  });

  it('answers read-content with a JSON error object on an invalid body', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', READ_CONTENT_PATH), recordingResponse(), '{bad');
    expect(response.statusCode).toBe(400);
    expect(response.headers).toEqual(JSON_HEADERS);
    expect(response.body).toBe('{"error":"Invalid body"}');
    expect(doubles.readContent).not.toHaveBeenCalled();
  });

  it('logs the cause and answers a JSON 500 when readContent throws', async () => {
    const doubles = handlerDoubles();
    const boom = new Error('read boom');
    doubles.readContent = jest.fn(async () => {
      throw boom;
    });
    const response = await handle(doubles, fakeRequest('POST', READ_CONTENT_PATH), recordingResponse(), readContentBody);
    expect(response.statusCode).toBe(500);
    expect(response.headers).toEqual(JSON_HEADERS);
    expect(response.body).toBe('{"error":"read-content failed"}');
    expect(doubles.logger.error).toHaveBeenCalledWith({ err: boom }, 'read-content failed');
  });

  it('answers apply-full-content with { ok: true } and dispatches the parsed body', async () => {
    const doubles = handlerDoubles();
    const response = await handle(
      doubles,
      fakeRequest('POST', APPLY_FULL_CONTENT_PATH),
      recordingResponse(),
      fullContentBody,
    );
    expect(response.statusCode).toBe(200);
    expect(response.headers).toEqual(JSON_HEADERS);
    expect(response.body).toBe('{"ok":true}');
    expect(doubles.applyFullContent).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      yjsStateId: YJS_STATE_ID,
      content: 'new content',
    });
  });

  it('answers apply-full-content with the live version when the text moved on from the one the save was made against', async () => {
    const doubles = handlerDoubles();
    doubles.applyFullContent = jest.fn(async () => ({ kind: 'changed', version: 'sha256:live' }));
    const response = await handle(
      doubles,
      fakeRequest('POST', APPLY_FULL_CONTENT_PATH),
      recordingResponse(),
      fullContentBody,
    );
    expect(response.statusCode).toBe(200);
    expect(response.headers).toEqual(JSON_HEADERS);
    expect(response.body).toBe('{"changed":true,"version":"sha256:live"}');
  });

  it('answers apply-full-content with a JSON error object on an invalid body', async () => {
    const doubles = handlerDoubles();
    const response = await handle(
      doubles,
      fakeRequest('POST', APPLY_FULL_CONTENT_PATH),
      recordingResponse(),
      '{bad',
    );
    expect(response.statusCode).toBe(400);
    expect(response.headers).toEqual(JSON_HEADERS);
    expect(response.body).toBe('{"error":"Invalid body"}');
    expect(doubles.applyFullContent).not.toHaveBeenCalled();
  });

  it('logs the cause and answers a JSON 500 when applyFullContent throws', async () => {
    const doubles = handlerDoubles();
    const boom = new Error('full-content boom');
    doubles.applyFullContent = jest.fn(async () => {
      throw boom;
    });
    const response = await handle(
      doubles,
      fakeRequest('POST', APPLY_FULL_CONTENT_PATH),
      recordingResponse(),
      fullContentBody,
    );
    expect(response.statusCode).toBe(500);
    expect(response.headers).toEqual(JSON_HEADERS);
    expect(response.body).toBe('{"error":"apply-full-content failed"}');
    expect(doubles.logger.error).toHaveBeenCalledWith({ err: boom }, 'apply-full-content failed');
  });

  it('answers flush-writebacks with the flushed room count and dispatches the parsed body', async () => {
    const doubles = handlerDoubles();
    const response = await handle(
      doubles,
      fakeRequest('POST', FLUSH_WRITEBACKS_PATH),
      recordingResponse(),
      JSON.stringify({ projectId: PROJECT_ID }),
    );
    expect(response.statusCode).toBe(200);
    expect(response.headers).toEqual(JSON_HEADERS);
    expect(response.body).toBe('{"flushed":2}');
    expect(doubles.flushWritebacks).toHaveBeenCalledWith({ projectId: PROJECT_ID });
  });

  it('answers flush-writebacks with a JSON error object on an invalid body', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', FLUSH_WRITEBACKS_PATH), recordingResponse(), '{bad');
    expect(response.statusCode).toBe(400);
    expect(response.headers).toEqual(JSON_HEADERS);
    expect(response.body).toBe('{"error":"Invalid body"}');
    expect(doubles.flushWritebacks).not.toHaveBeenCalled();
  });

  it('logs the cause and answers a JSON 500 when flushWritebacks throws', async () => {
    const doubles = handlerDoubles();
    const boom = new Error('flush boom');
    doubles.flushWritebacks = jest.fn(async () => {
      throw boom;
    });
    const response = await handle(
      doubles,
      fakeRequest('POST', FLUSH_WRITEBACKS_PATH),
      recordingResponse(),
      JSON.stringify({ projectId: PROJECT_ID }),
    );
    expect(response.statusCode).toBe(500);
    expect(response.headers).toEqual(JSON_HEADERS);
    expect(response.body).toBe('{"error":"flush-writebacks failed"}');
    expect(doubles.logger.error).toHaveBeenCalledWith({ err: boom }, 'flush-writebacks failed');
  });

  it('rejects flush-writebacks without the shared secret when one is configured', async () => {
    const doubles = { ...handlerDoubles(), secret: 's3cret' };
    const response = await handle(
      doubles,
      fakeRequest('POST', FLUSH_WRITEBACKS_PATH),
      recordingResponse(),
      JSON.stringify({ projectId: PROJECT_ID }),
    );
    expect(response.statusCode).toBe(401);
    expect(doubles.flushWritebacks).not.toHaveBeenCalled();
  });

  it('closes the rooms of the project and answers how many connections that ended', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', CLOSE_PROJECT_PATH), recordingResponse(), JSON.stringify({ projectId: PROJECT_ID }));
    expect(response.statusCode).toBe(200);
    expect(response.headers).toEqual(JSON_HEADERS);
    expect(response.body).toBe('{"closed":3}');
    expect(doubles.closeProject).toHaveBeenCalledWith(PROJECT_ID);
  });

  it.each([['not json'], ['{}'], [JSON.stringify({ projectId: 'not-a-uuid' })]])('refuses to close the rooms named by %s', async (body) => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', CLOSE_PROJECT_PATH), recordingResponse(), body);
    expect(response.statusCode).toBe(400);
    expect(response.body).toBe('{"error":"Invalid body"}');
    expect(doubles.closeProject).not.toHaveBeenCalled();
  });

  it('logs a failure to close the rooms and answers 500', async () => {
    const boom = new Error('boom');
    const doubles = handlerDoubles();
    doubles.closeProject.mockRejectedValue(boom);
    const response = await handle(doubles, fakeRequest('POST', CLOSE_PROJECT_PATH), recordingResponse(), JSON.stringify({ projectId: PROJECT_ID }));
    expect(response.statusCode).toBe(500);
    expect(response.body).toBe('{"error":"close-project failed"}');
    expect(doubles.logger.error).toHaveBeenCalledWith({ err: boom }, 'close-project failed');
  });

  it.each([[undefined], ['wrong']])('refuses to close rooms for the secret %s', async (sent) => {
    const doubles = { ...handlerDoubles(), secret: 's3cret' };
    const headers = sent === undefined ? {} : { 'x-collab-internal-secret': sent };
    const response = await handle(doubles, fakeRequest('POST', CLOSE_PROJECT_PATH, headers), recordingResponse(), JSON.stringify({ projectId: PROJECT_ID }));
    expect(response.statusCode).toBe(401);
    expect(doubles.closeProject).not.toHaveBeenCalled();
  });

  it('answers structured-apply with the applied count as JSON', async () => {
    const doubles = handlerDoubles();
    const response = await handle(
      doubles,
      fakeRequest('POST', APPLY_STRUCTURED_REPLACEMENT_PATH),
      recordingResponse(),
      structuredBody,
    );
    expect(response.statusCode).toBe(200);
    expect(response.headers).toEqual(JSON_HEADERS);
    expect(response.body).toBe('{"applied":2}');
    expect(doubles.applyStructuredReplacement).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      yjsStateId: YJS_STATE_ID,
      query: { text: 'a', mode: 'literal', caseSensitive: true, wholeWord: false },
      replacement: 'Z',
      selections: [{ ordinal: 0, expectedText: 'a' }],
    });
  });

  it('answers structured-apply with a JSON error object on an invalid body', async () => {
    const doubles = handlerDoubles();
    const response = await handle(
      doubles,
      fakeRequest('POST', APPLY_STRUCTURED_REPLACEMENT_PATH),
      recordingResponse(),
      '{bad',
    );
    expect(response.statusCode).toBe(400);
    expect(response.headers).toEqual(JSON_HEADERS);
    expect(response.body).toBe('{"error":"Invalid body"}');
    expect(doubles.applyStructuredReplacement).not.toHaveBeenCalled();
  });

  it('logs the cause and answers a JSON 500 when the structured apply throws', async () => {
    const doubles = handlerDoubles();
    const boom = new Error('structured boom');
    doubles.applyStructuredReplacement = jest.fn(async () => {
      throw boom;
    });
    const response = await handle(
      doubles,
      fakeRequest('POST', APPLY_STRUCTURED_REPLACEMENT_PATH),
      recordingResponse(),
      structuredBody,
    );
    expect(response.statusCode).toBe(500);
    expect(response.headers).toEqual(JSON_HEADERS);
    expect(response.body).toBe('{"error":"apply-structured-replacement failed"}');
    expect(doubles.logger.error).toHaveBeenCalledWith({ err: boom }, 'apply-structured-replacement failed');
  });

  it('answers 404 with no body for a wrong method and an unknown path', async () => {
    const doubles = handlerDoubles();
    const wrongMethod = await handle(doubles, fakeRequest('GET', APPLY_EDITS_PATH), recordingResponse(), applyBody);
    expect(wrongMethod.statusCode).toBe(404);
    expect(wrongMethod.headers).toBeUndefined();
    expect(wrongMethod.body).toBeUndefined();

    const unknownPath = await handle(doubles, fakeRequest('POST', '/internal/collab/nope'), recordingResponse(), applyBody);
    expect(unknownPath.statusCode).toBe(404);
    expect(doubles.applyEdits).not.toHaveBeenCalled();
  });

  // The route is matched on the path only — a query string must not turn a known route into a 404.
  it('matches the route with a query string appended', async () => {
    const doubles = handlerDoubles();
    const response = await handle(
      doubles,
      fakeRequest('POST', `${READ_CONTENT_PATH}?revision=7`),
      recordingResponse(),
      readContentBody,
    );
    expect(response.statusCode).toBe(200);
    expect(response.body).toBe('{"content":"live-text"}');
  });

  it('rejects a secret of a different length and accepts the exact one', async () => {
    const shortSecret = handlerDoubles();
    shortSecret.secret = 'top-secret';
    const rejected = await handle(
      shortSecret,
      fakeRequest('POST', APPLY_EDITS_PATH, { 'x-collab-internal-secret': 'short' }),
      recordingResponse(),
      applyBody,
    );
    expect(rejected.statusCode).toBe(401);
    expect(shortSecret.applyEdits).not.toHaveBeenCalled();

    const exact = handlerDoubles();
    exact.secret = 'top-secret';
    const accepted = await handle(
      exact,
      fakeRequest('POST', APPLY_EDITS_PATH, { 'x-collab-internal-secret': 'top-secret' }),
      recordingResponse(),
      applyBody,
    );
    expect(accepted.statusCode).toBe(200);
    expect(accepted.body).toBe('{"ok":true,"leftOut":0}');
  });

  it('answers 413 and closes the connection once the body passes the cap', async () => {
    const doubles = handlerDoubles();
    const request = fakeRequest('POST', READ_CONTENT_PATH);
    const response = recordingResponse();
    const done = startHandling(doubles, request, response);
    request.write(Buffer.alloc(MAX_BODY_BYTES + 1, 120));
    await done;
    expect(response.statusCode).toBe(413);
    expect(response.headers).toEqual({ connection: 'close' });
    // Buffering must stop: the 'data' listener is gone and the unread request is paused.
    expect(request.listenerCount('data')).toBe(0);
    expect(request.isPaused()).toBe(true);
    request.destroy();
  });

  // Boundary: a body of exactly the cap is still accepted (the guard is `>`, not `>=`).
  it('accepts a body of exactly the cap', async () => {
    const doubles = handlerDoubles();
    const request = fakeRequest('POST', READ_CONTENT_PATH);
    const response = recordingResponse();
    const done = startHandling(doubles, request, response);
    request.end(Buffer.alloc(MAX_BODY_BYTES, 120)); // 'x' × 4 MiB — read in full, then rejected as non-JSON
    await done;
    expect(response.statusCode).toBe(400);
    expect(response.body).toBe('{"error":"Invalid body"}');
  });

  it('accepts twice as much for edits, which may bring the document along', async () => {
    const answers = [];
    for (const size of [2 * MAX_BODY_BYTES, 2 * MAX_BODY_BYTES + 1]) {
      const request = fakeRequest('POST', APPLY_EDITS_PATH);
      const response = recordingResponse();
      const done = startHandling(handlerDoubles(), request, response);
      request.end(Buffer.alloc(size, 120));
      await done;
      answers.push(response.statusCode);
    }
    expect(answers).toEqual([400, 413]);
  });

  it('answers 413 when the request stream errors mid-body', async () => {
    const doubles = handlerDoubles();
    const request = fakeRequest('POST', APPLY_EDITS_PATH);
    const response = recordingResponse();
    const done = startHandling(doubles, request, response);
    request.destroy(new Error('socket reset'));
    await done;
    expect(response.statusCode).toBe(413);
    expect(response.headers).toEqual({ connection: 'close' });
  });

  it('does not write a second time when the response head is already out', async () => {
    const doubles = handlerDoubles();
    const request = fakeRequest('POST', APPLY_EDITS_PATH);
    const response = recordingResponse(true);
    const done = startHandling(doubles, request, response);
    request.destroy(new Error('socket reset'));
    await done;
    expect(response.statusCode).toBeUndefined();
    expect(response.ended).toBe(false);
  });
});

describe('startInternalEditServer wiring', () => {
  let listening: Server | undefined;

  // Close in a hook rather than at the end of the test: a failing assertion would otherwise skip
  // the close and leave jest hanging on the open handle instead of reporting the failure.
  afterEach(async () => {
    const running = listening;
    listening = undefined;
    if (running) await new Promise<void>((resolve) => running.close(() => resolve()));
  });

  it('logs the bind details and keeps exactly one late-error listener', async () => {
    const logger = fakeLogger();
    const server = await startInternalEditServer({
      hocuspocus: fakeHocuspocus(),
      yjsStateStore: fakeStateStore(),
      live: idleLive(),
      fileTexts: plainTexts,
      projectRooms: { closeProject: async () => 0 },
      regexEngine,
      host: '127.0.0.1',
      port: 0,
      logger: asLogger(logger),
    });
    listening = server;
    expect(logger.info).toHaveBeenCalledWith(
      { port: 0, host: '127.0.0.1', tls: false },
      'Collab internal edit server listening',
    );
    // The start-up 'error' listener that rejects the promise is gone; only the late-error logger
    // remains, so an error after startup is logged instead of crashing the process.
    expect(server.listenerCount('error')).toBe(1);
    const late = new Error('late failure');
    server.emit('error', late);
    expect(logger.error).toHaveBeenCalledWith({ err: late }, 'Collab internal edit server error');
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('routes flush-writebacks to the live Hocuspocus documents, running a pending write-back now', async () => {
    const stored: string[] = [];
    const persistence: Extension = {
      async onStoreDocument({ document }: { document: Y.Doc }) {
        stored.push(document.getText('codemirror').toString());
      },
    };
    const collab = new CollabServer({ port: 0, debounce: 60_000, maxDebounce: 120_000, extensions: [persistence] });
    const editor = await collab.hocuspocus.openDirectConnection(`${PROJECT_ID}/${YJS_STATE_ID}`);
    try {
      await editor.transact((document) => document.getText('codemirror').insert(0, 'typed, not yet written back'));
      const server = await startInternalEditServer({
        hocuspocus: collab.hocuspocus,
        yjsStateStore: fakeStateStore(),
      live: idleLive(),
        fileTexts: plainTexts,
        projectRooms: { closeProject: async () => 0 },
        regexEngine,
        host: '127.0.0.1',
        port: 0,
        logger: silentLogger,
      });
      listening = server;
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;

      const response = await fetch(`http://127.0.0.1:${port}${FLUSH_WRITEBACKS_PATH}`, {
        method: 'POST',
        body: JSON.stringify({ projectId: PROJECT_ID }),
      });

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ flushed: 1 });
      expect(stored).toEqual(['typed, not yet written back']);
    } finally {
      await editor.disconnect();
      await collab.destroy();
    }
  });

  // With mTLS configured the material is loaded eagerly: unusable certificates must fail the start
  // rather than silently bring up a server that accepts anything.
  it('fails fast on unusable TLS material', async () => {
    let started: Promise<Server> | undefined;
    let thrown: unknown;
    try {
      started = startInternalEditServer({
        hocuspocus: fakeHocuspocus(),
        yjsStateStore: fakeStateStore(),
      live: idleLive(),
        fileTexts: plainTexts,
        projectRooms: { closeProject: async () => 0 },
        regexEngine,
        host: '127.0.0.1',
        port: 0,
        logger: silentLogger,
        tls: { cert: Buffer.from('not-a-certificate'), key: Buffer.from('not-a-key'), clientCa: Buffer.from('not-a-ca') },
      });
    } catch (error) {
      thrown = error;
    }
    // Close first: should the material ever stop being loaded eagerly, the assertions below fail
    // instead of hanging the run on the handle this test just leaked.
    if (started) {
      const leaked = await started;
      await new Promise<void>((resolve) => leaked.close(() => resolve()));
    }
    expect(started).toBeUndefined();
    expect((thrown as NodeJS.ErrnoException | undefined)?.code).toBe('ERR_OSSL_PEM_NO_START_LINE');
  });
});

describe('agent endpoints', () => {
  const GRANT_ID = '550e8400-e29b-41d4-a716-446655440061';
  const FILE_ID = '550e8400-e29b-41d4-a716-446655440062';
  const NOW = 1_797_768_000_000;
  const readBody = JSON.stringify({ projectId: PROJECT_ID, yjsStateId: YJS_STATE_ID });
  const touchBody = (deadline: number) => JSON.stringify({ projectId: PROJECT_ID, touch: { grantId: GRANT_ID, fileNodeId: FILE_ID }, deadline });

  it('answers read-versioned with the text and its version', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', READ_VERSIONED_PATH), recordingResponse(), readBody);
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body ?? '')).toEqual({ content: 'live-text', version: NOW });
    expect(doubles.readVersioned).toHaveBeenCalledWith({ projectId: PROJECT_ID, yjsStateId: YJS_STATE_ID });
  });

  it('answers read-versioned with 503 when the text kept changing under the read', async () => {
    const doubles = handlerDoubles();
    doubles.readVersioned = jest.fn(async () => ({ success: false, error: new Error('unavailable') }));
    const response = await handle(doubles, fakeRequest('POST', READ_VERSIONED_PATH), recordingResponse(), readBody);
    expect(response.statusCode).toBe(503);
    expect(response.body).toBe('{"error":"unavailable"}');
  });

  it('refuses a read-versioned body without valid ids', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', READ_VERSIONED_PATH), recordingResponse(), JSON.stringify({ projectId: 'x' }));
    expect(response.statusCode).toBe(400);
    expect(doubles.readVersioned).not.toHaveBeenCalled();
  });

  it('logs and answers 500 when read-versioned throws', async () => {
    const doubles = handlerDoubles();
    doubles.readVersioned = jest.fn(async () => {
      throw new Error('load failed');
    });
    const response = await handle(doubles, fakeRequest('POST', READ_VERSIONED_PATH), recordingResponse(), readBody);
    expect(response.statusCode).toBe(500);
    expect(doubles.logger.error).toHaveBeenCalled();
  });

  it("lists the project's active agents with their files and last request", async () => {
    const doubles = handlerDoubles();
    doubles.listActiveAgents = jest.fn(async () => [{ grantId: GRANT_ID, fileNodeIds: [FILE_ID], lastActivityAt: '2026-12-20T12:00:00.000Z' }]);
    const response = await handle(doubles, fakeRequest('POST', AGENT_ACTIVITY_PATH), recordingResponse(), JSON.stringify({ projectId: PROJECT_ID }));
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body ?? '')).toEqual({
      agents: [{ grantId: GRANT_ID, fileNodeIds: [FILE_ID], lastActivityAt: '2026-12-20T12:00:00.000Z' }],
    });
    expect(doubles.listActiveAgents).toHaveBeenCalledWith({ projectId: PROJECT_ID });
  });

  it('refuses an agent-activity body without a valid project id', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', AGENT_ACTIVITY_PATH), recordingResponse(), JSON.stringify({ projectId: 'p' }));
    expect(response.statusCode).toBe(400);
    expect(doubles.listActiveAgents).not.toHaveBeenCalled();
  });

  it('logs and answers 500 when listing the active agents fails', async () => {
    const doubles = handlerDoubles();
    doubles.listActiveAgents = jest.fn(async () => {
      throw new Error('store down');
    });
    const response = await handle(doubles, fakeRequest('POST', AGENT_ACTIVITY_PATH), recordingResponse(), JSON.stringify({ projectId: PROJECT_ID }));
    expect(response.statusCode).toBe(500);
    expect(doubles.logger.error).toHaveBeenCalled();
  });

  it('logs and answers 500 when a suggestion use case fails', async () => {
    const doubles = handlerDoubles();
    doubles.liveEdits.anchorPlaces.execute = async () => {
      throw new Error('store down');
    };
    const body = JSON.stringify({ projectId: PROJECT_ID, yjsStateId: YJS_STATE_ID, baseVersion: 1, places: [] });
    const response = await handle(doubles, fakeRequest('POST', ANCHOR_PLACES_PATH), recordingResponse(), body);
    expect(response.statusCode).toBe(500);
    expect(doubles.logger.error).toHaveBeenCalled();
  });

  it('passes domain ids to the live use cases', async () => {
    const live = idleLive();
    const server = await startInternalEditServer({
      hocuspocus: fakeHocuspocus(),
      yjsStateStore: fakeStateStore(),
      live,
      fileTexts: plainTexts,
      projectRooms: { closeProject: async () => 0 },
      regexEngine,
      host: '127.0.0.1',
      port: 0,
      logger: silentLogger,
    });
    try {
      const address = server.address() as AddressInfo;
      const base = `http://127.0.0.1:${address.port}`;
      const read = await fetch(`${base}${READ_VERSIONED_PATH}`, { method: 'POST', body: readBody });
      expect(read.status).toBe(200);
      const touched = await fetch(`${base}${AGENT_PRESENCE_PATH}`, { method: 'POST', body: touchBody(Date.now() + 60_000) });
      expect(touched.status).toBe(200);
      const readArgument = live.readVersioned.execute.mock.calls[0]?.[0];
      expect([readArgument?.projectId.value, readArgument?.yjsStateId.value]).toEqual([PROJECT_ID, YJS_STATE_ID]);
      const touchArgument = live.recordAgentFileActivity.execute.mock.calls[0]?.[0];
      expect([touchArgument?.grantId.value, touchArgument?.fileNodeId?.value]).toEqual([GRANT_ID, FILE_ID]);
      const wholeProject = JSON.stringify({ projectId: PROJECT_ID, touch: { grantId: GRANT_ID }, deadline: Date.now() + 60_000 });
      const touchedProject = await fetch(`${base}${AGENT_PRESENCE_PATH}`, { method: 'POST', body: wholeProject });
      expect(touchedProject.status).toBe(200);
      expect(live.recordAgentFileActivity.execute.mock.calls[1]?.[0].fileNodeId).toBeNull();
      const listed = await fetch(`${base}${AGENT_ACTIVITY_PATH}`, { method: 'POST', body: JSON.stringify({ projectId: PROJECT_ID }) });
      expect(await listed.json()).toEqual({
        agents: [{ grantId: GRANT_ID, fileNodeIds: [FILE_ID], lastActivityAt: '2026-12-20T12:00:00.000Z' }],
      });
      expect(live.listActiveAgents.execute.mock.calls[0]?.[0].value).toBe(PROJECT_ID);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
