import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { GitOperationId } from '@asciidocollab/domain';
import { git, type LiveProject } from './live-project.js';

// A pull and a branch switch whose incoming side and whose uncommitted work cover every shape a file can
// change in, with exactly one collision, for tests of what completing such an operation must preserve.

const LINES = ['one', 'two', 'three', 'four', 'five', 'six', 'seven'];

/** A seven-line text with some lines replaced. */
export function text(changes: Record<number, string> = {}): string {
  return LINES.map((line, index) => `${changes[index] ?? line}\n`).join('');
}

/** What both sides start from. */
export const BASE_FILES = {
  'conflict.adoc': text(),
  'other-conflict.adoc': text(),
  'both.adoc': text(),
  'incoming-edit.adoc': text(),
  'incoming-gone.adoc': 'deleted by the other side\n',
  'old-name.adoc': `${text()}renamed by the other side\n`,
  'mine.adoc': 'committed\n',
  'doomed.adoc': 'deleted by me\n',
  'staged.adoc': 'committed\n',
};

/** What the other side (the remote, or the target branch) did. */
export async function incomingWork(cwd: string): Promise<void> {
  await writeFile(path.join(cwd, 'conflict.adoc'), text({ 3: 'four, theirs' }));
  await writeFile(path.join(cwd, 'both.adoc'), text({ 0: 'one, theirs' }));
  await writeFile(path.join(cwd, 'incoming-edit.adoc'), text({ 6: 'seven, theirs' }));
  await rm(path.join(cwd, 'incoming-gone.adoc'));
  await rename(path.join(cwd, 'old-name.adoc'), path.join(cwd, 'new-name.adoc'));
  await mkdir(path.join(cwd, 'chapters'));
  await writeFile(path.join(cwd, 'chapters', 'incoming.adoc'), 'added by the other side\n');
}

/** Every shape of uncommitted work, one of which collides with {@link incomingWork}. */
export async function leaveUncommittedWork(project: LiveProject): Promise<void> {
  await project.write('conflict.adoc', text({ 3: 'four, mine' }));
  await project.write('both.adoc', text({ 6: 'seven, mine' }));
  await project.write('mine.adoc', 'uncommitted\n');
  await project.write('draft.adoc', 'untracked\n');
  await project.remove('doomed.adoc');
  await project.write('staged.adoc', 'staged\n');
  await git(project.cwd, ['add', 'staged.adoc']);
  await project.write('staged.adoc', 'staged, then edited again\n');
}

/** Everything but the conflicting file, once both sides are in. */
export const COMBINED_FILES = {
  'other-conflict.adoc': text(),
  'both.adoc': text({ 0: 'one, theirs', 6: 'seven, mine' }),
  'incoming-edit.adoc': text({ 6: 'seven, theirs' }),
  'new-name.adoc': BASE_FILES['old-name.adoc'],
  'chapters/incoming.adoc': 'added by the other side\n',
  'mine.adoc': 'uncommitted\n',
  'draft.adoc': 'untracked\n',
  'staged.adoc': 'staged, then edited again\n',
};

/** One of the two operations that can pause on a conflict. */
export interface Scenario {
  /**
   * Has the other side do its work.
   *
   * @param project - The project whose other side it is.
   * @param edit - Changes the files in a checkout of that side.
   * @returns Once the work is there to be brought in.
   */
  prepare(project: LiveProject, edit: (cwd: string) => Promise<void>): Promise<void>;
  /**
   * Queues and claims the operation.
   *
   * @param project - The project it is for.
   * @returns The claimed operation.
   */
  claim(project: LiveProject): Promise<GitOperationId>;
  /**
   * Has the worker run the claimed operation.
   *
   * @param project - The project it is for.
   * @param operationId - What {@link Scenario.claim} claimed.
   * @returns How it ended.
   */
  runClaimed(project: LiveProject, operationId: GitOperationId): Promise<string>;
  /** How it ends when nothing collides. */
  readonly clean: string;
  /** The choice that keeps the project's own version. */
  readonly keepMine: 'ours' | 'theirs';
  /** The branch the project ends on. */
  readonly endsOn: string;
}

/** Switching to a branch whose work collides with uncommitted work. */
export const SWITCH: Scenario = {
  prepare: (project, edit) => project.commitElsewhere('feature', edit),
  claim: (project) => project.claim('BRANCH_SWITCH', 'feature'),
  runClaimed: (project, operationId) => project.runSwitch(operationId, 'feature'),
  clean: 'switched',
  keepMine: 'theirs',
  endsOn: 'feature',
};

/** Pulling remote work that collides with uncommitted work. */
export const PULL: Scenario = {
  prepare: async (project, edit) => {
    await project.commitElsewhere('remote-work', edit);
    await project.moveToRemote('remote-work');
  },
  claim: (project) => project.claim('PULL'),
  runClaimed: (project, operationId) => project.runPull(operationId),
  clean: 'merged',
  keepMine: 'ours',
  endsOn: 'main',
};

/** Claims and runs the operation in one go. */
export async function run(scenario: Scenario, project: LiveProject): Promise<string> {
  return scenario.runClaimed(project, await scenario.claim(project));
}
