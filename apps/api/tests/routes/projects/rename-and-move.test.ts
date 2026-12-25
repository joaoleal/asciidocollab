import { mkdtempSync, readFileSync } from 'node:fs';
import { readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FilePath, ProjectId } from '@asciidocollab/domain';
import type { FileTreeEventDto } from '@asciidocollab/shared';
import { startTestContainer, stopTestContainer } from '@asciidocollab/testing';
import { buildServer } from '../../../src/index';
import { registerRoute } from '../../../src/routes/auth/register';
import { loginRoute } from '../../../src/routes/auth/login';
import { projectRoutes } from '../../../src/routes/projects';
import { fileTreeRoutes } from '../../../src/routes/projects/file-tree';
import { requireAuth } from '../../../src/plugins/require-auth';
import { setupTestEnvironment } from '../../helpers/test-environment';

/**
 * One request that gives a node another name and another folder, against the real database and disk: it does
 * both or neither, and the two must never tell different stories.
 */
const PASSWORD = 'ValidP@ssw0rd123!';

describe('a rename and a move in one request', () => {
  let app: Awaited<ReturnType<typeof buildServer>>;
  let testContext: Awaited<ReturnType<typeof startTestContainer>>;
  let storageRoot: string;
  let cookie: string;
  let projectId: string;
  let rootId: string;
  let events: FileTreeEventDto[];
  let unsubscribe: () => void;
  /** Node ids by the path the node was created at. */
  let ids: Record<string, string>;

  beforeAll(async () => {
    setupTestEnvironment();
    storageRoot = mkdtempSync(path.join(tmpdir(), 'rename-and-move-'));
    process.env.ASCIIDOCOLLAB_STORAGE_PATH = storageRoot;
    testContext = await startTestContainer();
    app = await buildServer({ prisma: testContext.client });
    await app.register(registerRoute);
    await app.register(loginRoute);
    await app.register(async (scopedApp) => {
      scopedApp.addHook('preHandler', requireAuth);
      await scopedApp.register(projectRoutes);
      await scopedApp.register(fileTreeRoutes);
    });
    await app.ready();
    const email = 'rename-and-move@example.com';
    await app.inject({ method: 'POST', url: '/auth/register', payload: { email, password: PASSWORD, displayName: 'Writer' } });
    const login = await app.inject({ method: 'POST', url: '/auth/login', payload: { email, password: PASSWORD } });
    const header = login.headers['set-cookie'];
    if (typeof header !== 'string') throw new Error('The login issued no session cookie');
    cookie = header;
  });

  afterAll(async () => {
    await app.close();
    await stopTestContainer(testContext);
    await rm(storageRoot, { recursive: true, force: true });
  });

  beforeEach(async () => {
    const project = await app.inject({ method: 'POST', url: '/api/projects', headers: { cookie }, payload: { name: 'Handbook', description: '', tags: [] } });
    ({ id: projectId, rootFolderId: rootId } = project.json().data);
    ids = { '/': rootId };
    await add('folder', '/', 'docs');
    await add('folder', '/docs', 'inner');
    await add('folder', '/', 'target');
    await add('file', '/docs', 'a.adoc', '= A\n');
    await add('file', '/docs/inner', 'deep.adoc', '= Deep\n');
    await add('file', '/target', 'taken.adoc', '= Taken\n');
    await add('file', '/', 'book.adoc', 'include::docs/a.adoc[]\n\ninclude::docs/inner/deep.adoc[]\n');
    events = [];
    unsubscribe = app.fileTreeEventBus.subscribe(projectId, (event) => {
      if (event.type === 'moved' || event.type === 'renamed') events.push(event);
    });
  });

  afterEach(() => unsubscribe());

  async function add(type: 'file' | 'folder', parent: string, name: string, content?: string): Promise<void> {
    const nodePath = `${parent === '/' ? '' : parent}/${name}`;
    const response = await app.inject({
      method: 'POST',
      url: `/projects/${projectId}/files`,
      headers: { cookie },
      payload: { type, parentId: ids[parent], name, ...(type === 'file' && { mimeType: 'text/asciidoc' }) },
    });
    expect(response.statusCode).toBe(201);
    ids[nodePath] = response.json().fileNodeId;
    if (content === undefined) return;
    // No collaboration server runs here, so the files are plain ones that are read and rewritten on disk.
    await testContext.client.document.deleteMany({ where: { fileNodeId: ids[nodePath] } });
    await app.stores.fileStore.write(ProjectId.create(projectId), FilePath.create(nodePath), Buffer.from(content));
  }

  function patch(node: string, payload: { name?: string; parentId?: string }) {
    return app.inject({ method: 'PATCH', url: `/projects/${projectId}/files/${ids[node]}`, headers: { cookie }, payload });
  }

  /** Every node's path in the database, and every one on disk. */
  async function places(): Promise<{ database: string[]; disk: string[] }> {
    const nodes = await testContext.client.fileNode.findMany({ where: { projectId, NOT: { path: '/' } } });
    for (const { name, path: nodePath, parentId } of nodes) {
      const parent = nodes.find(({ id }) => id === parentId)?.path ?? '';
      expect(nodePath).toBe(`${parent}/${name}`);
    }
    const entries = await readdir(path.join(storageRoot, projectId), { recursive: true });
    return { database: nodes.map((node) => node.path).toSorted(), disk: entries.map((entry) => `/${entry}`).toSorted() };
  }

  async function audited() {
    const entries = await testContext.client.auditLog.findMany({ where: { projectId, action: { in: ['file.moved', 'file.renamed'] } } });
    return entries.map(({ action, metadata }) => ({ action, metadata }));
  }

  it('gives a file both, with one event, one audit entry and its references rewritten', async () => {
    const response = await patch('/docs/a.adoc', { name: 'b.adoc', parentId: ids['/target'] });
    expect(response.statusCode).toBe(204);
    const { database, disk } = await places();
    expect(disk).toEqual(database);
    expect(database).toEqual(['/book.adoc', '/docs', '/docs/inner', '/docs/inner/deep.adoc', '/target', '/target/b.adoc', '/target/taken.adoc']);
    expect(events).toEqual([{ type: 'moved', fileNodeId: ids['/docs/a.adoc'], nodeType: 'file', name: 'b.adoc', path: '/target/b.adoc', parentId: ids['/target'] }]);
    expect(await audited()).toEqual([{ action: 'file.moved', metadata: expect.objectContaining({ from: '/docs/a.adoc', to: '/target/b.adoc' }) }]);
    expect(readFileSync(path.join(storageRoot, projectId, 'book.adoc'), 'utf8')).toBe('include::target/b.adoc[]\n\ninclude::docs/inner/deep.adoc[]\n');
  });

  it('gives a folder both, with everything in it', async () => {
    const response = await patch('/docs', { name: 'parts', parentId: ids['/target'] });
    expect(response.statusCode).toBe(204);
    const { database, disk } = await places();
    expect(disk).toEqual(database);
    expect(database).toEqual(['/book.adoc', '/target', '/target/parts', '/target/parts/a.adoc', '/target/parts/inner', '/target/parts/inner/deep.adoc', '/target/taken.adoc']);
    expect(readFileSync(path.join(storageRoot, projectId, 'book.adoc'), 'utf8')).toBe('include::target/parts/a.adoc[]\n\ninclude::target/parts/inner/deep.adoc[]\n');
  });

  it('renames a node whose folder is the one it is in', async () => {
    const response = await patch('/docs/a.adoc', { name: 'b.adoc', parentId: ids['/docs'] });
    expect(response.statusCode).toBe(204);
    const { database, disk } = await places();
    expect(disk).toEqual(database);
    expect(database).toContain('/docs/b.adoc');
  });

  it('moves a node that is given the name it has', async () => {
    const response = await patch('/docs/a.adoc', { name: 'a.adoc', parentId: ids['/target'] });
    expect(response.statusCode).toBe(204);
    const { database, disk } = await places();
    expect(disk).toEqual(database);
    expect(database).toContain('/target/a.adoc');
  });

  it.each([
    ['the name is taken in the target folder', '/docs/a.adoc', 'taken.adoc', '/target', 409],
    ['a folder’s name is taken in the target folder', '/docs', 'taken.adoc', '/target', 409],
    ['the target folder does not exist', '/docs/a.adoc', 'b.adoc', '550e8400-e29b-41d4-a716-446655440099', 404],
    ['the target is a file', '/docs/a.adoc', 'b.adoc', '/target/taken.adoc', 404],
    ['the name is one no file may have', '/docs/a.adoc', 'CON.adoc', '/target', 400],
  ])('changes nothing when %s', async (_reason, node, name, target, status) => {
    const before = await places();
    const response = await patch(node, { name, parentId: ids[target] ?? target });
    expect(response.statusCode).toBe(status);
    expect(await places()).toEqual(before);
    expect(events).toEqual([]);
    expect(await audited()).toEqual([]);
  });

  it.each([['itself', '/docs'], ['a folder inside it', '/docs/inner']])('changes nothing when a folder is to go into %s, answered as a move alone is', async (_where, target) => {
    const before = await places();
    const moved = await patch('/docs', { parentId: ids[target] });
    const both = await patch('/docs', { name: 'other', parentId: ids[target] });
    expect(both.statusCode).toBeGreaterThanOrEqual(400);
    expect(both.statusCode).toBe(moved.statusCode);
    expect(await places()).toEqual(before);
    expect(events).toEqual([]);
    expect(await audited()).toEqual([]);
  });

  it.each<[string, { name?: string; parentId?: string }]>([
    ['a rename and a move', { name: 'parts', parentId: '/target' }],
    ['a rename', { name: 'parts' }],
    ['a move', { parentId: '/target' }],
  ])('leaves disk and database as they were when the database refuses the path of a file in the folder: %s', async (_what, { name, parentId }) => {
    const [folder, base] = [parentId ?? '', name ?? 'docs'];
    // A row without a file, so that only the database knows the path is taken.
    await testContext.client.fileNode.create({ data: { projectId, parentId: rootId, name: 'left over', type: 'FILE', path: `${folder}/${base}/inner/deep.adoc` } });
    // The time of change is among the columns, so not even that may move.
    const rows = () => testContext.client.fileNode.findMany({ where: { projectId }, orderBy: { id: 'asc' } });
    const disk = () => readdir(path.join(storageRoot, projectId), { recursive: true });
    const before = { rows: await rows(), disk: await disk() };
    const response = await patch('/docs', { ...(name !== undefined && { name }), ...(parentId !== undefined && { parentId: ids[parentId] }) });
    expect(response.statusCode).toBe(500);
    expect(await rows()).toEqual(before.rows);
    expect(new Set(await disk())).toEqual(new Set(before.disk));
    expect(events).toEqual([]);
  });
});
