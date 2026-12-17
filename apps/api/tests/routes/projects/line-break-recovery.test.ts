import Fastify, { type FastifyInstance } from 'fastify';
import {
  Document,
  DocumentId,
  ContentId,
  FileNode,
  FileNodeId,
  FileNodeType,
  FilePath,
  MimeType,
  ProjectId,
  YjsStateId,
  type LineBreakRecovery,
} from '@asciidocollab/domain';
import { lineBreakRecoveryRoutes } from '../../../src/routes/projects/line-break-recovery';
import { decorateApp } from '../../helpers/decorate-app';
import { gitActivity } from '../../helpers/git-activity';

jest.mock('../../../src/plugins/require-auth', () => ({
  requireAuth: jest.fn((_request: unknown, _rep: unknown, done: () => void) => done()),
  getAuthenticatedUserId: jest.fn(() => '550e8400-e29b-41d4-a716-446655440001'),
}));

const PROJECT_ID = '550e8400-e29b-41d4-a716-446655440002';
const FILE_ID = '550e8400-e29b-41d4-a716-446655440003';
const ROOT_ID = '550e8400-e29b-41d4-a716-446655440004';
const STATE_ID = '550e8400-e29b-41d4-a716-446655440005';
const MISSING_FILE_ID = '550e8400-e29b-41d4-a716-446655440006';

const FILE = new FileNode(
  FileNodeId.create(FILE_ID), ProjectId.create(PROJECT_ID), FileNodeId.create(ROOT_ID), 'guide.adoc', FileNodeType.create('file'), FilePath.create('/guide.adoc'),
);
const DOCUMENT = new Document(
  DocumentId.create('550e8400-e29b-41d4-a716-446655440007'),
  FileNodeId.create(FILE_ID),
  ContentId.create('550e8400-e29b-41d4-a716-446655440008'),
  YjsStateId.create(STATE_ID),
  MimeType.create('text/asciidoc'),
);

const COPY: LineBreakRecovery = {
  verdict: 'may-be-affected',
  recordedAt: new Date('2026-12-17T10:00:00.000Z'),
  asSaved: 'saved\n',
  firstOpened: 'first\n',
  repaired: null,
  replaced: null,
  reviewedAt: null,
};

interface ServerOptions {
  role?: string | null;
  copy?: LineBreakRecovery | null;
  live?: string;
}

async function buildServer(options: ServerOptions = {}) {
  const { role = 'editor', copy = COPY } = options;
  let kept = copy;
  let live = options.live ?? 'current\r\n';
  const app = Fastify();
  decorateApp(app, 'repos', {
    ...gitActivity(),
    projectMember: { findByCompositeKey: jest.fn(async () => (role === null ? null : { role: { value: role } })) },
    fileNode: { findById: jest.fn(async (id: FileNodeId) => (id.value === FILE_ID ? FILE : null)) },
    document: {
      findByFileNodeId: jest.fn(async (id: FileNodeId) => (id.value === FILE_ID ? DOCUMENT : null)),
      findByYjsStateId: jest.fn(async () => DOCUMENT),
    },
    auditLog: { save: jest.fn() },
  });
  decorateApp(app, 'stores', {
    lineBreakRecoveryStore: {
      load: jest.fn(async () => kept),
      save: jest.fn(async (_project: ProjectId, _state: YjsStateId, recovery: LineBreakRecovery) => { kept = recovery; }),
      list: jest.fn(async () => (kept ? [{ yjsStateId: YjsStateId.create(STATE_ID), recovery: kept }] : [])),
    },
    collaborativeContentEditor: {
      readContent: jest.fn(async () => ({ success: true, value: live })),
      replaceContent: jest.fn(async (_project: ProjectId, _state: YjsStateId, target: string) => {
        live = target;
        return { success: true, value: undefined };
      }),
    },
  });
  await app.register(lineBreakRecoveryRoutes);
  await app.ready();
  return { app, kept: () => kept, live: () => live };
}

function restore(target: FastifyInstance, payload: object, fileId = FILE_ID) {
  return target.inject({ method: 'POST', url: `/projects/${PROJECT_ID}/files/${fileId}/line-break-recovery/restore`, payload });
}

async function reviewStatus(target: FastifyInstance, fileId = FILE_ID): Promise<number> {
  const response = await target.inject({ method: 'POST', url: `/projects/${PROJECT_ID}/files/${fileId}/line-break-recovery/reviewed` });
  return response.statusCode;
}

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe('GET /projects/:projectId/line-break-recoveries', () => {
  it('200 — lists the files still to look at', async () => {
    const server = await buildServer({ role: 'viewer' });
    app = server.app;
    const response = await app.inject({ method: 'GET', url: `/projects/${PROJECT_ID}/line-break-recoveries` });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      data: [{ fileNodeId: FILE_ID, path: '/guide.adoc', verdict: 'may-be-affected', recordedAt: '2026-12-17T10:00:00.000Z' }],
    });
  });

  it('403 — refuses a non-member', async () => {
    const server = await buildServer({ role: null });
    app = server.app;
    const response = await app.inject({ method: 'GET', url: `/projects/${PROJECT_ID}/line-break-recoveries` });
    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('FORBIDDEN');
  });

  it('400 — refuses a project id that is not one', async () => {
    const server = await buildServer();
    app = server.app;
    const response = await app.inject({ method: 'GET', url: '/projects/not-an-id/line-break-recoveries' });
    expect(response.statusCode).toBe(400);
  });
});

describe('GET /projects/:projectId/files/:fileNodeId/line-break-recovery', () => {
  it('200 — gives a member the kept copy', async () => {
    const server = await buildServer({ role: 'viewer' });
    app = server.app;
    const response = await app.inject({ method: 'GET', url: `/projects/${PROJECT_ID}/files/${FILE_ID}/line-break-recovery` });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      data: {
        verdict: 'may-be-affected',
        recordedAt: '2026-12-17T10:00:00.000Z',
        asSaved: 'saved\n',
        firstOpened: 'first\n',
        repaired: null,
        replaced: null,
        reviewedAt: null,
      },
    });
  });

  it('403 — refuses a non-member', async () => {
    const server = await buildServer({ role: null });
    app = server.app;
    const response = await app.inject({ method: 'GET', url: `/projects/${PROJECT_ID}/files/${FILE_ID}/line-break-recovery` });
    expect(response.statusCode).toBe(403);
  });

  it('404 — for a file that does not exist', async () => {
    const server = await buildServer();
    app = server.app;
    const response = await app.inject({ method: 'GET', url: `/projects/${PROJECT_ID}/files/${MISSING_FILE_ID}/line-break-recovery` });
    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('NOT_FOUND');
  });

  it('404 — for a file that was never corrected', async () => {
    const server = await buildServer({ copy: null });
    app = server.app;
    const response = await app.inject({ method: 'GET', url: `/projects/${PROJECT_ID}/files/${FILE_ID}/line-break-recovery` });
    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('NO_LINE_BREAK_RECOVERY');
  });
});

describe('POST /projects/:projectId/files/:fileNodeId/line-break-recovery/restore', () => {
  it('204 — puts the chosen text in, keeping the replaced one', async () => {
    const server = await buildServer();
    app = server.app;
    const response = await restore(app, { text: 'first\n', shownCurrent: 'current\n' });
    expect(response.statusCode).toBe(204);
    expect(server.live()).toBe('first\n');
    expect(server.kept()?.replaced).toBe('current\n');
  });

  it('409 — refuses when the file changed after the comparison was shown', async () => {
    const server = await buildServer();
    app = server.app;
    const response = await restore(app, { text: 'first\n', shownCurrent: 'older\n' });
    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('CONTENT_CHANGED');
    expect(server.live()).toBe('current\r\n');
  });

  it('403 — refuses a viewer', async () => {
    const server = await buildServer({ role: 'viewer' });
    app = server.app;
    const response = await restore(app, { text: 'first\n', shownCurrent: 'current\n' });
    expect(response.statusCode).toBe(403);
    expect(server.live()).toBe('current\r\n');
  });

  it('403 — refuses a non-member before anything else', async () => {
    const server = await buildServer({ role: null });
    app = server.app;
    const response = await restore(app, { text: 'first\n', shownCurrent: 'current\n' });
    expect(response.statusCode).toBe(403);
  });

  it('404 — for a file that does not exist', async () => {
    const server = await buildServer();
    app = server.app;
    const response = await restore(app, { text: 'first\n', shownCurrent: 'current\n' }, MISSING_FILE_ID);
    expect(response.statusCode).toBe(404);
  });

  it('400 — refuses a body without the text that was shown', async () => {
    const server = await buildServer();
    app = server.app;
    const response = await restore(app, { text: 'first\n' });
    expect(response.statusCode).toBe(400);
  });
});

describe('POST /projects/:projectId/files/:fileNodeId/line-break-recovery/reviewed', () => {
  it('204 — the file is no longer listed', async () => {
    const server = await buildServer();
    app = server.app;
    expect(await reviewStatus(app)).toBe(204);
    expect(server.kept()?.reviewedAt).toBeInstanceOf(Date);
    const listed = await app.inject({ method: 'GET', url: `/projects/${PROJECT_ID}/line-break-recoveries` });
    expect(listed.json()).toEqual({ data: [] });
  });

  it('403 — refuses a viewer', async () => {
    const server = await buildServer({ role: 'viewer' });
    app = server.app;
    expect(await reviewStatus(app)).toBe(403);
  });

  it('404 — for a file that does not exist', async () => {
    const server = await buildServer();
    app = server.app;
    expect(await reviewStatus(app, MISSING_FILE_ID)).toBe(404);
  });
});
