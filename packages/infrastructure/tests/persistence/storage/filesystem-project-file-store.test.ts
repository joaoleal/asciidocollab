import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import * as fsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FilesystemProjectFileStore } from '../../../src/persistence/storage/filesystem-project-file-store';
import { FileNodeId, ProjectId } from '@asciidocollab/domain';
import { FilePath } from '@asciidocollab/domain';
import { FileConflictError } from '@asciidocollab/domain';

// The fs/promises module is mocked so a single write can be made to fail partway. Every export
// defaults to the real implementation via requireActual — only `writeFile` is a jest.fn wrapping
// the real one, and a per-test mockImplementationOnce reproduces a partial-then-failing write.
jest.mock('node:fs/promises', () => {
  const actual = jest.requireActual('node:fs/promises');
  return { __esModule: true, ...actual, writeFile: jest.fn(actual.writeFile) };
});

describe('FilesystemProjectFileStore', () => {
  let storageRoot: string;
  let store: FilesystemProjectFileStore;
  const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440001');
  const filePath = FilePath.create('/hello.txt');
  const content = Buffer.from('Hello, world!');

  beforeEach(async () => {
    storageRoot = await mkdtemp(path.join(tmpdir(), 'asciidocollab-test-'));
    store = new FilesystemProjectFileStore(storageRoot);
  });

  afterEach(async () => {
    await rm(storageRoot, { recursive: true, force: true });
  });

  describe('read/write roundtrip', () => {
    it('reads back the same bytes after write', async () => {
      await store.write(projectId, filePath, content);
      const result = await store.read(projectId, filePath);
      expect(result).toEqual(content);
    });

    it('returns null when file does not exist', async () => {
      const result = await store.read(projectId, filePath);
      expect(result).toBeNull();
    });

    it('returns null when a folder on the way is a file', async () => {
      await store.write(projectId, FilePath.create('/drafts'), content);
      expect(await store.read(projectId, FilePath.create('/drafts/old/a.adoc'))).toBeNull();
      expect(await store.readStream(projectId, FilePath.create('/drafts/old/a.adoc'))).toBeNull();
    });
  });

  describe('write (atomic overwrite)', () => {
    it('overwrites existing file atomically', async () => {
      await store.write(projectId, filePath, Buffer.from('old'));
      await store.write(projectId, filePath, Buffer.from('new'));
      const result = await store.read(projectId, filePath);
      expect(result?.toString()).toBe('new');
    });

    it('creates intermediate directories', async () => {
      const nestedPath = FilePath.create('/a/b/c/file.txt');
      await store.write(projectId, nestedPath, content);
      const result = await store.read(projectId, nestedPath);
      expect(result).toEqual(content);
    });

    it('leaves no .tmp orphan when writeFile fails partway, and does not touch the final path', async () => {
      // Materialise the project directory so we can read it back after the failed write.
      await store.createDirectory(projectId, FilePath.create('/'));
      const projectDirectory = path.join(storageRoot, projectId.value);

      // Reproduce a partial write that then fails (disk full / quota / I/O error): create the temp
      // file on disk via a DIFFERENT fs call, then throw. If cleanup only wrapped the rename, this
      // unique-suffix temp would be left behind forever. mockImplementationOnce reverts writeFile to
      // the real implementation afterwards, so the rest of the suite is unaffected.
      const failingWrite = jest.mocked(fsPromises.writeFile);
      failingWrite.mockImplementationOnce(async (target) => {
        await fsPromises.appendFile(target, Buffer.from('partial bytes'));
        throw Object.assign(new Error('simulated disk full'), { code: 'ENOSPC' });
      });

      await expect(store.write(projectId, filePath, content)).rejects.toMatchObject({ code: 'ENOSPC' });

      // No `.tmp` orphan is left in the target directory...
      const entries = await fsPromises.readdir(projectDirectory);
      const orphans = entries.filter((entry) => entry.endsWith('.tmp'));
      expect(orphans).toEqual([]);
      // ...and the final path was never created.
      expect(await store.read(projectId, filePath)).toBeNull();
    });
  });

  /** Lists the project's folder. */
  async function projectEntries(): Promise<string[]> {
    return fsPromises.readdir(path.join(storageRoot, projectId.value));
  }

  /** Reads the file's bytes as text. */
  async function text(): Promise<string | undefined> {
    const bytes = await store.read(projectId, filePath);
    return bytes?.toString();
  }

  describe('stage', () => {
    it('writes the bytes beside the file and leaves the file as it was until they are placed', async () => {
      await store.write(projectId, filePath, Buffer.from('old'));
      const staged = await store.stage(projectId, filePath, Buffer.from('new'));
      expect(await text()).toBe('old');

      const placed = await staged.place();
      expect(await text()).toBe('new');
      await placed.keep();
      expect(await projectEntries()).toEqual(['hello.txt']);
    });

    it('keeps the old bytes, until they are dropped, under a name git never tracks, so a leftover is never committed', async () => {
      await store.write(projectId, filePath, Buffer.from('old'));
      const staged = await store.stage(projectId, filePath, Buffer.from('new'));
      await staged.place();

      const entries = await projectEntries();
      const leftovers = entries.filter((name) => name !== 'hello.txt');
      expect(leftovers).toHaveLength(1);
      expect(leftovers[0]).toMatch(/^hello\.txt\..+\.tmp$/);
    });

    it('puts the old bytes back on an undo, leaving nothing else behind', async () => {
      await store.write(projectId, filePath, Buffer.from('old'));
      const staged = await store.stage(projectId, filePath, Buffer.from('new'));
      const placed = await staged.place();

      await placed.undo();
      expect(await text()).toBe('old');
      expect(await projectEntries()).toEqual(['hello.txt']);
    });

    it('removes a file that was not there before on an undo', async () => {
      const staged = await store.stage(projectId, filePath, Buffer.from('new'));
      const placed = await staged.place();

      await placed.undo();
      expect(await store.read(projectId, filePath)).toBeNull();
      expect(await projectEntries()).toEqual([]);
    });

    it('discards the staged bytes without touching the file', async () => {
      await store.write(projectId, filePath, Buffer.from('old'));
      const staged = await store.stage(projectId, filePath, Buffer.from('new'));

      await staged.discard();
      expect(await text()).toBe('old');
      expect(await projectEntries()).toEqual(['hello.txt']);
    });

    it('leaves nothing staged behind when writing the bytes fails partway', async () => {
      await store.write(projectId, filePath, Buffer.from('old'));
      jest.mocked(fsPromises.writeFile).mockImplementationOnce(async (target) => {
        await fsPromises.appendFile(target, Buffer.from('partial bytes'));
        throw Object.assign(new Error('simulated disk full'), { code: 'ENOSPC' });
      });

      await expect(store.stage(projectId, filePath, Buffer.from('new'))).rejects.toMatchObject({ code: 'ENOSPC' });
      expect(await text()).toBe('old');
      expect(await projectEntries()).toEqual(['hello.txt']);
    });

    it('refuses a path outside the project before writing anything', async () => {
      await expect(store.stage(projectId, FilePath.create('/.git/config'), Buffer.from('new'))).rejects.toThrow('Path traversal detected');
    });
  });

  describe('createExclusive', () => {
    it('creates file when path is free', async () => {
      const result = await store.createExclusive(projectId, filePath, content);
      expect(result.success).toBe(true);
      expect(await store.read(projectId, filePath)).toEqual(content);
    });

    it('returns FileConflictError when file already exists', async () => {
      await store.createExclusive(projectId, filePath, content);
      const result = await store.createExclusive(projectId, filePath, Buffer.from('other'));
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toBeInstanceOf(FileConflictError);
      }
    });
  });

  describe('move', () => {
    it('moves file to new path', async () => {
      await store.write(projectId, filePath, content);
      const newPath = FilePath.create('/moved.txt');
      const result = await store.move(projectId, filePath, newPath);
      expect(result.success).toBe(true);
      expect(await store.read(projectId, filePath)).toBeNull();
      expect(await store.read(projectId, newPath)).toEqual(content);
    });

    it('returns FileConflictError when destination exists', async () => {
      const newPath = FilePath.create('/other.txt');
      await store.write(projectId, filePath, content);
      await store.write(projectId, newPath, Buffer.from('existing'));
      const result = await store.move(projectId, filePath, newPath);
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toBeInstanceOf(FileConflictError);
      }
    });
  });

  describe('createDirectory', () => {
    it('creates directory structure', async () => {
      const directoryPath = FilePath.create('/mydir');
      await store.createDirectory(projectId, directoryPath);
      const filePath2 = FilePath.create('/mydir/file.txt');
      await store.write(projectId, filePath2, content);
      expect(await store.read(projectId, filePath2)).toEqual(content);
    });

    it('is a no-op when directory already exists', async () => {
      const directoryPath = FilePath.create('/existing');
      await store.createDirectory(projectId, directoryPath);
      await expect(store.createDirectory(projectId, directoryPath)).resolves.not.toThrow();
    });
  });

  describe('removeProject', () => {
    it('removes all files for a project', async () => {
      const path2 = FilePath.create('/other.txt');
      await store.write(projectId, filePath, content);
      await store.write(projectId, path2, Buffer.from('other'));
      await store.removeProject(projectId);
      expect(await store.read(projectId, filePath)).toBeNull();
      expect(await store.read(projectId, path2)).toBeNull();
    });
  });

  describe('path traversal protection', () => {
    it('rejects path traversal in FilePath', () => {
      expect(() => FilePath.create('/../etc/passwd')).toThrow();
    });

    it('resolves only within project dir', async () => {
      // This verifies the infrastructure resolveSafe rejects even if FilePath somehow
      // allowed it — in practice FilePath already blocks ../ sequences
      await expect(store.read(projectId, FilePath.create('/valid.txt'))).resolves.toBeNull();
    });

    it('rejects a leading double slash, which FilePath accepts but resolves outside the project', async () => {
      // FilePath's traversal check only looks for `.`/`..` segments, so `//etc/passwd` passes it.
      // After the leading-slash strip it is still absolute, so path.resolve discards the project
      // directory entirely — resolveSafe is the only thing standing between it and /etc/passwd.
      const escaping = FilePath.create('//etc/passwd');
      await expect(store.read(projectId, escaping)).rejects.toThrow('Path traversal detected: //etc/passwd');
      await expect(store.write(projectId, escaping, content)).rejects.toThrow('Path traversal detected: //etc/passwd');
      await expect(store.readStream(projectId, escaping)).rejects.toThrow('Path traversal detected: //etc/passwd');
    });

    it('allows the project root itself, which resolves to the project directory exactly', async () => {
      // The `resolved !== projectDirectory` arm of the guard: '/' strips to '' and resolves back to
      // the project directory, which is inside the project and must not be rejected.
      await expect(store.createDirectory(projectId, FilePath.create('/'))).resolves.toBeUndefined();
      await store.write(projectId, filePath, content);
      expect(await store.read(projectId, filePath)).toEqual(content);
    });
  });

  describe('hidden-metadata guard', () => {
    it('rejects a path whose first segment is exactly .git', async () => {
      await expect(store.read(projectId, FilePath.create('/.git'))).rejects.toThrow('Path traversal detected: /.git');
    });

    it('rejects a path whose first segment is exactly .collab', async () => {
      await expect(store.read(projectId, FilePath.create('/.collab'))).rejects.toThrow('Path traversal detected: /.collab');
    });

    it('rejects a path where .git appears as a nested segment', async () => {
      await expect(store.read(projectId, FilePath.create('/.git/config'))).rejects.toThrow('Path traversal detected: /.git/config');
    });

    it('rejects a path where .collab appears as a nested segment', async () => {
      await expect(store.read(projectId, FilePath.create('/.collab/state.bin'))).rejects.toThrow('Path traversal detected: /.collab/state.bin');
    });

    it('rejects .git/.collab segments across every mutating operation, not just read', async () => {
      await expect(store.write(projectId, FilePath.create('/.git/HEAD'), content)).rejects.toThrow('Path traversal detected');
      await expect(store.createExclusive(projectId, FilePath.create('/.git/HEAD'), content)).rejects.toThrow('Path traversal detected');
      await expect(store.remove(projectId, FilePath.create('/.git/HEAD'))).rejects.toThrow('Path traversal detected');
      await expect(store.createDirectory(projectId, FilePath.create('/.collab'))).rejects.toThrow('Path traversal detected');
      await expect(store.removeDirectory(projectId, FilePath.create('/.collab'))).rejects.toThrow('Path traversal detected');
      await expect(store.readStream(projectId, FilePath.create('/.git/HEAD'))).rejects.toThrow('Path traversal detected');
      await expect(store.move(projectId, FilePath.create('/valid.txt'), FilePath.create('/.git/dest'))).rejects.toThrow('Path traversal detected');
      await expect(store.move(projectId, FilePath.create('/.collab/src'), FilePath.create('/valid.txt'))).rejects.toThrow('Path traversal detected');
    });

    it.each(['/.GIT/config', '/chapters/.Git/HEAD', '/.COLLAB/state.bin'])(
      'rejects %s, which some volumes would open as the metadata itself',
      async (filePath) => {
        await expect(store.write(projectId, FilePath.create(filePath), content)).rejects.toThrow('Path traversal detected');
      },
    );

    it('does NOT reject a file literally named mygit (not a .git segment)', async () => {
      await store.write(projectId, FilePath.create('/mygit'), content);
      expect(await store.read(projectId, FilePath.create('/mygit'))).toEqual(content);
    });

    it('does NOT reject a dotfile named .gitignore (not the .git directory)', async () => {
      await store.write(projectId, FilePath.create('/.gitignore'), content);
      expect(await store.read(projectId, FilePath.create('/.gitignore'))).toEqual(content);
    });

    it('does NOT reject a folder named .github (tracked dotfile directory, not .git)', async () => {
      const nested = FilePath.create('/.github/workflows.yml');
      await store.write(projectId, nested, content);
      expect(await store.read(projectId, nested)).toEqual(content);
    });

    it('does NOT reject a normal nested path containing "collaboration" as a segment (not .collab)', async () => {
      const nested = FilePath.create('/collaboration/notes.txt');
      await store.write(projectId, nested, content);
      expect(await store.read(projectId, nested)).toEqual(content);
    });

    it('still allows normal paths and still rejects the pre-existing leading-double-slash escape', async () => {
      await store.write(projectId, filePath, content);
      expect(await store.read(projectId, filePath)).toEqual(content);
      const escaping = FilePath.create('//etc/passwd');
      await expect(store.read(projectId, escaping)).rejects.toThrow('Path traversal detected: //etc/passwd');
    });
  });

  describe('non-ENOENT / non-EEXIST failures propagate instead of being swallowed', () => {
    // A 300-byte basename exceeds Linux's 255-byte NAME_MAX, so every syscall on it fails with
    // ENAMETOOLONG — a deterministic stand-in for "an I/O error that is not the expected one".
    const tooLong = FilePath.create(`/${'a'.repeat(300)}.txt`);

    beforeEach(async () => {
      // The kernel resolves a path component at a time, so a missing parent directory would fail
      // with ENOENT before the over-long basename is ever looked at. Materialise the project
      // directory so ENAMETOOLONG is genuinely what comes back.
      await store.createDirectory(projectId, FilePath.create('/'));
    });

    it('read rethrows rather than reporting the file as absent', async () => {
      await expect(store.read(projectId, tooLong)).rejects.toMatchObject({ code: 'ENAMETOOLONG' });
    });

    it('readStream rethrows rather than reporting the file as absent', async () => {
      await expect(store.readStream(projectId, tooLong)).rejects.toMatchObject({ code: 'ENAMETOOLONG' });
    });

    it('createExclusive rethrows rather than reporting a conflict', async () => {
      await expect(store.createExclusive(projectId, tooLong, content)).rejects.toMatchObject({
        code: 'ENAMETOOLONG',
      });
    });

    it('move of a file rethrows a link failure that is not a destination conflict', async () => {
      await store.write(projectId, filePath, content);
      await expect(store.move(projectId, filePath, tooLong)).rejects.toMatchObject({ code: 'ENAMETOOLONG' });
      // The source is left untouched: unlink only runs after a successful link.
      expect(await store.read(projectId, filePath)).toEqual(content);
    });

    it('move of a directory rethrows a destination stat failure that is not ENOENT', async () => {
      await store.write(projectId, FilePath.create('/dir/inner.txt'), content);
      await expect(store.move(projectId, FilePath.create('/dir'), tooLong)).rejects.toMatchObject({
        code: 'ENAMETOOLONG',
      });
      expect(await store.read(projectId, FilePath.create('/dir/inner.txt'))).toEqual(content);
    });
  });

  describe('remove', () => {
    it('removes an existing file', async () => {
      await store.write(projectId, filePath, content);
      await store.remove(projectId, filePath);
      expect(await store.read(projectId, filePath)).toBeNull();
    });

    it('is a no-op when the file is already absent', async () => {
      await expect(store.remove(projectId, FilePath.create('/never.txt'))).resolves.not.toThrow();
    });

    it('leaves a folder that has the name, and what is in it', async () => {
      await store.write(projectId, FilePath.create('/notes/a.adoc'), content);
      await store.remove(projectId, FilePath.create('/notes'));
      expect(await store.read(projectId, FilePath.create('/notes/a.adoc'))).toEqual(content);
    });

    it('is a no-op when a folder on the way is a file', async () => {
      await store.write(projectId, FilePath.create('/notes'), content);
      await expect(store.remove(projectId, FilePath.create('/notes/a.adoc'))).resolves.toBeUndefined();
    });

    it('says when the file system refuses the removal', async () => {
      await store.createDirectory(projectId, FilePath.create('/notes'));
      await symlink('loop', path.join(storageRoot, projectId.value, 'loop'));
      await expect(store.remove(projectId, FilePath.create('/loop/a.adoc'))).rejects.toMatchObject({ code: 'ELOOP' });
    });
  });

  describe('removeDirectory', () => {
    it('recursively removes a directory and its contents', async () => {
      await store.write(projectId, FilePath.create('/dir/inner.txt'), content);
      await store.removeDirectory(projectId, FilePath.create('/dir'));
      expect(await store.read(projectId, FilePath.create('/dir/inner.txt'))).toBeNull();
    });
  });

  describe('mergeDirectory', () => {
    const [from, into] = [FilePath.create('/guide'), FilePath.create('/docs')];
    const put = (filePath: string, text: string) => store.write(projectId, FilePath.create(filePath), Buffer.from(text));
    const textAt = async (filePath: string) => {
      const bytes = await store.read(projectId, FilePath.create(filePath));
      return bytes?.toString();
    };

    it('moves a directory to where nothing is', async () => {
      await put('/guide/deep/a.adoc', 'a');
      expect(await store.mergeDirectory(projectId, from, into)).toBe(true);
      expect(await textAt('/docs/deep/a.adoc')).toBe('a');
    });

    it('moves its files and folders, empty ones too, beside what is there', async () => {
      await put('/guide/a.adoc', 'a');
      await put('/guide/deep/b.adoc', 'b');
      await store.createDirectory(projectId, FilePath.create('/guide/drafts'));
      await put('/docs/new.adoc', 'new');
      await put('/docs/deep/other.adoc', 'other');

      expect(await store.mergeDirectory(projectId, from, into)).toBe(true);

      expect(await Promise.all(['/docs/a.adoc', '/docs/deep/b.adoc', '/docs/new.adoc', '/docs/deep/other.adoc'].map(textAt))).toEqual(['a', 'b', 'new', 'other']);
      const moved = await store.move(projectId, FilePath.create('/docs/drafts'), from);
      expect(moved.success).toBe(true);
    });

    it('leaves what is there as it is, and says that something stayed', async () => {
      await put('/guide/a.adoc', 'old');
      await put('/guide/b.adoc', 'b');
      await put('/guide/c/deep.adoc', 'deep');
      await put('/docs/a.adoc', 'newer');
      await put('/docs/c', 'a file');

      expect(await store.mergeDirectory(projectId, from, into)).toBe(false);

      const paths = ['/docs/a.adoc', '/docs/b.adoc', '/docs/c', '/guide/a.adoc', '/guide/c/deep.adoc'];
      expect(await Promise.all(paths.map(textAt))).toEqual(['newer', 'b', 'a file', 'old', 'deep']);
    });

    it('fails when there is no such directory', async () => {
      await expect(store.mergeDirectory(projectId, from, into)).rejects.toThrow('ENOENT');
    });
  });

  describe('files set aside for a deletion', () => {
    const node = FileNodeId.create('aaaaaaaa-e29b-41d4-a716-446655440001');
    const drafts = FilePath.create('/drafts');
    const draft = FilePath.create('/drafts/a.adoc');

    it.each([['file', draft], ['directory', drafts]])('takes a %s out of the tree and puts it back, by another store too', async (_kind, place) => {
      await store.write(projectId, draft, content);
      await store.setAside(projectId, node, place);
      expect(await store.read(projectId, draft)).toBeNull();

      const [files, ...others] = await new FilesystemProjectFileStore(storageRoot).listSetAside();
      expect(others).toEqual([]);
      expect([files.projectId, files.fileNodeId]).toEqual([projectId, node]);
      await files.putBack(FilePath.create(`/new${place.value}`));

      expect(await store.read(projectId, FilePath.create('/new/drafts/a.adoc'))).toEqual(content);
      expect(await store.listSetAside()).toEqual([]);
      // Somebody else had put them back.
      await files.putBack(place);
      expect(await store.read(projectId, draft)).toBeNull();
    });

    it.each([['file', draft], ['directory', drafts]])('puts a %s back beside what was written there meanwhile, which stays', async (_kind, place) => {
      const newer = Buffer.from('newer');
      const other = FilePath.create('/drafts/b.adoc');
      await store.write(projectId, draft, content);
      await store.write(projectId, other, content);
      const files = await store.setAside(projectId, node, place);
      await store.write(projectId, draft, newer);

      await files?.putBack(place);

      expect(await store.read(projectId, draft)).toEqual(newer);
      expect(await store.read(projectId, other)).toEqual(content);
      expect(await store.listSetAside()).toEqual([]);
    });

    it('removes them for good, and then gives up the project folder', async () => {
      await store.write(projectId, draft, content);
      const files = await store.setAside(projectId, node, drafts);
      await files?.discard();
      await files?.discard();
      expect(await store.listSetAside()).toEqual([]);
      expect(await store.removeEmptyDirectory(projectId, FilePath.create('/'))).toBe(true);
    });

    it('sets nothing aside where nothing is', async () => {
      expect(await store.setAside(projectId, node, draft)).toBeNull();
      expect(await store.listSetAside()).toEqual([]);
    });

    it('finds only what has the name it gives, and no file of the project with such a name', async () => {
      const id = node.value;
      await store.write(projectId, FilePath.create(`/${id}.${id}`), content);
      const own = path.join(storageRoot, projectId.value, '.collab', 'deleted');
      await mkdir(own, { recursive: true });
      await mkdir(path.join(storageRoot, 'not-a-project', '.collab', 'deleted', `${id}.${id}`), { recursive: true });
      for (const name of [id, `${id}.x`, `x.${id}`, `${id}.${id}.tmp`, `${id}.${id}`.toUpperCase()]) await writeFile(path.join(own, name), content);
      expect(await store.listSetAside()).toEqual([]);
    });
  });

  describe('removeEmptyDirectory', () => {
    const drafts = FilePath.create('/drafts');

    it('removes a directory with nothing in it, and only that one', async () => {
      await store.createDirectory(projectId, FilePath.create('/drafts/old'));
      expect(await store.removeEmptyDirectory(projectId, FilePath.create('/drafts/old'))).toBe(true);
      // The name is free again, which a move there needs.
      await store.createDirectory(projectId, FilePath.create('/new'));
      const moved = await store.move(projectId, FilePath.create('/new'), FilePath.create('/drafts/old'));
      expect(moved.success).toBe(true);
    });

    it('keeps a directory that holds anything, with everything in it', async () => {
      await store.write(projectId, FilePath.create('/drafts/a.adoc'), content);
      expect(await store.removeEmptyDirectory(projectId, drafts)).toBe(false);
      expect(await store.read(projectId, FilePath.create('/drafts/a.adoc'))).toEqual(content);
    });

    it('takes a directory that is not there for removed', async () => {
      expect(await store.removeEmptyDirectory(projectId, drafts)).toBe(true);
    });

    it('keeps a file at that path', async () => {
      await store.write(projectId, drafts, content);
      expect(await store.removeEmptyDirectory(projectId, drafts)).toBe(false);
      expect(await store.read(projectId, drafts)).toEqual(content);
    });

    it("removes the project's own directory when only an empty state folder is in it", async () => {
      await mkdir(path.join(storageRoot, projectId.value, '.collab'), { recursive: true });
      expect(await store.removeEmptyDirectory(projectId, FilePath.create('/'))).toBe(true);
      expect(await readdir(storageRoot)).toEqual([]);
    });

    it.each(['.collab/state', 'a.adoc', '.git/HEAD'])("keeps the project's own directory while it holds %s", async (held) => {
      const file = path.join(storageRoot, projectId.value, held);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, content);
      expect(await store.removeEmptyDirectory(projectId, FilePath.create('/'))).toBe(false);
      expect(await readFile(file)).toEqual(content);
    });

    it('refuses the metadata directories', async () => {
      await expect(store.removeEmptyDirectory(projectId, FilePath.create('/.collab'))).rejects.toThrow('Path traversal detected');
    });
  });

  describe('readStream', () => {
    it('returns a readable stream for an existing file', async () => {
      await store.write(projectId, filePath, content);
      const stream = await store.readStream(projectId, filePath);
      expect(stream).not.toBeNull();
      const chunks: Buffer[] = [];
      for await (const chunk of stream!) chunks.push(chunk as Buffer);
      expect(Buffer.concat(chunks)).toEqual(content);
    });

    it('returns null when the file does not exist', async () => {
      expect(await store.readStream(projectId, FilePath.create('/missing.txt'))).toBeNull();
    });
  });

  describe('move — directories', () => {
    it('moves a directory to a new path', async () => {
      await store.write(projectId, FilePath.create('/src/a.txt'), content);
      const result = await store.move(projectId, FilePath.create('/src'), FilePath.create('/dst'));
      expect(result.success).toBe(true);
      expect(await store.read(projectId, FilePath.create('/dst/a.txt'))).toEqual(content);
      expect(await store.read(projectId, FilePath.create('/src/a.txt'))).toBeNull();
    });

    it('returns FileConflictError when the destination directory already exists', async () => {
      await store.write(projectId, FilePath.create('/from/a.txt'), content);
      await store.createDirectory(projectId, FilePath.create('/to'));
      const result = await store.move(projectId, FilePath.create('/from'), FilePath.create('/to'));
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toBeInstanceOf(FileConflictError);
      }
    });
  });

  describe('move — concurrent exclusive moves to the same destination', () => {
    it('when two moves race to the same destination, exactly one succeeds and one returns FileConflictError', async () => {
      await store.write(projectId, FilePath.create('/a.txt'), Buffer.from('a'));
      await store.write(projectId, FilePath.create('/b.txt'), Buffer.from('b'));

      const [r1, r2] = await Promise.all([
        store.move(projectId, FilePath.create('/a.txt'), FilePath.create('/dest.txt')),
        store.move(projectId, FilePath.create('/b.txt'), FilePath.create('/dest.txt')),
      ]);

      const successes = [r1, r2].filter((r) => r.success).length;
      const conflicts = [r1, r2].filter((r) => !r.success && r.error instanceof FileConflictError).length;

      expect(successes).toBe(1);
      expect(conflicts).toBe(1);
    });
  });
});
