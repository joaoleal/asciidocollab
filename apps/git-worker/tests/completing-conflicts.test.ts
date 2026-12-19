import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  BASE_FILES,
  COMBINED_FILES,
  PULL,
  SWITCH,
  incomingWork,
  leaveUncommittedWork,
  run,
  text,
  type Scenario,
} from './helpers/conflict-scenarios.js';
import { LiveProject, git } from './helpers/live-project.js';

// Completing a pull or branch switch that paused on conflicts must leave the project exactly as the
// same operation would have without a conflict, plus the choices made: every incoming file reaches the
// file tree, every other piece of uncommitted work is still there, and nobody's edit is overwritten.
// Real `git`, the real reconciler and the real file store, over in-memory tables.

/** Leaves the project paused on one conflict, with every other shape of work around it. */
async function pause(scenario: Scenario): Promise<LiveProject> {
  const project = await LiveProject.create(BASE_FILES);
  await scenario.prepare(project, incomingWork);
  await leaveUncommittedWork(project);
  expect(await run(scenario, project)).toBe('awaiting_conflict');
  expect(await project.unresolved()).toEqual(['conflict.adoc']);
  return project;
}

describe.each([
  ['branch switch', SWITCH],
  ['pull', PULL],
])('completing a conflicted %s with uncommitted work', (_name, scenario) => {
  it('brings every incoming file into the file tree and keeps all other uncommitted work', async () => {
    const project = await pause(scenario);
    await project.resolve('conflict.adoc', 'merged', text({ 3: 'four, both' }));

    expect(await project.complete()).toMatchObject({ success: true });

    const after = await project.state();
    expect(after.contents).toEqual({ ...COMBINED_FILES, 'conflict.adoc': text({ 3: 'four, both' }) });
    expect(after.shownFiles).toEqual(Object.keys(after.contents).toSorted());
    expect(after).toMatchObject({ branch: scenario.endsOn, shownBranch: scenario.endsOn });
    // Nothing became a commit, and what was staged still is.
    expect(after.status.split('\n').filter(Boolean).toSorted()).toEqual([
      ' D doomed.adoc', ' M both.adoc', ' M conflict.adoc', ' M mine.adoc', '?? draft.adoc', 'MM staged.adoc',
    ]);
  });

  it.each(['ours', 'theirs'] as const)('lands the whole file chosen with "%s"', async (choice) => {
    const project = await pause(scenario);
    await project.resolve('conflict.adoc', choice);
    expect(await project.complete()).toMatchObject({ success: true });
    const mine = choice === scenario.keepMine;
    expect(await project.contents()).toEqual({
      ...COMBINED_FILES,
      'conflict.adoc': text({ 3: mine ? 'four, mine' : 'four, theirs' }),
    });
  });

  it('can be undone to exactly the state before the operation', async () => {
    const project = await LiveProject.create(BASE_FILES);
    await scenario.prepare(project, incomingWork);
    await leaveUncommittedWork(project);
    const before = await project.state();
    await run(scenario, project);
    await project.resolve('conflict.adoc', 'merged', 'both\n');
    expect(await project.complete()).toMatchObject({ success: true });

    expect(await project.undo()).toMatchObject({ success: true });

    expect(await project.state()).toEqual(before);
  });

  it('can be abandoned back to exactly the state before the operation', async () => {
    const project = await LiveProject.create(BASE_FILES);
    await scenario.prepare(project, incomingWork);
    await leaveUncommittedWork(project);
    const before = await project.state();
    await run(scenario, project);
    expect(await project.undo()).toMatchObject({ success: true });
    expect(await project.state()).toEqual(before);
  });

  it('asks again about the conflicting file when somebody edited it while the conflict was open', async () => {
    const project = await pause(scenario);
    await project.resolve('conflict.adoc', 'merged', text({ 3: 'four, both' }));
    await project.write('conflict.adoc', text({ 3: 'four, edited by a colleague' }));
    const paused = await project.state();

    expect(await project.complete()).toMatchObject({ success: false, error: { name: 'ConflictsReopenedError' } });

    expect(await project.state()).toEqual(paused);
    expect(await project.unresolved()).toEqual(['conflict.adoc']);
    // The question now shows the colleague's text, and answering it completes.
    await project.resolve('conflict.adoc', scenario.keepMine);
    expect(await project.complete()).toMatchObject({ success: true });
    expect(await project.contents()).toEqual({
      ...COMBINED_FILES,
      'conflict.adoc': text({ 3: 'four, edited by a colleague' }),
    });
  });

  it('counts an edit that is still only in an open document', async () => {
    const project = await pause(scenario);
    await project.resolve('conflict.adoc', scenario.keepMine === 'ours' ? 'theirs' : 'ours');
    project.onFlush = () => project.write('conflict.adoc', text({ 3: 'four, typed just now' }));
    expect(await project.complete()).toMatchObject({ success: false, error: { name: 'ConflictsReopenedError' } });
    expect(await project.unresolved()).toEqual(['conflict.adoc']);
  });

  it('does not complete while recent edits can not be read', async () => {
    const project = await pause(scenario);
    await project.resolve('conflict.adoc', 'ours');
    project.flushFailure = new Error('the collaboration server did not answer');
    const paused = await project.state();
    expect(await project.complete()).toMatchObject({ success: false, error: { name: 'ChangesNotSettledError' } });
    expect(await project.state()).toEqual(paused);
    expect(await project.unresolved()).toEqual([]);
  });

  it('keeps edits, new files and deletions made to other files while the conflict was open', async () => {
    const project = await pause(scenario);
    await project.resolve('conflict.adoc', 'merged', 'both\n');
    await project.write('mine.adoc', 'edited by a colleague\n');
    await project.write('both.adoc', text({ 5: 'six, a colleague', 6: 'seven, mine' }));
    await project.write('late.adoc', 'added by a colleague\n');
    await project.remove('other-conflict.adoc');

    expect(await project.complete()).toMatchObject({ success: true });

    expect(await project.contents()).toEqual({
      ...COMBINED_FILES,
      'other-conflict.adoc': undefined,
      'conflict.adoc': 'both\n',
      'mine.adoc': 'edited by a colleague\n',
      'both.adoc': text({ 0: 'one, theirs', 5: 'six, a colleague', 6: 'seven, mine' }),
      'late.adoc': 'added by a colleague\n',
    });
    expect(await project.shownFiles()).toEqual(Object.keys(await project.contents()).toSorted());
  });

  it('shows a further conflict that an edit made meanwhile causes, keeping the choices already made', async () => {
    const project = await pause(scenario);
    await project.resolve('conflict.adoc', 'merged', 'both\n');
    await project.write('incoming-edit.adoc', text({ 6: 'seven, a colleague' }));
    const paused = await project.state();

    expect(await project.complete()).toMatchObject({ success: false, error: { name: 'ConflictsReopenedError' } });

    expect(await project.state()).toEqual(paused);
    expect(await project.unresolved()).toEqual(['incoming-edit.adoc']);
    await project.resolve('incoming-edit.adoc', scenario.keepMine);
    expect(await project.complete()).toMatchObject({ success: true });
    expect(await project.contents()).toMatchObject({
      'conflict.adoc': 'both\n',
      'incoming-edit.adoc': text({ 6: 'seven, a colleague' }),
    });
  });
});

/** `conflict.adoc` collides in a local commit; `other-conflict.adoc` only in uncommitted work. */
async function pauseOnBoth(extraEdit?: string): Promise<LiveProject> {
  const project = await LiveProject.create(BASE_FILES);
  await PULL.prepare(project, async (cwd) => {
    await incomingWork(cwd);
    await writeFile(path.join(cwd, 'other-conflict.adoc'), text({ 0: 'one, theirs' }));
  });
  await project.write('conflict.adoc', text({ 3: 'four, committed' }));
  await project.commit('local commit');
  await project.write('other-conflict.adoc', text({ 0: 'one, uncommitted' }));
  if (extraEdit !== undefined) await project.write('conflict.adoc', extraEdit);
  expect(await run(PULL, project)).toBe('awaiting_conflict');
  return project;
}

describe('pulling over committed and uncommitted work that both collide with the remote', () => {
  it('asks about both files at once instead of silently keeping one side', async () => {
    const project = await pauseOnBoth();
    expect(await project.unresolved()).toEqual(['conflict.adoc', 'other-conflict.adoc']);
    await project.resolve('conflict.adoc', 'ours');
    await project.resolve('other-conflict.adoc', 'theirs');

    expect(await project.complete()).toMatchObject({ success: true });

    expect(await project.contents()).toMatchObject({
      'conflict.adoc': text({ 3: 'four, committed' }),
      'other-conflict.adoc': text({ 0: 'one, theirs' }),
    });
    expect(await git(project.cwd, ['status', '--porcelain'])).toBe('');
  });

  it('shows the uncommitted edits of the file as part of my version, and never commits them', async () => {
    const mine = text({ 3: 'four, committed', 6: 'seven, uncommitted' });
    const project = await pauseOnBoth(mine);
    const operation = await project.operations.findActiveOperation(project.projectId);
    if (!operation) throw new Error('expected a paused pull');
    expect(await project.store.readStages(operation.id, 'conflict.adoc')).toMatchObject({
      success: true,
      value: { ours: Buffer.from(mine), theirs: Buffer.from(text({ 3: 'four, theirs' })) },
    });
    await project.resolve('conflict.adoc', 'ours');
    await project.resolve('other-conflict.adoc', 'ours');

    expect(await project.complete()).toMatchObject({ success: true });

    expect(await project.contents()).toMatchObject({ 'conflict.adoc': mine, 'other-conflict.adoc': text({ 0: 'one, uncommitted' }) });
    expect(await git(project.cwd, ['show', 'HEAD:conflict.adoc'])).toBe(text({ 3: 'four, committed' }));
    expect(await git(project.cwd, ['show', 'HEAD:other-conflict.adoc'])).toBe(text({ 0: 'one, theirs' }));
  });

  it('takes exactly the incoming file when that is chosen, uncommitted edits elsewhere in it included', async () => {
    const project = await pauseOnBoth(text({ 3: 'four, committed', 6: 'seven, uncommitted' }));
    await project.resolve('conflict.adoc', 'theirs');
    await project.resolve('other-conflict.adoc', 'theirs');
    expect(await project.complete()).toMatchObject({ success: true });
    expect(await project.contents()).toMatchObject({ 'conflict.adoc': text({ 3: 'four, theirs' }) });
    expect(await git(project.cwd, ['status', '--porcelain'])).toBe('');
  });

  it('does not ask when the uncommitted work already settled the committed collision', async () => {
    const project = await LiveProject.create(BASE_FILES);
    await PULL.prepare(project, incomingWork);
    await project.write('conflict.adoc', text({ 3: 'four, committed' }));
    await project.commit('local commit');
    await project.write('conflict.adoc', text({ 3: 'four, theirs' }));
    expect(await run(PULL, project)).toBe('merged');
    expect(await project.contents()).toMatchObject({ 'conflict.adoc': text({ 3: 'four, theirs' }) });
    expect(await project.shownFiles()).toEqual(Object.keys(await project.contents()).toSorted());
    expect(await git(project.cwd, ['rev-parse', 'HEAD^2'])).toBe(await git(project.cwd, ['rev-parse', 'refs/remotes/origin/main']));
  });
});

async function pauseCommitted(): Promise<LiveProject> {
  const project = await LiveProject.create(BASE_FILES);
  await PULL.prepare(project, incomingWork);
  await project.write('conflict.adoc', text({ 3: 'four, committed' }));
  await project.commit('local commit');
  expect(await run(PULL, project)).toBe('awaiting_conflict');
  return project;
}

describe('completing a conflicted pull without uncommitted work', () => {
  it('brings in every file and commits the resolution as a merge by the person who completed it', async () => {
    const project = await pauseCommitted();
    await project.resolve('conflict.adoc', 'merged', 'both\n');
    expect(await project.complete()).toMatchObject({ success: true });
    const { contents, status, shownFiles } = await project.state();
    expect(status).toBe('');
    expect(contents).toMatchObject({ 'conflict.adoc': 'both\n', 'chapters/incoming.adoc': 'added by the other side\n' });
    expect(shownFiles).toEqual(Object.keys(contents).toSorted());
    expect(await git(project.cwd, ['log', '-1', '--format=%an|%cn|%s'])).toMatch(/^Ada Editor\|Ada Editor\|Merge /);
  });

  it('asks again when the file was edited meanwhile', async () => {
    const project = await pauseCommitted();
    await project.resolve('conflict.adoc', 'theirs');
    await project.write('conflict.adoc', text({ 3: 'four, a colleague' }));
    expect(await project.complete()).toMatchObject({ success: false, error: { name: 'ConflictsReopenedError' } });
    expect(await project.contents()).toMatchObject({ 'conflict.adoc': text({ 3: 'four, a colleague' }) });
  });
});

describe('completing a switch whose conflicting work was taken back meanwhile', () => {
  it('lands the target branch and undoes to the work as it last was', async () => {
    const project = await LiveProject.create(BASE_FILES);
    await SWITCH.prepare(project, incomingWork);
    await project.write('conflict.adoc', text({ 3: 'four, mine' }));
    await run(SWITCH, project);
    await project.resolve('conflict.adoc', 'ours');
    await project.write('conflict.adoc', text());
    const before = await project.state();

    expect(await project.complete()).toMatchObject({ success: true });

    expect(await project.state()).toMatchObject({ branch: 'feature', status: '' });
    expect(await project.undo()).toMatchObject({ success: true });
    expect(await project.state()).toEqual(before);
  });
});
