import { BASE_FILES, COMBINED_FILES, PULL, SWITCH, incomingWork, leaveUncommittedWork, run, text } from './helpers/conflict-scenarios.js';
import { LiveProject } from './helpers/live-project.js';

// Between git finishing and its result reaching the open documents, people go on typing. What they type
// then was never part of what git combined, so landing the result must leave it in place. Real `git`,
// the real reconciler and the real file store; the live documents keep text typed at their end.

const TYPED = 'typed meanwhile\n';

/** Opens the files the incoming work changes, renames and removes, and types into each at the landing. */
async function typeAtLanding(project: LiveProject) {
  const changed = await project.open('incoming-edit.adoc');
  const renamed = await project.open('old-name.adoc');
  const removed = await project.open('incoming-gone.adoc');
  project.onLanding = async () => {
    for (const document of [changed, renamed, removed]) document.type(TYPED);
  };
  return { changed, renamed, removed };
}

async function expectNothingTypedLost(project: LiveProject, { changed, renamed }: Awaited<ReturnType<typeof typeAtLanding>>) {
  expect(changed.text()).toBe(`${COMBINED_FILES['incoming-edit.adoc']}${TYPED}`);
  expect(renamed.text()).toBe(`${COMBINED_FILES['new-name.adoc']}${TYPED}`);
  // The file the other side removed stays, as a change that is not committed, because of the edit.
  expect(await project.contents()).toMatchObject({ 'incoming-gone.adoc': `${BASE_FILES['incoming-gone.adoc']}${TYPED}` });
  expect(await project.shownFiles()).toEqual(expect.arrayContaining(['incoming-gone.adoc', 'new-name.adoc']));
}

describe.each([
  ['branch switch', SWITCH],
  ['pull', PULL],
])('typing into open documents while a %s lands', (_name, scenario) => {
  it('loses nothing when there is no conflict', async () => {
    const project = await LiveProject.create(BASE_FILES);
    await scenario.prepare(project, incomingWork);
    const open = await typeAtLanding(project);

    expect(await run(scenario, project)).toBe(scenario.clean);

    await expectNothingTypedLost(project, open);
  });

  it('loses nothing when a conflict was settled', async () => {
    const project = await LiveProject.create(BASE_FILES);
    await scenario.prepare(project, incomingWork);
    await leaveUncommittedWork(project);
    await run(scenario, project);
    await project.resolve('conflict.adoc', 'merged', text({ 3: 'four, both' }));
    const open = await typeAtLanding(project);

    expect(await project.complete()).toMatchObject({ success: true });

    await expectNothingTypedLost(project, open);
  });

  it('loses nothing when the operation is undone', async () => {
    const project = await LiveProject.create(BASE_FILES);
    await scenario.prepare(project, incomingWork);
    await run(scenario, project);
    const changed = await project.open('incoming-edit.adoc');
    const added = await project.open('chapters/incoming.adoc');
    project.onLanding = async () => {
      changed.type(TYPED);
      added.type(TYPED);
    };

    expect(await project.undo()).toMatchObject({ success: true });

    expect(changed.text()).toBe(`${BASE_FILES['incoming-edit.adoc']}${TYPED}`);
    expect(await project.contents()).toMatchObject({ 'chapters/incoming.adoc': `added by the other side\n${TYPED}` });
  });
});
