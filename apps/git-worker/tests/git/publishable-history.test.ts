import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { commitProjectFiles } from '../../src/git/publishable-history.js';
import { runGitCommand } from '../../src/git/run-git-command.js';
import { COMMIT_AUTHOR } from '../helpers/commit-author.js';
import { createTemporaryWorkingTree } from '../helpers/temporary-git-repo.js';

/** Every path the commit at `HEAD` holds. */
async function committedPaths(cwd: string): Promise<string[]> {
  const { stdout } = await runGitCommand(cwd, { command: 'ls-tree', flags: ['-r', '--name-only'], positionals: ['HEAD'] });
  return stdout.split('\n').filter((line) => line.length > 0);
}

describe('commitProjectFiles, on its own', () => {
  it.each([
    ['there is no .gitignore at all', null],
    ['the .gitignore re-includes them and holds none of the platform rules', '!.collab/\n!*.tmp\n'],
  ])('never commits the collaboration state or a temporary file when %s', async (_case, gitignore) => {
    const cwd = await createTemporaryWorkingTree();
    if (gitignore !== null) await writeFile(path.join(cwd, '.gitignore'), gitignore);
    await writeFile(path.join(cwd, 'document.adoc'), '= Title\n');
    await mkdir(path.join(cwd, '.collab'), { recursive: true });
    await writeFile(path.join(cwd, '.collab', 'yjs-state.bin'), 'yjs-blob');
    await writeFile(path.join(cwd, 'document.adoc.tmp'), 'partial atomic write');

    await commitProjectFiles(cwd, COMMIT_AUTHOR);

    const committed = await committedPaths(cwd);
    expect(committed).toContain('document.adoc');
    expect(committed.filter((entry) => entry.startsWith('.collab/') || entry.endsWith('.tmp'))).toEqual([]);
  });
});
