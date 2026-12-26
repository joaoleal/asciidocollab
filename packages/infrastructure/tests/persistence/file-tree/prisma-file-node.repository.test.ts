import { FileNodeRepository, UserRepository, ProjectRepository, FileNodeType, FilePath, Project } from '@asciidocollab/domain';
import { Prisma, PrismaClient } from '@prisma/client';
import { DatabaseContentionError } from '../../../src/persistence/database-contention';
import { PrismaFileNodeRepository } from '../../../src/persistence/file-tree/prisma-file-node.repository';
import { PrismaUserRepository } from '../../../src/persistence/user/prisma-user.repository';
import { PrismaProjectRepository } from '../../../src/persistence/project/prisma-project.repository';
import { startTestContainer, stopTestContainer, TestContainer } from '../../helpers/prisma-test-container';
import { createTestUser, createTestProject, createTestFileNode } from '../../helpers/test-data';
import { FileConflictError, FileNode, FileNodeId, Timestamps } from '@asciidocollab/domain';

/** Moves files that no test looks at. */
const filesMove = async () => ({ success: true as const, value: undefined });

/** Work that says when it began and lasts until it is told to end. */
function longWork() {
  const began = Promise.withResolvers<string>();
  const end = Promise.withResolvers<void>();
  const work = async (path: FilePath) => {
    began.resolve(path.value);
    await end.promise;
    return 'done';
  };
  return { work, began: began.promise, end: end.resolve };
}

/** Long enough for a statement that does not have to wait. */
const aWhile = () => new Promise((resolve) => setTimeout(resolve, 300));

/** The same folder under another path. */
function folderAt(folder: FileNode, path: string): FileNode {
  return new FileNode(folder.id, folder.projectId, folder.parentId, path.split('/').at(-1)!, folder.type, createPath(path));
}

/** A new file for a folder. */
function nodeIn(folder: FileNode, name: string): FileNode {
  return createTestFileNode(folder.projectId, { parentId: folder.id, name, path: createPath(`${folder.path.value}/${name}`) });
}

describe('PrismaFileNodeRepository', () => {
  let container: TestContainer;
  let client: PrismaClient;
  let repo: FileNodeRepository;
  let userRepo: UserRepository;
  let projectRepo: ProjectRepository;

  beforeAll(async () => {
    container = await startTestContainer();
    client = container.client;
    repo = new PrismaFileNodeRepository(client);
    userRepo = new PrismaUserRepository(client);
    projectRepo = new PrismaProjectRepository(client);
  });

  afterAll(async () => {
    await stopTestContainer(container);
  });

  const takeAway = jest.fn<Promise<void>, [FilePath]>(async () => {});

  beforeEach(async () => {
    takeAway.mockClear();
    await client.document.deleteMany();
    await client.fileNode.deleteMany();
    await client.project.deleteMany();
    await client.user.deleteMany();
  });

  it('should save and find a file node by id', async () => {
    const { project } = await setupProject();
    const node = createTestFileNode(project.id, { type: FileNodeType.create('folder'), path: createPath('/root') });
    await repo.save(node);

    const found = await repo.findById(node.id);
    expect(found).not.toBeNull();
    expect(found!.id.value).toBe(node.id.value);
  });

  it('should return null when finding by non-existent id', async () => {
    const result = await repo.findById(FileNodeId.create('00000000-0000-4000-8000-000000000001'));
    expect(result).toBeNull();
  });

  it('should find nodes by parent id', async () => {
    const { project } = await setupProject();
    const folder = createTestFileNode(project.id, { name: 'folder', type: FileNodeType.create('folder'), path: createPath('/folder') });
    await repo.save(folder);

    const child = createTestFileNode(project.id, { parentId: folder.id, name: 'child.adoc', path: createPath('/folder/child.adoc') });
    await repo.save(child);

    const children = await repo.findByParentId(folder.id);
    expect(children).toHaveLength(1);
    expect(children[0].id.value).toBe(child.id.value);
  });

  it('should find nodes by project id', async () => {
    const { project } = await setupProject();
    const node1 = createTestFileNode(project.id, { type: FileNodeType.create('folder'), path: createPath('/folder1') });
    const node2 = createTestFileNode(project.id, { type: FileNodeType.create('folder'), path: createPath('/folder2') });
    await repo.save(node1);
    await repo.save(node2);

    const nodes = await repo.findByProjectId(project.id);
    expect(nodes).toHaveLength(2);
  });

  it('should move a node to a new parent', async () => {
    const { project } = await setupProject();
    const folder1 = createTestFileNode(project.id, { name: 'folder1', type: FileNodeType.create('folder'), path: createPath('/folder1') });
    const folder2 = createTestFileNode(project.id, { name: 'folder2', type: FileNodeType.create('folder'), path: createPath('/folder2') });
    await repo.save(folder1);
    await repo.save(folder2);

    const child = createTestFileNode(project.id, { parentId: folder1.id, name: 'doc.adoc', path: createPath('/folder1/doc.adoc') });
    await repo.save(child);

    await repo.move(child.id, folder2.id);
    const found = await repo.findById(child.id);
    expect(found).not.toBeNull();
    expect(found!.parentId!.value).toBe(folder2.id.value);
  });

  it('gives everything below a relocated folder its new path, and nothing beside it', async () => {
    const { project } = await setupProject();
    const target = createTestFileNode(project.id, { name: 'to', type: FileNodeType.create('folder'), path: createPath('/to') });
    // `_` and `%` would match other names in a LIKE pattern.
    const folder = createTestFileNode(project.id, { name: 'a_%', type: FileNodeType.create('folder'), path: createPath('/a_%') });
    const inner = createTestFileNode(project.id, { parentId: folder.id, name: 'in', type: FileNodeType.create('folder'), path: createPath('/a_%/in') });
    const file = createTestFileNode(project.id, { parentId: inner.id, name: '\u{1F600}.adoc', path: createPath('/a_%/in/\u{1F600}.adoc') });
    const beside = createTestFileNode(project.id, { parentId: target.id, name: 'a_%.adoc', path: createPath('/a_%.adoc') });
    const alike = createTestFileNode(project.id, { parentId: target.id, name: 'c.adoc', path: createPath('/abc/c.adoc') });
    for (const node of [target, folder, inner, file, beside, alike]) await repo.save(node);
    const other = await setupProject();
    const elsewhere = createTestFileNode(other.project.id, { parentId: target.id, name: 'x.adoc', path: createPath('/a_%/x.adoc') });
    await repo.save(elsewhere);

    const now = new Date();
    await repo.relocate(new FileNode(folder.id, project.id, target.id, '\u{1F680}b', folder.type, createPath('/to/\u{1F680}b'), new Timestamps(folder.createdAt, now)), folder.path, filesMove);

    expect(await repo.findById(folder.id)).toMatchObject({ name: '\u{1F680}b', parentId: target.id });
    const stored = await Promise.all([folder, inner, file, beside, alike, elsewhere].map(({ id }) => repo.findById(id)));
    expect(stored.map((node) => node?.path.value)).toEqual([
      '/to/\u{1F680}b', '/to/\u{1F680}b/in', '/to/\u{1F680}b/in/\u{1F600}.adoc', '/a_%.adoc', '/abc/c.adoc', '/a_%/x.adoc',
    ]);
    expect(stored[2]?.updatedAt).toEqual(now);
  });

  it('relocates a file in a transaction too, which a dropped connection can not leave to finish later', async () => {
    const { project } = await setupProject();
    const folder = createTestFileNode(project.id, { name: 'a', type: FileNodeType.create('folder'), path: createPath('/a') });
    const file = createTestFileNode(project.id, { parentId: folder.id, name: 'x.adoc', path: createPath('/a/x.adoc') });
    for (const node of [folder, file]) await repo.save(node);
    const transaction = jest.spyOn(client, '$transaction');

    await repo.relocate(new FileNode(file.id, project.id, folder.id, 'y.adoc', file.type, createPath('/a/y.adoc')), file.path, filesMove);

    expect(transaction).toHaveBeenCalledTimes(1);
    transaction.mockRestore();
    const stored = await repo.findById(file.id);
    expect(stored?.path.value).toBe('/a/y.adoc');
  });

  it('relocates nothing when one of the new paths is taken', async () => {
    const { project } = await setupProject();
    const folder = createTestFileNode(project.id, { name: 'a', type: FileNodeType.create('folder'), path: createPath('/a') });
    const file = createTestFileNode(project.id, { parentId: folder.id, name: 'x.adoc', path: createPath('/a/x.adoc') });
    const taken = createTestFileNode(project.id, { parentId: folder.id, name: 'x.adoc', path: createPath('/b/x.adoc') });
    for (const node of [folder, file, taken]) await repo.save(node);

    const move = jest.fn(filesMove);
    await expect(repo.relocate(new FileNode(folder.id, project.id, null, 'b', folder.type, createPath('/b')), folder.path, move)).rejects.toThrow();
    expect(move).not.toHaveBeenCalled();

    const stored = await Promise.all([folder, file].map(({ id }) => repo.findById(id)));
    expect(stored.map((node) => node?.path.value)).toEqual(['/a', '/a/x.adoc']);
  });

  it('saves nothing when the files can not go to their new place', async () => {
    const { folder, file } = await setupFolderWithFile();
    const conflict = new FileConflictError('something without a record is there');

    const relocated = await repo.relocate(folderAt(folder, '/b'), folder.path, async () => ({ success: false, error: conflict }));

    expect(relocated).toEqual({ success: false, error: conflict });
    expect(await pathsOf(folder, file)).toEqual(['/a', '/a/x.adoc']);
  });

  it('says that its own new path is taken before any file moves', async () => {
    const { project, folder, file } = await setupFolderWithFile();
    await repo.save(createTestFileNode(project.id, { name: 'b', type: FileNodeType.create('folder'), path: createPath('/b') }));
    const move = jest.fn(filesMove);

    const relocated = await repo.relocate(folderAt(folder, '/b'), folder.path, move);

    expect(relocated).toEqual({ success: false, error: new FileConflictError('File already exists at /b') });
    expect(move).not.toHaveBeenCalled();
    expect(await pathsOf(folder, file)).toEqual(['/a', '/a/x.adoc']);
  });

  it('relocates nothing that is elsewhere, or going into a folder that is elsewhere, by now', async () => {
    const { project, folder, file } = await setupFolderWithFile();
    const target = createTestFileNode(project.id, { name: 'to', type: FileNodeType.create('folder'), path: createPath('/to') });
    await repo.save(target);
    const move = jest.fn(filesMove);
    await repo.relocate(folderAt(folder, '/b'), folder.path, filesMove);
    await repo.relocate(folderAt(target, '/elsewhere'), target.path, filesMove);

    expect(await repo.relocate(folderAt(folder, '/c'), folder.path, move)).toBeNull();
    const intoTarget = new FileNode(file.id, project.id, target.id, 'x.adoc', file.type, createPath('/to/x.adoc'));
    expect(await repo.relocate(intoTarget, createPath('/b/x.adoc'), move)).toBeNull();
    await repo.delete(file.id);
    expect(await repo.relocate(intoTarget, createPath('/b/x.adoc'), move)).toBeNull();

    expect(move).not.toHaveBeenCalled();
    expect(await pathsOf(folder, file)).toEqual(['/b', undefined]);
  });

  describe('work on a file in its place', () => {
    it('is given the path, and its result is passed on', async () => {
      const { file } = await setupFolderWithFile();
      expect(await repo.whileInPlace(file.id, async (path) => path.value)).toEqual({ value: '/a/x.adoc' });
    });

    it('does not run for a node that is gone', async () => {
      const work = jest.fn();
      expect(await repo.whileInPlace(FileNodeId.create('00000000-0000-4000-8000-000000000009'), work)).toBeNull();
      expect(work).not.toHaveBeenCalled();
    });

    it('fails with what the work throws, and lets the file go', async () => {
      const { folder, file } = await setupFolderWithFile();
      await expect(repo.whileInPlace(file.id, async () => { throw new Error('disk full'); })).rejects.toThrow('disk full');
      expect(await repo.relocate(folderAt(folder, '/b'), folder.path, filesMove)).toMatchObject({ success: true });
    });

    it('holds up a rename of the folder above and a deletion until it is over, not another write', async () => {
      const { folder, file } = await setupFolderWithFile();
      const { work, began, end } = longWork();
      const events: string[] = [];
      const working = repo.whileInPlace(file.id, work).then(() => events.push('work'));
      await began;

      const renaming = repo.relocate(folderAt(folder, '/b'), folder.path, async () => { events.push('files move'); return filesMove(); });
      const deleting = repo.delete(file.id).then(() => events.push('deleted'));
      await aWhile();
      expect(events).toEqual([]);
      end();
      await Promise.all([working, renaming, deleting]);

      expect(events.filter((event) => event !== 'work')).toHaveLength(2);
      expect(events).toContain('files move');
    });

    it('waits for a rename, begins with the new path, and leaves the connections free meanwhile', async () => {
      const { folder, file } = await setupFolderWithFile();
      const late = nodeIn(folder, 'late.adoc');
      await repo.save(late);
      const move = Promise.withResolvers<void>();
      const moving = Promise.withResolvers<void>();
      const renaming = repo.relocate(folderAt(folder, '/b'), folder.path, async () => { moving.resolve(); await move.promise; return filesMove(); });
      await moving.promise;
      const paths: string[] = [];
      // More writes than the client has connections.
      const writing = Array.from({ length: 30 }, () => repo.whileInPlace(file.id, async (path) => { paths.push(path.value); }));
      const deleting = Array.from({ length: 30 }, () => repo.delete(late.id));
      await aWhile();

      expect(paths).toEqual([]);
      expect(await userRepo.findAll()).toHaveLength(1);
      move.resolve();
      await Promise.all([renaming, ...writing]);
      await Promise.all(deleting);
      expect(await repo.findById(late.id)).toBeNull();
      expect(paths).toEqual(Array.from({ length: 30 }, () => '/b/x.adoc'));
    });

    it('does not run for a file whose deletion was under way', async () => {
      const { file } = await setupFolderWithFile();
      const work = jest.fn();
      const deleting = Promise.withResolvers<void>();
      const commit = Promise.withResolvers<void>();
      const deletion = client.$transaction(async (transaction) => {
        await transaction.fileNode.delete({ where: { id: file.id.value } });
        deleting.resolve();
        await commit.promise;
      });
      await deleting.promise;
      const writing = repo.whileInPlace(file.id, work);
      await aWhile();
      commit.resolve();
      await deletion;

      expect(await writing).toBeNull();
      expect(work).not.toHaveBeenCalled();
    });
  });

  it('tells which files move, also one that came into the folder while the rename waited', async () => {
    const { project, folder, file } = await setupFolderWithFile();
    const sub = createTestFileNode(project.id, { parentId: folder.id, name: 'sub', type: FileNodeType.create('folder'), path: createPath('/a/sub') });
    // The turn of the project is held on its root folder.
    const root = createTestFileNode(project.id, { name: 'root', type: FileNodeType.create('folder'), path: createPath('/') });
    const late = createTestFileNode(project.id, { parentId: root.id, name: 'late.adoc', path: createPath('/late.adoc') });
    for (const node of [sub, root, late]) await repo.save(node);
    await client.fileNode.update({ where: { id: folder.id.value }, data: { parentId: root.id.value } });
    const moving = Promise.withResolvers<void>();
    const move = Promise.withResolvers<void>();
    const intoFolder = new FileNode(late.id, project.id, folder.id, 'late.adoc', late.type, createPath('/a/late.adoc'));
    const first = repo.relocate(intoFolder, late.path, async () => { moving.resolve(); await move.promise; return filesMove(); });
    await moving.promise;
    const told: string[][] = [];
    const renamed = new FileNode(folder.id, project.id, root.id, 'b', folder.type, createPath('/b'));
    const second = repo.relocate(renamed, folder.path, async (paths) => { told.push(paths.map(({ value }) => value).toSorted()); return filesMove(); });
    await aWhile();
    move.resolve();
    await Promise.all([first, second]);

    expect(told).toEqual([['/b/late.adoc', '/b/x.adoc']]);
    expect(await pathsOf(file, late, sub)).toEqual(['/b/x.adoc', '/b/late.adoc', '/b/sub']);
  });

  describe('adding a node to a folder', () => {
    it('makes it on disk and in the tree', async () => {
      const { folder } = await setupFolderWithFile();
      const node = nodeIn(folder, 'new.adoc');
      expect(await repo.add(node, folder.path, filesMove)).toEqual({ success: true, value: undefined });
      expect(await pathsOf(node)).toEqual(['/a/new.adoc']);
    });

    it('adds nothing when something is there on disk', async () => {
      const { folder } = await setupFolderWithFile();
      const node = nodeIn(folder, 'new.adoc');
      const conflict = new FileConflictError('taken');
      expect(await repo.add(node, folder.path, async () => ({ success: false, error: conflict }))).toEqual({ success: false, error: conflict });
      expect(await pathsOf(node)).toEqual([undefined]);
    });

    it('does nothing when the folder is gone, or the node has none', async () => {
      const { project, folder, file } = await setupFolderWithFile();
      const make = jest.fn(filesMove);
      await repo.deleteWithFiles(folder.id, [folder.id, file.id], takeAway);
      expect(await repo.add(nodeIn(folder, 'new.adoc'), folder.path, make)).toBeNull();
      expect(await repo.add(createTestFileNode(project.id, { type: FileNodeType.create('folder'), path: createPath('/top') }), createPath('/'), make)).toBeNull();
      expect(make).not.toHaveBeenCalled();
    });

    it('lets a deletion of the project wait for it, neither waiting for the other', async () => {
      const { project, folder } = await setupFolderWithFile();
      const { work, began, end } = longWork();
      const adding = repo.add(nodeIn(folder, 'new.adoc'), folder.path, async () => { await work(folder.path); return filesMove(); });
      await began;
      const deleting = projectRepo.delete(project.id);
      await aWhile();
      end();

      expect(await adding).toEqual({ success: true, value: undefined });
      await deleting;
      expect(await repo.findByProjectId(project.id)).toEqual([]);
      expect(await repo.add(nodeIn(folder, 'late.adoc'), folder.path, filesMove)).toBeNull();
    });

    it('waits for a rename of the folder, and then does nothing at the old path', async () => {
      const { folder } = await setupFolderWithFile();
      const moving = Promise.withResolvers<void>();
      const move = Promise.withResolvers<void>();
      const renaming = repo.relocate(folderAt(folder, '/b'), folder.path, async () => { moving.resolve(); await move.promise; return filesMove(); });
      await moving.promise;
      const make = jest.fn(filesMove);
      const adding = repo.add(nodeIn(folder, 'new.adoc'), folder.path, make);
      await aWhile();
      move.resolve();
      await renaming;

      expect(await adding).toBeNull();
      expect(make).not.toHaveBeenCalled();
    });

    it('holds up a rename of the folder until the node is there', async () => {
      const { folder } = await setupFolderWithFile();
      const node = nodeIn(folder, 'new.adoc');
      const { work, began, end } = longWork();
      const adding = repo.add(node, folder.path, async () => { await work(node.path); return filesMove(); });
      await began;
      const moveFiles = jest.fn(filesMove);
      const renaming = repo.relocate(folderAt(folder, '/b'), folder.path, moveFiles);
      await aWhile();
      expect(moveFiles).not.toHaveBeenCalled();
      end();
      await Promise.all([adding, renaming]);

      expect(await pathsOf(node)).toEqual(['/b/new.adoc']);
    });
  });

  it('answers that the database is busy, to be asked again, when it gave no connection in time', async () => {
    const busy = new Prisma.PrismaClientKnownRequestError('Unable to start a transaction in the given time.', { code: 'P2028', clientVersion: 'test' });
    const { file } = await setupFolderWithFile();
    const transaction = jest.spyOn(client, '$transaction').mockRejectedValueOnce(busy);

    await expect(repo.whileInPlace(file.id, async () => undefined)).rejects.toThrow(DatabaseContentionError);
    transaction.mockRestore();
  });

  it('deletes no folder without what is in it, also when that is only being added', async () => {
    const { folder, file } = await setupFolderWithFile();
    const late = nodeIn(folder, 'late.adoc');
    const { work, began, end } = longWork();
    const adding = repo.add(late, folder.path, async () => { await work(late.path); return filesMove(); });
    await began;
    const deleting = repo.deleteWithFiles(folder.id, [file.id, folder.id], takeAway);
    await aWhile();
    end();
    await adding;

    expect(await deleting).toBe(false);
    expect(await pathsOf(folder, file, late)).toEqual(['/a', '/a/x.adoc', '/a/late.adoc']);
    expect(await repo.deleteWithFiles(folder.id, [file.id, late.id, folder.id], takeAway)).toBe(true);
    expect(await pathsOf(folder, file, late)).toEqual([undefined, undefined, undefined]);
  });

  it('deletes nothing of a folder when one of its nodes is being moved out', async () => {
    const { project, folder, file } = await setupFolderWithFile();
    const target = createTestFileNode(project.id, { name: 'kept', type: FileNodeType.create('folder'), path: createPath('/kept') });
    await repo.save(target);
    const moving = Promise.withResolvers<void>();
    const move = Promise.withResolvers<void>();
    const moved = new FileNode(file.id, project.id, target.id, 'x.adoc', file.type, createPath('/kept/x.adoc'));
    const relocating = repo.relocate(moved, file.path, async () => { moving.resolve(); await move.promise; return filesMove(); });
    await moving.promise;
    const deleting = repo.deleteWithFiles(folder.id, [file.id, folder.id], takeAway);
    await aWhile();
    move.resolve();
    await relocating;

    expect(await deleting).toBe(false);
    expect(await pathsOf(folder, file)).toEqual(['/a', '/kept/x.adoc']);
    expect(await repo.deleteWithFiles(FileNodeId.create('00000000-0000-4000-8000-000000000002'), [file.id], takeAway)).toBe(false);
    expect(takeAway).not.toHaveBeenCalled();
  });

  it('relocates nothing that is being deleted, nor into a folder that is', async () => {
    const { project, folder, file } = await setupFolderWithFile();
    const other = createTestFileNode(project.id, { name: 'y', type: FileNodeType.create('folder'), path: createPath('/y') });
    await repo.save(other);
    const { work, began, end } = longWork();
    const deleting = repo.deleteWithFiles(folder.id, [file.id, folder.id], async (path) => { await work(path); });
    await began;
    const move = jest.fn(filesMove);
    const renaming = repo.relocate(folderAt(folder, '/b'), folder.path, move);
    const entering = repo.relocate(new FileNode(other.id, project.id, folder.id, 'y', other.type, createPath('/a/y')), other.path, move);
    await aWhile();
    end();

    expect(await deleting).toBe(true);
    expect(await Promise.all([renaming, entering])).toEqual([null, null]);
    expect(move).not.toHaveBeenCalled();
    expect(await pathsOf(other)).toEqual(['/y']);
  });

  it('relocates what is added to a folder further below while it waits for that', async () => {
    const { project, folder } = await setupFolderWithFile();
    const sub = createTestFileNode(project.id, { parentId: folder.id, name: 'sub', type: FileNodeType.create('folder'), path: createPath('/a/sub') });
    await repo.save(sub);
    const late = nodeIn(sub, 'late.adoc');
    const { work, began, end } = longWork();
    const adding = repo.add(late, sub.path, async () => { await work(late.path); return filesMove(); });
    await began;
    const told: string[][] = [];
    const renaming = repo.relocate(folderAt(folder, '/b'), folder.path, async (paths) => { told.push(paths.map(({ value }) => value).toSorted()); return filesMove(); });
    await aWhile();
    end();
    await Promise.all([adding, renaming]);

    expect(await pathsOf(sub, late)).toEqual(['/b/sub', '/b/sub/late.adoc']);
    expect(told).toEqual([['/b/sub/late.adoc', '/b/x.adoc']]);
  });

  it('is done at once with a folder that keeps its path, which the disk then refuses', async () => {
    const { folder, file } = await setupFolderWithFile();
    const conflict = new FileConflictError('taken');

    const relocated = await repo.relocate(folder, folder.path, async () => ({ success: false, error: conflict }));

    expect(relocated).toEqual({ success: false, error: conflict });
    expect(await pathsOf(folder, file)).toEqual(['/a', '/a/x.adoc']);
  });

  it('refuses to put a folder into itself', async () => {
    const { folder, file } = await setupFolderWithFile();
    const inside = new FileNode(folder.id, folder.projectId, folder.id, 'a', folder.type, createPath('/a/a'));

    await expect(repo.relocate(inside, folder.path, filesMove)).rejects.toThrow('can not go into itself');
    expect(await pathsOf(folder, file)).toEqual(['/a', '/a/x.adoc']);
  });

  it('waits for a change of place no longer than it is told to', async () => {
    const { folder, file } = await setupFolderWithFile();
    const moving = Promise.withResolvers<void>();
    const move = Promise.withResolvers<void>();
    const renaming = repo.relocate(folderAt(folder, '/b'), folder.path, async () => { moving.resolve(); await move.promise; return filesMove(); });
    await moving.promise;
    const work = jest.fn();

    const transaction = jest.spyOn(client, '$transaction');
    await expect(repo.whileInPlace(file.id, work, 100)).rejects.toThrow(DatabaseContentionError);
    // Nor does it wait longer for a connection.
    const longest = transaction.mock.calls.map(([, options]) => (options && 'maxWait' in options ? options.maxWait : undefined));
    expect(Math.max(...longest.map(Number))).toBeLessThanOrEqual(100);
    transaction.mockRestore();
    move.resolve();
    await renaming;
    expect(work).not.toHaveBeenCalled();
  });

  it('relocates a file while the main file of the project is deleted, neither waiting for the other', async () => {
    for (let round = 0; round < 20; round += 1) {
      const { project, folder, file } = await setupFolderWithFile();
      await client.project.update({ where: { id: project.id.value }, data: { mainFileNodeId: file.id.value } });

      const [relocated, deleted] = await Promise.allSettled([repo.relocate(folderAt(folder, '/b'), folder.path, filesMove), repo.delete(file.id)]);

      expect([relocated.status, deleted.status]).toEqual(['fulfilled', 'fulfilled']);
      await client.project.deleteMany();
      await client.user.deleteMany();
    }
  });

  it('should delete a file node', async () => {
    const { project } = await setupProject();
    const folder = createTestFileNode(project.id, { type: FileNodeType.create('folder'), name: 'todelete', path: createPath('/todelete') });
    await repo.save(folder);
    await repo.delete(folder.id);
    const found = await repo.findById(folder.id);
    expect(found).toBeNull();
  });

  it('deletes exactly the named nodes at once, parents and children alike', async () => {
    const { project } = await setupProject();
    const folder = createTestFileNode(project.id, { type: FileNodeType.create('folder'), name: 'gone', path: createPath('/gone') });
    const child = createTestFileNode(project.id, { parentId: folder.id, name: 'a.adoc', path: createPath('/gone/a.adoc') });
    const other = createTestFileNode(project.id, { type: FileNodeType.create('folder'), name: 'kept', path: createPath('/kept') });
    for (const node of [folder, child, other]) await repo.save(node);

    const ids = [child.id, folder.id, FileNodeId.create('00000000-0000-4000-8000-000000000002')];
    expect(await repo.deleteWithFiles(folder.id, ids, takeAway)).toBe(true);
    expect(await repo.deleteWithFiles(other.id, [], takeAway)).toBe(false);
    expect(takeAway.mock.calls).toEqual([[folder.path]]);

    const left = await repo.findByProjectId(project.id);
    expect(left.map((node) => node.id.value)).toEqual([other.id.value]);
  });

  it('deletes a folder with a file whose stored path is not below it', async () => {
    const { project, folder } = await setupFolderWithFile();
    const stray = createTestFileNode(project.id, { parentId: folder.id, name: 's.adoc', path: createPath('/old/s.adoc') });
    await repo.save(stray);
    const nodes = await repo.findByProjectId(project.id);

    expect(await repo.deleteWithFiles(folder.id, nodes.map(({ id }) => id), takeAway)).toBe(true);

    expect(await repo.findByProjectId(project.id)).toEqual([]);
  });

  it('keeps a folder whose directory can not be taken away', async () => {
    const { folder, file } = await setupFolderWithFile();
    takeAway.mockRejectedValueOnce(new Error('disk'));

    await expect(repo.deleteWithFiles(folder.id, [file.id, folder.id], takeAway)).rejects.toThrow('disk');

    expect(await pathsOf(folder, file)).toEqual(['/a', '/a/x.adoc']);
  });

  it('should handle delete of non-existent node', async () => {
    const id = FileNodeId.create('00000000-0000-4000-8000-000000000002');
    await expect(repo.delete(id)).resolves.not.toThrow();
  });

  /** A folder `/a` with a file `x.adoc` in it. */
  async function setupFolderWithFile() {
    const { project } = await setupProject();
    const folder = createTestFileNode(project.id, { name: 'a', type: FileNodeType.create('folder'), path: createPath('/a') });
    const file = createTestFileNode(project.id, { parentId: folder.id, name: 'x.adoc', path: createPath('/a/x.adoc') });
    for (const node of [folder, file]) await repo.save(node);
    return { project, folder, file };
  }

  /** Where the nodes are now. */
  async function pathsOf(...nodes: FileNode[]): Promise<(string | undefined)[]> {
    const stored = await Promise.all(nodes.map(({ id }) => repo.findById(id)));
    return stored.map((node) => node?.path.value);
  }

  async function setupProject(): Promise<{ project: Project }> {
    const owner = createTestUser();
    await userRepo.save(owner);
    const project = createTestProject();
    await projectRepo.save(project);
    return { project };
  }
});

function createPath(value: string): FilePath {
  return FilePath.create(value);
}
