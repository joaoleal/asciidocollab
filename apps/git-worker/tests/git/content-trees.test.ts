import { access, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { resolveTree, withIndexCopy } from '../../src/git/content-trees.js';
import { GitProcessError } from '../../src/git/run-git-command.js';
import { createTemporaryWorkingTree } from '../helpers/temporary-git-repo.js';

describe('withIndexCopy', () => {
  it('starts from an empty index in a repository in which nothing was ever staged, and leaves no copy behind', async () => {
    const cwd = await createTemporaryWorkingTree();
    await rm(path.join(cwd, '.git', 'index'), { force: true });
    let copy = '';

    const existed = await withIndexCopy(cwd, async (indexFile) => {
      copy = indexFile;
      return access(indexFile).then(
        () => true,
        () => false,
      );
    });

    expect(existed).toBe(false);
    await expect(access(path.dirname(copy))).rejects.toThrow(/ENOENT/);
    await expect(access(path.join(cwd, '.git', 'index'))).rejects.toThrow(/ENOENT/);
  });

  it('fails, running nothing, when the project’s index can not be copied for another reason', async () => {
    const cwd = await createTemporaryWorkingTree();
    await rm(path.join(cwd, '.git', 'index'), { force: true });
    await mkdir(path.join(cwd, '.git', 'index'));
    await writeFile(path.join(cwd, '.git', 'index', 'not-an-index'), '');
    let ran = false;

    await expect(
      withIndexCopy(cwd, async () => {
        ran = true;
      }),
    ).rejects.toThrow(/EISDIR|ENOTSUP|EINVAL/);
    expect(ran).toBe(false);
  });
});

describe('resolveTree', () => {
  it('treats a revision that names nothing as a failure', async () => {
    const cwd = await createTemporaryWorkingTree();

    await expect(resolveTree(cwd, 'no-such-branch')).rejects.toBeInstanceOf(GitProcessError);
  });
});
