import { git, LiveProject } from './helpers/live-project.js';
import { BASE_FILES, PULL, SWITCH, incomingWork, leaveUncommittedWork, run, text, type Scenario } from './helpers/conflict-scenarios.js';

// Once git has changed a project's files, the file tree and documents have to follow. When the database
// or the collaboration server goes away right then, the project must not stay half changed: it is locked
// until the worker has brought it to the state it would have had without the failure.

/** An action that changes project content, ready to be run. */
interface PreparedAction {
  readonly project: LiveProject;
  readonly act: () => Promise<unknown>;
}

async function prepared(scenario: Scenario, collides: boolean): Promise<LiveProject> {
  const project = await LiveProject.create(BASE_FILES);
  await scenario.prepare(project, incomingWork);
  await leaveUncommittedWork(project);
  if (!collides) await project.write('conflict.adoc', text());
  return project;
}

const bringIn = (scenario: Scenario) => async (): Promise<PreparedAction> => {
  const project = await prepared(scenario, false);
  return { project, act: () => run(scenario, project) };
};

const complete = (scenario: Scenario) => async (): Promise<PreparedAction> => {
  const project = await prepared(scenario, true);
  expect(await run(scenario, project)).toBe('awaiting_conflict');
  await project.resolve('conflict.adoc', 'merged', 'both\n');
  return { project, act: () => project.complete() };
};

const undo = (scenario: Scenario) => async (): Promise<PreparedAction> => {
  const project = await prepared(scenario, false);
  expect(await run(scenario, project)).toBe(scenario.clean);
  return { project, act: () => project.undo() };
};

const ACTIONS: readonly (readonly [string, () => Promise<PreparedAction>])[] = [
  ['a pull', bringIn(PULL)],
  ['a branch switch', bringIn(SWITCH)],
  ['completing a conflicted pull', complete(PULL)],
  ['completing a conflicted branch switch', complete(SWITCH)],
  ['undoing a pull', undo(PULL)],
  ['undoing a branch switch', undo(SWITCH)],
  [
    'discarding changes',
    async () => {
      const project = await prepared(PULL, true);
      return { project, act: () => project.discardEverything() };
    },
  ],
];

/** Runs an action during which every change after the first `changes` fails. Returns whether one did. */
async function actWhileChangesFail({ project, act }: PreparedAction, changes: number): Promise<boolean> {
  let left = changes;
  let hasFailed = false;
  project.onChange = () => {
    left -= 1;
    if (left >= 0) return;
    hasFailed = true;
    throw new Error('the database is away');
  };
  // How it reports the failure is not what matters here.
  await act().catch(() => undefined);
  project.onChange = () => undefined;
  return hasFailed;
}

/** What each action makes of the project when nothing goes wrong, without commit ids that depend on the time. */
async function undisturbedState(prepare: () => Promise<PreparedAction>) {
  const { project, act } = await prepare();
  await act();
  return { ...(await project.state()), head: '' };
}

describe.each(ACTIONS)('%s whose changes do not all reach the project', (_name, prepare) => {
  it('is finished from wherever it stopped, with nothing half changed and the project free again', async () => {
    const expected = await undisturbedState(prepare);
    let hasFailed = true;
    for (let changes = 0; hasFailed; changes += 5) {
      const action = await prepare();
      const { project } = action;
      hasFailed = await actWhileChangesFail(action, changes);
      if (!hasFailed) break;

      const left = await project.operations.findActiveOperation(project.projectId);
      expect([changes, left?.state]).toEqual([changes, 'RUNNING']);
      await project.pickUp();

      const state = { ...(await project.state()), head: '' };
      expect([changes, state]).toEqual([changes, expected]);
      expect(state.shownFiles).toEqual(Object.keys(state.contents).toSorted());
      expect(await project.operations.findActiveOperation(project.projectId)).toBeNull();
    }
  }, 600_000);

  it('keeps what somebody wrote before it was picked up', async () => {
    const action = await prepare();
    const { project } = action;
    await actWhileChangesFail(action, 4);
    await project.write('other-conflict.adoc', 'written in the meantime\n');

    await project.pickUp();

    const { contents, shownFiles } = await project.state();
    expect(contents['other-conflict.adoc']).toBe('written in the meantime\n');
    expect(shownFiles).toEqual(Object.keys(contents).toSorted());
  });
});

describe.each([
  ['pull', PULL],
  ['branch switch', SWITCH],
] as const)('a %s finished after its changes did not all reach the project', (_name, scenario) => {
  it('can be undone like any other', async () => {
    const project = await prepared(scenario, false);
    const before = await project.state();
    await actWhileChangesFail({ project, act: () => run(scenario, project) }, 4);
    expect(await project.pickUp()).toBe(scenario.clean);

    expect(await project.undo()).toMatchObject({ success: true });

    expect(await project.state()).toEqual(before);
  });

  it('is taken back first when one of its files was edited meanwhile, and then brings both in', async () => {
    const project = await prepared(scenario, false);
    await actWhileChangesFail({ project, act: () => run(scenario, project) }, 4);
    await project.write('incoming-edit.adoc', text({ 0: 'one, written meanwhile' }));

    expect(await project.pickUp()).toBe(scenario.clean);

    const { contents, shownFiles } = await project.state();
    expect(contents['incoming-edit.adoc']).toBe(text({ 0: 'one, written meanwhile', 6: 'seven, theirs' }));
    expect(shownFiles).toEqual(Object.keys(contents).toSorted());
  });
});

describe('a discard that is cut short', () => {
  it('is taken back when one of its files was edited since, because nobody agreed to lose that', async () => {
    const project = await prepared(PULL, true);
    const before = await project.state();
    await actWhileChangesFail({ project, act: () => project.discardEverything() }, 1);
    await project.write('mine.adoc', 'written in the meantime\n');

    expect(await project.pickUp()).toBe('failed');

    const after = await project.state();
    expect(after).toEqual({ ...before, contents: { ...before.contents, 'mine.adoc': 'written in the meantime\n' } });
    expect(await git(project.cwd, ['stash', 'list'])).toBe('');
  });
});
