import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PULL, SWITCH, run, type Scenario } from '../helpers/conflict-scenarios.js';
import { LiveProject, git } from '../helpers/live-project.js';

// A file the repository ignores is still the project's. Having it open must not stop a pull or switch,
// and nothing that arrives may silently take its place. Real git, reconciler and file store.

/** A project with an ignored document, and one incoming file. */
async function projectWithIgnoredDraft(
  scenario: Scenario,
  incoming: Record<string, string>,
): Promise<LiveProject> {
  const project = await LiveProject.create({ '.gitignore': 'drafts/\n', 'index.adoc': 'index\n' });
  await scenario.prepare(project, async (tree) => {
    for (const [file, text] of Object.entries(incoming)) {
      await mkdir(path.dirname(path.join(tree, file)), { recursive: true });
      await writeFile(path.join(tree, file), text);
      await git(tree, ['add', '--force', file]);
    }
  });
  await project.write('drafts/notes.adoc', 'my notes\n');
  return project;
}

describe.each([
  ['switch', SWITCH],
  ['pull', PULL],
])('a %s in a project with ignored files', (_name, scenario) => {
  it('works while an ignored document is open, and keeps what was typed there', async () => {
    const project = await projectWithIgnoredDraft(scenario, { 'incoming.adoc': 'from elsewhere\n' });
    const notes = await project.open('drafts/notes.adoc');
    const node = await project.nodeAt('drafts/notes.adoc');
    const document = node && (await project.documents.findByFileNodeId(node.id));
    if (!document) throw new Error('the notes have no document');
    await project.sessions.open(project.projectId, document.id);
    notes.type('typed\n');

    expect(await run(scenario, project)).toBe(scenario.clean);

    expect(await project.contents()).toMatchObject({
      'drafts/notes.adoc': 'my notes\ntyped\n',
      'incoming.adoc': 'from elsewhere\n',
    });
    expect(await git(project.cwd, ['ls-files', 'drafts'])).toBe('');
  });

  it('never replaces an ignored file with an incoming one without asking', async () => {
    const project = await projectWithIgnoredDraft(scenario, { 'drafts/notes.adoc': 'their notes\n' });

    const outcome = await run(scenario, project);

    expect(outcome).toBe('awaiting_conflict');
    expect(await project.unresolved()).toEqual(['drafts/notes.adoc']);
    await project.resolve('drafts/notes.adoc', scenario.keepMine);
    expect(await project.complete()).toMatchObject({ success: true });
    expect(await readFile(path.join(project.cwd, 'drafts/notes.adoc'), 'utf8')).toBe('my notes\n');
    expect(await project.undo()).toMatchObject({ success: true });
    expect(await project.shownFiles()).toContain('drafts/notes.adoc');
    expect(await readFile(path.join(project.cwd, 'drafts/notes.adoc'), 'utf8')).toBe('my notes\n');
  });
});

describe('a pull that makes git ignore a file that was never committed', () => {
  it('leaves the file in the project', async () => {
    const project = await LiveProject.create({ 'index.adoc': 'index\n' });
    await PULL.prepare(project, async (tree) => writeFile(path.join(tree, '.gitignore'), 'draft.adoc\n'));
    await project.write('draft.adoc', 'mine\n');

    expect(await run(PULL, project)).toBe('merged');

    expect(await project.shownFiles()).toContain('draft.adoc');
    expect(await project.contents()).toMatchObject({ 'draft.adoc': 'mine\n' });
    expect(await project.undo()).toMatchObject({ success: true });
    expect(await project.shownFiles()).toContain('draft.adoc');
    expect(await project.contents()).toMatchObject({ 'draft.adoc': 'mine\n' });
  });
});
