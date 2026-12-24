import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { removeTree } from '../../../src/persistence/storage/remove-tree';

describe('removeTree', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'asciidocollab-remove-tree-'));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('removes a directory that files are still being written into', async () => {
    const directory = path.join(root, 'project');
    await mkdir(directory);
    await Promise.all(Array.from({ length: 200 }, (_, index) => writeFile(path.join(directory, `file-${index}`), 'x')));
    let written = 0;
    const saving = (async () => {
      const end = Date.now() + 150;
      while (Date.now() < end) {
        await Promise.all(Array.from({ length: 8 }, (_, index) => writeFile(path.join(directory, `late-${written}-${index}`), 'x'))).catch(() => {});
        written += 1;
      }
    })();
    await removeTree(directory);
    await saving;
    expect(written).toBeGreaterThan(1);
    await expect(access(directory)).rejects.toThrow('ENOENT');
  });

  it('is content with a directory that is not there', async () => {
    await expect(removeTree(path.join(root, 'absent'))).resolves.toBeUndefined();
  });
});
