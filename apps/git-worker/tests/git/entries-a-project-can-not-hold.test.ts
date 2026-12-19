// A repository can hold a submodule (a commit of another repository, a directory on disk) and a
// symbolic link (written as a file holding its target). Neither is a file a project can hold. Reading
// a submodule as a file failed every import and pull that brought one; they are left out and named.
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { LiveProject, git } from '../helpers/live-project.js';
import { PULL, SWITCH, run } from '../helpers/conflict-scenarios.js';

/** Makes `directory` a repository of its own with one commit, which `git add` then records as a submodule. */
async function nestedRepository(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true });
  await git(directory, ['init', '-q']);
  await git(directory, ['-c', 'user.name=Theme', '-c', 'user.email=theme@example.com', 'commit', '-q', '--allow-empty', '-m', 'theme']);
}

describe.each([
  ['pull', PULL],
  ['branch switch', SWITCH],
] as const)('a %s that brings a submodule and a symbolic link', (_name, scenario) => {
  it('lands every file, and leaves the two out of the file tree saying so', async () => {
    const project = await LiveProject.create({ 'index.adoc': 'index\n' });
    await scenario.prepare(project, async (tree) => {
      await writeFile(path.join(tree, 'chapter.adoc'), 'chapter\n');
      await symlink('index.adoc', path.join(tree, 'latest.adoc'));
      await nestedRepository(path.join(tree, 'vendor', 'theme'));
    });

    expect(await run(scenario, project)).toBe(scenario.clean);

    expect(await project.shownFiles()).toEqual(['chapter.adoc', 'index.adoc']);
    expect(project.landedAnomalies.map(({ path: entry, kind, applied }) => ({ entry, kind, applied })).toSorted((a, b) => a.entry.localeCompare(b.entry))).toEqual([
      { entry: 'latest.adoc', kind: 'entry_skipped_symbolic_link', applied: false },
      { entry: 'vendor/theme', kind: 'entry_skipped_submodule', applied: false },
    ]);
    const status = await project.runner.getStatus(project.projectId);
    expect(status.success && status.value.changes).toEqual([]);
  });

  it('takes a file that became a symbolic link out of the file tree, leaving git its entry', async () => {
    const project = await LiveProject.create({ 'index.adoc': 'index\n', 'old.adoc': 'old\n' });
    await scenario.prepare(project, async (tree) => {
      await git(tree, ['rm', '-q', 'old.adoc']);
      await symlink('index.adoc', path.join(tree, 'old.adoc'));
    });

    expect(await run(scenario, project)).toBe(scenario.clean);

    expect(await project.shownFiles()).toEqual(['index.adoc']);
    expect(project.landedAnomalies.map(({ path: entry, kind }) => ({ entry, kind }))).toEqual([
      { entry: 'old.adoc', kind: 'entry_skipped_symbolic_link' },
    ]);
    expect(await readFile(path.join(project.cwd, 'old.adoc'), 'utf8')).toBe('index.adoc');
    const status = await project.runner.getStatus(project.projectId);
    expect(status.success && status.value.changes).toEqual([]);
  });
});
