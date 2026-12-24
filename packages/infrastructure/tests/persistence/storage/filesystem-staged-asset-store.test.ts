import { mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FilesystemStagedAssetStore } from '../../../src/persistence/storage/filesystem-staged-asset-store';

const KEY = '00000000-0000-4000-8000-000000000000';

describe('FilesystemStagedAssetStore', () => {
  let root: string;
  let store: FilesystemStagedAssetStore;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'asciidocollab-staged-test-'));
    store = new FilesystemStagedAssetStore(path.join(root, 'staged'));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('keeps bytes under their key, creating its root on first use', async () => {
    await store.put(KEY, Buffer.from('png bytes'));
    expect(await store.read(KEY)).toEqual(Buffer.from('png bytes'));
    expect(await readdir(path.join(root, 'staged'))).toEqual([KEY]);
  });

  it('reads nothing for a key it does not hold', async () => {
    expect(await store.read(KEY)).toBeNull();
  });

  it('removes bytes, and removing them again is no error', async () => {
    await store.put(KEY, Buffer.from('x'));
    await store.remove(KEY);
    await store.remove(KEY);
    expect(await store.read(KEY)).toBeNull();
  });

  it('removes what was stored up to a time, and leaves later files and ones that are not its own', async () => {
    const later = '00000000-0000-4000-8000-000000000001';
    const at = new Date('2026-01-01T00:00:00.000Z');
    await store.put(KEY, Buffer.from('x'));
    await store.put(later, Buffer.from('y'));
    await writeFile(path.join(root, 'staged', 'notes.txt'), 'kept');
    for (const name of [KEY, 'notes.txt']) await utimes(path.join(root, 'staged', name), at, at);

    await store.removeStoredBefore(at);

    const left = await readdir(path.join(root, 'staged'));
    expect(left.toSorted()).toEqual([later, 'notes.txt']);
  });

  it('has nothing to remove before the first file is stored', async () => {
    await expect(store.removeStoredBefore(new Date())).resolves.toBeUndefined();
  });

  it.each(['../escape', 'a/b', '', '..', 'not-a-uuid'])('refuses the key %j, which is none it made', async (key) => {
    await expect(store.put(key, Buffer.from('x'))).rejects.toThrow('Not a staged file key');
    await expect(store.read(key)).rejects.toThrow('Not a staged file key');
    await expect(store.remove(key)).rejects.toThrow('Not a staged file key');
  });
});
