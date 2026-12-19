import { jest } from '@jest/globals';
import type { ConflictStageStore } from '@asciidocollab/domain';
import type { Scenario } from './helpers/conflict-scenarios.js';
import type { LiveProject } from './helpers/live-project.js';

// A worker can die at any moment. The process is simulated as stopping for good right before its N-th
// git command or write to the conflict store: that call, and everything after it, never returns. A
// restarted worker then finds the operation still running, reclaims it and runs it again, as the queue
// does. Whatever N was, nothing may be lost and the operation must still be finishable and undoable.
//
// Native ESM: the command runner is replaced before anything that uses it is loaded.

const actual = await import('../src/git/run-git-command.js');
const actualOs = await import('node:os');
const { createTestTemporaryDirectory } = await import('./helpers/temporary-directory.js');

/** Where the simulated process puts its scratch files: dying, it can not remove them itself. */
let scratchDirectory: string | null = null;

/** How many more steps the simulated process takes; endless unless a test is counting down. */
let stepsLeft = Number.POSITIVE_INFINITY;
let died: () => void = () => undefined;

/** Counts a step, or stops the simulated process: its promise never settles. */
async function step(): Promise<void> {
  if (stepsLeft <= 0) {
    died();
    await new Promise<never>(() => undefined);
  }
  stepsLeft -= 1;
}

jest.unstable_mockModule('../src/git/run-git-command.js', () => ({
  ...actual,
  runGitCommand: async (...call: Parameters<typeof actual.runGitCommand>) => {
    await step();
    return actual.runGitCommand(...call);
  },
  runGitCommandForBytes: async (...call: Parameters<typeof actual.runGitCommandForBytes>) => {
    await step();
    return actual.runGitCommandForBytes(...call);
  },
}));

jest.unstable_mockModule('node:os', () => ({ ...actualOs, tmpdir: () => scratchDirectory ?? actualOs.tmpdir() }));

const { LiveProject: Project } = await import('./helpers/live-project.js');
const { BASE_FILES, COMBINED_FILES, PULL, SWITCH, incomingWork, leaveUncommittedWork, run, text } = await import(
  './helpers/conflict-scenarios.js'
);

function countingWrites(store: ConflictStageStore): ConflictStageStore {
  return {
    writeSnapshot: async (...call) => {
      await step();
      return store.writeSnapshot(...call);
    },
    writeStages: async (...call) => {
      await step();
      return store.writeStages(...call);
    },
    writeMerged: (...call) => store.writeMerged(...call),
    readSnapshot: (...call) => store.readSnapshot(...call),
    readStages: (...call) => store.readStages(...call),
    readMerged: (...call) => store.readMerged(...call),
    clear: (...call) => store.clear(...call),
  };
}

/** Runs `work` in a process that dies after `steps` steps. Returns whether it got to die. */
async function dieAfter(steps: number, project: LiveProject, work: () => Promise<unknown>): Promise<boolean> {
  const death = new Promise<'died'>((resolve) => {
    died = () => resolve('died');
  });
  scratchDirectory = await createTestTemporaryDirectory('git-worker-test-dying-process-');
  project.restart(countingWrites);
  project.onLanding = step;
  stepsLeft = steps;
  try {
    return (await Promise.race([death, work()])) === 'died';
  } finally {
    scratchDirectory = null;
    stepsLeft = Number.POSITIVE_INFINITY;
    project.onLanding = async () => undefined;
    project.restart();
  }
}

/** Every how many steps the process is made to die. Each step takes a whole project to check. */
const STRIDE = Number(process.env.CRASH_TEST_STRIDE ?? 7);

/** Calls `check` with a process that dies after ever more steps, until it survives. */
async function forEveryMomentOfDeath(check: (steps: number) => Promise<boolean>): Promise<void> {
  for (let steps = 0; ; steps += STRIDE) {
    if (!(await check(steps))) return;
  }
}

async function prepare(scenario: Scenario, collides: boolean) {
  const project = await Project.create(BASE_FILES);
  await scenario.prepare(project, incomingWork);
  await leaveUncommittedWork(project);
  if (!collides) await project.write('conflict.adoc', text());
  return { project, before: await project.state() };
}

describe.each<[string, Scenario]>([
  ['branch switch', SWITCH],
  ['pull', PULL],
])('a worker that dies during a %s', (_name, scenario) => {
  it('leaves one that can be run again to the same end, and undone', async () => {
    await forEveryMomentOfDeath(async (steps) => {
      const { project, before } = await prepare(scenario, false);
      const operationId = await scenario.claim(project);
      const crashed = await dieAfter(steps, project, () => scenario.runClaimed(project, operationId));

      if (crashed) expect([steps, await scenario.runClaimed(project, operationId)]).toEqual([steps, scenario.clean]);

      const after = await project.state();
      expect([steps, after.contents]).toEqual([steps, { ...COMBINED_FILES, 'conflict.adoc': text({ 3: 'four, theirs' }) }]);
      expect(after.shownFiles).toEqual(Object.keys(after.contents).toSorted());
      expect(after).toMatchObject({ branch: scenario.endsOn, shownBranch: scenario.endsOn });
      expect([steps, await project.undo()]).toMatchObject([steps, { success: true }]);
      expect([steps, await project.state()]).toEqual([steps, before]);
      return crashed;
    });
  }, 600_000);

  it('leaves one that still pauses on its conflicts, with the project as it was', async () => {
    await forEveryMomentOfDeath(async (steps) => {
      const { project, before } = await prepare(scenario, true);
      const operationId = await scenario.claim(project);
      const crashed = await dieAfter(steps, project, () => scenario.runClaimed(project, operationId));

      if (crashed) expect([steps, await scenario.runClaimed(project, operationId)]).toEqual([steps, 'awaiting_conflict']);

      expect([steps, await project.state()]).toEqual([steps, before]);
      expect(await project.unresolved()).toEqual(['conflict.adoc']);
      return crashed;
    });
  }, 600_000);

  it('while completing it leaves one that ends with everything in place, or asks again', async () => {
    await forEveryMomentOfDeath(async (steps) => {
      const { project, before } = await prepare(scenario, true);
      const operationId = await scenario.claim(project);
      expect(await scenario.runClaimed(project, operationId)).toBe('awaiting_conflict');
      await project.resolve('conflict.adoc', 'merged', 'both\n');
      const crashed = await dieAfter(steps, project, () => project.complete());

      if (crashed) {
        const outcome = await scenario.runClaimed(project, operationId);
        if (outcome !== scenario.clean) {
          expect([steps, outcome, await project.state()]).toEqual([steps, 'awaiting_conflict', before]);
          await project.resolve('conflict.adoc', 'merged', 'both\n');
          expect([steps, await project.complete()]).toMatchObject([steps, { success: true }]);
        }
      }

      const after = await project.state();
      expect([steps, after.contents]).toEqual([steps, { ...COMBINED_FILES, 'conflict.adoc': 'both\n' }]);
      expect(after.shownFiles).toEqual(Object.keys(after.contents).toSorted());
      expect(after).toMatchObject({ branch: scenario.endsOn, shownBranch: scenario.endsOn });
      expect([steps, await project.undo()]).toMatchObject([steps, { success: true }]);
      expect([steps, await project.state()]).toEqual([steps, before]);
      return crashed;
    });
  }, 600_000);

  it('keeps what somebody edited before the operation is picked up again', async () => {
    await forEveryMomentOfDeath(async (steps) => {
      const { project } = await prepare(scenario, true);
      expect(await run(scenario, project)).toBe('awaiting_conflict');
      const paused = await project.operations.findActiveOperation(project.projectId);
      if (!paused) throw new Error('expected a paused operation');
      await project.resolve('conflict.adoc', 'merged', 'both\n');
      const crashed = await dieAfter(steps, project, () => project.complete());
      if (!crashed) return false;

      await project.write('mine.adoc', 'written after the crash\n');
      const outcome = await scenario.runClaimed(project, paused.id);
      if (outcome === 'awaiting_conflict') {
        await project.resolve('conflict.adoc', 'merged', 'both\n');
        expect([steps, await project.complete()]).toMatchObject([steps, { success: true }]);
      }

      expect([steps, await project.contents()]).toEqual([
        steps,
        { ...COMBINED_FILES, 'conflict.adoc': 'both\n', 'mine.adoc': 'written after the crash\n' },
      ]);
      return true;
    });
  }, 600_000);
});

describe.each<[string, Scenario]>([
  ['branch switch', SWITCH],
  ['pull', PULL],
])('a worker that dies while undoing a %s', (_name, scenario) => {
  it('has either undone nothing, or finishes it when it is back', async () => {
    await forEveryMomentOfDeath(async (steps) => {
      const { project, before } = await prepare(scenario, false);
      expect(await run(scenario, project)).toBe(scenario.clean);
      const crashed = await dieAfter(steps, project, () => project.undo());

      const outcome = crashed ? await project.pickUp() : 'succeeded';
      if (outcome !== 'succeeded') expect([steps, await project.undo()]).toMatchObject([steps, { success: true }]);

      expect([steps, await project.state()]).toEqual([steps, before]);
      expect(await project.operations.findActiveOperation(project.projectId)).toBeNull();
      return crashed;
    });
  }, 600_000);
});

describe('a worker that dies while discarding', () => {
  it('has either discarded nothing, or finishes it when it is back', async () => {
    const undisturbed = await prepare(PULL, true);
    await undisturbed.project.discardEverything();
    const expected = await undisturbed.project.state();
    await forEveryMomentOfDeath(async (steps) => {
      const { project, before } = await prepare(PULL, true);
      const crashed = await dieAfter(steps, project, () => project.discardEverything());

      const outcome = crashed ? await project.pickUp() : 'succeeded';
      if (outcome !== 'succeeded') {
        expect([steps, await project.state()]).toEqual([steps, before]);
        await project.discardEverything();
      }

      expect([steps, await project.state()]).toEqual([steps, { ...expected, head: before.head }]);
      expect(await project.operations.findActiveOperation(project.projectId)).toBeNull();
      return crashed;
    });
  }, 600_000);
});
