import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { CommitAlreadyPushedError, ProjectId } from '@asciidocollab/domain';
import { RealGitCommandRunner } from '../../src/git/git-command-runner.js';
import { git } from '../helpers/live-project.js';
import { createTemporaryStorageRootWithProject } from '../helpers/temporary-git-repo.js';

const AUTHOR = { name: 'Writer', email: 'writer@example.com' };

/** A project with one commit, whose files of more than 64 bytes are kept by Git LFS. */
async function projectWithCommit() {
  const projectId = ProjectId.create(randomUUID());
  const storageRoot = await createTemporaryStorageRootWithProject(projectId.value);
  const cwd = path.join(storageRoot, projectId.value);
  await writeFile(path.join(cwd, 'index.adoc'), 'index\n');
  await git(cwd, ['add', '-A']);
  await git(cwd, ['commit', '-q', '-m', 'base']);
  const runner = new RealGitCommandRunner(storageRoot, [], undefined, undefined, 500, 64);
  return { projectId, cwd, runner };
}

describe('amending the last commit', () => {
  it('is refused on a new branch when the commit is published on another one', async () => {
    const { projectId, cwd, runner } = await projectWithCommit();
    await git(cwd, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
    await git(cwd, ['checkout', '-q', '-b', 'feature']);
    const published = await git(cwd, ['rev-parse', 'HEAD']);

    const amended = await runner.amendCommit(projectId, { message: 'changed', author: AUTHOR, flush: [] });

    expect(amended.success ? null : amended.error).toBeInstanceOf(CommitAlreadyPushedError);
    expect(await git(cwd, ['rev-parse', 'HEAD'])).toBe(published);
  });

  it('works for a commit made since on the new branch', async () => {
    const { projectId, cwd, runner } = await projectWithCommit();
    await git(cwd, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
    await git(cwd, ['checkout', '-q', '-b', 'feature']);
    await git(cwd, ['rm', '-q', 'index.adoc']);
    await git(cwd, ['commit', '-q', '-m', 'mine']);

    const amended = await runner.amendCommit(projectId, { message: 'changed', author: AUTHOR, flush: [] });

    expect(amended).toMatchObject({ success: true });
    expect(await git(cwd, ['log', '-1', '--format=%s'])).toBe('changed\n');
  });
});

describe('committing some files, a large one among them', () => {
  it.each(['big.bin', 'images/plan [1].png', '#draft*.bin', '!urgent.bin', '"quoted".bin'])(
    'includes the rule that tells everybody else %p is kept by Git LFS',
    async (large) => {
      const { projectId, cwd, runner } = await projectWithCommit();
      await mkdir(path.dirname(path.join(cwd, large)), { recursive: true });
      await writeFile(path.join(cwd, large), 'x'.repeat(100));
      await writeFile(path.join(cwd, 'index.adoc'), 'not part of it\n');

      expect(await runner.stage(projectId, [large])).toMatchObject({ success: true });
      const committed = await runner.commit(projectId, { message: 'picture', author: AUTHOR, flush: [], paths: [large] });

      expect(committed).toMatchObject({ success: true });
      const shown = await git(cwd, ['show', '--name-only', '-z', '--format=', 'HEAD']);
      expect(shown.split('\0').filter(Boolean).toSorted()).toEqual(['.gitattributes', large].toSorted());
      expect(await git(cwd, ['check-attr', '--source=HEAD', '-z', 'filter', '--', large])).toContain('\0lfs\0');
      expect(await git(cwd, ['status', '--porcelain'])).toBe(' M index.adoc\n');
    },
  );

  it('leaves the rules alone when no file of the commit needs one', async () => {
    const { projectId, cwd, runner } = await projectWithCommit();
    await writeFile(path.join(cwd, 'big.bin'), 'x'.repeat(100));
    await writeFile(path.join(cwd, 'index.adoc'), 'changed\n');
    await runner.stage(projectId, ['big.bin', 'index.adoc']);

    await runner.commit(projectId, { message: 'text', author: AUTHOR, flush: [], paths: ['index.adoc'] });

    expect(await git(cwd, ['show', '--name-only', '--format=', 'HEAD'])).toBe('index.adoc\n');
  });
});

describe('a project file named HEAD', () => {
  it('can be looked at and committed like any other', async () => {
    const { projectId, cwd, runner } = await projectWithCommit();
    await writeFile(path.join(cwd, 'HEAD'), 'a file\n');
    await writeFile(path.join(cwd, 'index.adoc'), 'changed\n');

    expect(await runner.diff(projectId, {})).toMatchObject({ success: true });
    const listed = await runner.listChangedFiles(projectId, {});
    expect(listed).toMatchObject({ success: true });
    expect(JSON.stringify(listed)).toContain('"HEAD"');
    await runner.stage(projectId, ['HEAD']);
    const committed = await runner.commit(projectId, { message: 'head', author: AUTHOR, flush: [], paths: ['HEAD'] });
    expect(committed).toMatchObject({ success: true });
    expect(await runner.diff(projectId, { from: 'HEAD~1', to: 'HEAD' })).toMatchObject({ success: true });
    expect(await runner.log(projectId, { path: 'HEAD', limit: 5 })).toMatchObject({ success: true });
    expect(await runner.amendCommit(projectId, { author: AUTHOR, flush: [] })).toMatchObject({ success: true });
  });
});
