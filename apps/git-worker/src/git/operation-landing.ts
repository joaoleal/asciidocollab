import {
  LandingUnfinishedError,
  type ConflictStageStore,
  type ConflictUndoSnapshot,
  type GitCommitAuthor,
  type GitConflictResolutionChoice,
  type GitMergeConflictPath,
  type GitMergeFileChange,
  type GitOperationId,
  type GitOperationOutcomeState,
} from '@asciidocollab/domain';
import { BACKUP_REF_PREFIX } from './backup-references.js';
import { answerConflicts, combineCommits, readTreeEntries, replaceInTree, type TreeEntry } from './combined-merge.js';
import { holdsOnlyContentOf, landContentTree } from './content-landing.js';
import { listChangedPaths, readProjectContentTree, resolveTree, resolveTreeOrNull } from './content-trees.js';
import { SERVICE_COMMIT_IDENTITY, literalPathspecBatches, readRevParseAnswer, staysInsideWorkingTree } from './git-command-helpers.js';
import { computeMergeChanges } from './merge-changes.js';
import { pathExists, recoverInterruptedGitState } from './working-tree.js';
import { runGitCommand } from './run-git-command.js';
import { captureWorkInProgress, reinstateStagedChanges, type WorkInProgress } from './work-in-progress.js';

// Finishing a pull or branch switch whose conflicts have answers, and recovering one that was cut
// short. The whole result is worked out in git's object database first and recorded on the operation's
// snapshot; only then is the working tree turned into it. A crash therefore always finds either an
// untouched project, or a recorded result that can be finished or taken back.

/** The operation being finished or recovered. */
export interface OperationContext {
  /** The project's working tree. */
  readonly cwd: string;
  /** Keys the operation's snapshot, stages and backup ref. */
  readonly operationId: GitOperationId;
  /** Where the snapshot and stages are kept, or undefined when nothing keeps them. */
  readonly store: ConflictStageStore | undefined;
}

/** What is being combined with the project's present content. */
export type IncomingSide =
  | { readonly kind: 'pull'; readonly branch: string; readonly author: GitCommitAuthor }
  | { readonly kind: 'switch'; readonly branch: string };

/** An operation that went through: where it left the project and what that changed. */
export interface FinishedOperation {
  /** The commit the project is on now. */
  readonly headCommit: string;
  /** The branch it is on now. */
  readonly branch: string;
  /** All project content that differs from before. */
  readonly changes: readonly GitMergeFileChange[];
}

/** What became of an operation that was cut short: finished after all, or taken back. */
export type InterruptedOperation =
  | ({ readonly status: 'finished' } & FinishedOperation)
  | {
      readonly status: 'taken_back';
      /** What leads from the result, which may have been passed on already, back to the project as it is. */
      readonly changes: readonly GitMergeFileChange[];
    };

/** An operation that still needs answers: nothing in the project was touched. */
export interface UnansweredOperation {
  /** The conflicts needing an answer, or a new one. */
  readonly open: readonly GitMergeConflictPath[];
  /** Whether the operation's backup ref and snapshot agree, so that older undo points may go. */
  readonly undoPointRecorded: boolean;
}

/** How often finishing starts over because somebody saved a file while the result was worked out. */
const CONTENT_SETTLING_ATTEMPTS = 5;

async function revision(cwd: string, name: string): Promise<string> {
  const { stdout } = await runGitCommand(cwd, { command: 'rev-parse', flags: ['--verify'], positionals: [`${name}^{commit}`] });
  return readRevParseAnswer(stdout);
}

/** The branch `HEAD` is on, or null when it is detached. */
async function checkedOutBranch(cwd: string): Promise<string | null> {
  const { stdout } = await runGitCommand(cwd, { command: 'rev-parse', flags: ['--abbrev-ref', 'HEAD'] });
  const name = readRevParseAnswer(stdout);
  return name.length > 0 && name !== 'HEAD' ? name : null;
}

async function commitTree(
  cwd: string,
  tree: string,
  parents: readonly string[],
  message: string,
  identity: { readonly name: string; readonly email: string },
): Promise<string> {
  const { stdout } = await runGitCommand(cwd, {
    command: 'commit-tree',
    flags: [...parents.flatMap((parent) => ['-p', parent]), '-m', message],
    positionals: [tree],
    identity,
  });
  return readRevParseAnswer(stdout);
}

async function pointHeadAtBranch(cwd: string, branch: string): Promise<void> {
  await runGitCommand(cwd, { command: 'symbolic-ref', positionals: ['HEAD', `refs/heads/${branch}`] });
}

function isSwitch(snapshot: ConflictUndoSnapshot): boolean {
  return snapshot.sourceBranch !== undefined && snapshot.sourceBranch !== snapshot.branch;
}

/**
 * A snapshot's description of the state before its operation, without any trace of how far that got.
 *
 * @param snapshot - The snapshot as recorded.
 * @returns The part that is the same from the operation's first moment to its last.
 */
export function priorStateOf(snapshot: ConflictUndoSnapshot): ConflictUndoSnapshot {
  const { preOpHead, branch, sourceBranch, wipCommit } = snapshot;
  return {
    preOpHead,
    branch,
    ...(wipCommit === undefined ? {} : { wipCommit }),
    ...(sourceBranch === undefined ? {} : { sourceBranch }),
  };
}

/** Turns the project into the recorded result. Safe to repeat after it was cut short. */
async function land(
  { cwd, operationId, store }: OperationContext,
  snapshot: ConflictUndoSnapshot,
  result: GitOperationOutcomeState,
): Promise<FinishedOperation> {
  const before = await resolveTree(cwd, snapshot.wipCommit ?? snapshot.preOpHead);
  await landContentTree(cwd, [before], result.contentTree);
  await (isSwitch(snapshot)
    ? pointHeadAtBranch(cwd, snapshot.branch)
    : runGitCommand(cwd, { command: 'update-ref', positionals: ['HEAD', result.headCommit] }));
  const indexTree = snapshot.wipCommit === undefined ? null : await resolveTreeOrNull(cwd, `${snapshot.wipCommit}^2`);
  await reinstateStagedChanges(cwd, indexTree ?? snapshot.preOpHead, snapshot.preOpHead);
  for (const pathspecs of literalPathspecBatches(snapshot.discardedPaths ?? [])) {
    await runGitCommand(cwd, { command: 'reset', positionals: [result.contentTree, '--', ...pathspecs] });
  }

  const contentTree = await readProjectContentTree(cwd);
  if (store && contentTree !== result.contentTree && (await onlyIgnoresMore(cwd, result.contentTree, contentTree))) {
    await store.writeSnapshot(operationId, { ...snapshot, result: { ...result, contentTree } });
  }
  return { headCommit: result.headCommit, branch: snapshot.branch, changes: await computeMergeChanges(cwd, before, contentTree) };
}

/**
 * Whether the content differs from what was landed only by files that are there but ignored now, because
 * the operation brought in new ignore rules. An undo compares without them, so the record must as well.
 */
async function onlyIgnoresMore(cwd: string, landed: string, present: string): Promise<boolean> {
  const entries = await readTreeEntries(cwd, present);
  for (const filePath of await listChangedPaths(cwd, landed, present)) {
    if (entries.has(filePath) || !staysInsideWorkingTree(cwd, filePath)) return false;
    if (!(await pathExists(`${cwd}/${filePath}`))) return false;
  }
  return true;
}

/** Every tree a file of a half-finished operation may have its content from. */
async function contentSources(cwd: string, snapshot: ConflictUndoSnapshot): Promise<string[]> {
  const sources = [await resolveTree(cwd, 'HEAD'), await resolveTree(cwd, snapshot.preOpHead)];
  if (snapshot.result) return [...sources, snapshot.result.contentTree];
  // Where the operation re-applied the work itself, a file both sides changed holds their combination.
  try {
    const work = snapshot.wipCommit ?? snapshot.preOpHead;
    const combined = await (isSwitch(snapshot)
      ? combineForSwitch(cwd, snapshot.preOpHead, await revision(cwd, `refs/heads/${snapshot.branch}`), work)
      : combineCommits(cwd, work, await revision(cwd, `refs/remotes/origin/${snapshot.branch}`)));
    return [...sources, combined.tree];
  } catch {
    return sources;
  }
}

/** Merges the work, done on top of `head`, into the target branch, exactly as re-applying a stash does. */
async function combineForSwitch(cwd: string, head: string, target: string, work: string) {
  const ours = await commitTree(cwd, await resolveTree(cwd, target), [head], 'Branch being switched to', SERVICE_COMMIT_IDENTITY);
  return { ours, ...(await combineCommits(cwd, ours, work)) };
}

/**
 * Takes a half-finished operation back: the branch, commit, staging and content from before it, except
 * that files somebody edited since stay as they are.
 *
 * @param context - The operation.
 * @param snapshot - Its recorded state before, and its result when it got that far.
 * @param recordAfterwards - What to leave recorded once that is done; only the state before when left out.
 * @throws {GitProcessError} If a `git` step fails; calling this again continues.
 */
export async function rollBack(
  context: OperationContext,
  snapshot: ConflictUndoSnapshot,
  recordAfterwards?: ConflictUndoSnapshot,
): Promise<void> {
  const { cwd, operationId, store } = context;
  await recoverInterruptedGitState(cwd);
  await landContentTree(cwd, await contentSources(cwd, snapshot), await resolveTree(cwd, snapshot.wipCommit ?? snapshot.preOpHead));
  await (isSwitch(snapshot) && snapshot.sourceBranch !== undefined
    ? pointHeadAtBranch(cwd, snapshot.sourceBranch)
    : runGitCommand(cwd, { command: 'update-ref', positionals: ['HEAD', snapshot.preOpHead] }));
  const indexTree = snapshot.wipCommit === undefined ? null : await resolveTreeOrNull(cwd, `${snapshot.wipCommit}^2`);
  await runGitCommand(cwd, { command: 'read-tree', positionals: [indexTree ?? 'HEAD'] });
  if (snapshot.wipCommit !== undefined && (await revision(cwd, 'stash@{0}').catch(() => null)) === snapshot.wipCommit) {
    await runGitCommand(cwd, { command: 'stash', flags: ['drop'] });
  }
  const recorded = await store?.writeSnapshot(operationId, recordAfterwards ?? priorStateOf(snapshot));
  // Left at the old record it would merely be rolled back again, which changes nothing.
  if (recordAfterwards && recorded && !recorded.success) throw new Error('What became of the operation could not be recorded.');
}

/** What leads from the result of an operation that was taken back to the project's present content. */
async function changesBackFrom(cwd: string, takenBackTree: string): Promise<readonly GitMergeFileChange[]> {
  return computeMergeChanges(cwd, takenBackTree, await readProjectContentTree(cwd));
}

/**
 * Takes an operation back whose result may have been passed on already, and says what to pass on now.
 * Until the operation runs again, the result stays recorded, so that the same can be asked again.
 *
 * @param context - The operation.
 * @param snapshot - Its recorded state before, and its result.
 * @param result - That result.
 * @returns What leads from the result back to the project as it is now.
 * @throws {GitProcessError} If a `git` step fails; calling this again continues.
 */
export async function takeResultBack(
  context: OperationContext,
  snapshot: ConflictUndoSnapshot,
  result: GitOperationOutcomeState,
): Promise<readonly GitMergeFileChange[]> {
  await rollBack(context, snapshot, { ...priorStateOf(snapshot), takenBackTree: result.contentTree });
  return changesBackFrom(context.cwd, result.contentTree);
}

/**
 * Picks an operation up that was cut short, before it is run again. One whose result was recorded is
 * finished, unless somebody edited a file it changes in the meantime: then, as for one cut short
 * earlier, the project goes back to how it was, those edits included, so that it can run from the start.
 *
 * @param context - The operation.
 * @returns What became of it, or null when nothing it did can have been passed on and it has to (or may)
 *   run from the start.
 * @throws {GitProcessError} If a `git` step fails.
 */
export async function resumeInterrupted(context: OperationContext): Promise<InterruptedOperation | null> {
  const { cwd, operationId, store } = context;
  const stored = await store?.readSnapshot(operationId);
  if (stored && !stored.success) throw new Error('The recorded state of the operation could not be read.');
  const snapshot = stored?.value ?? null;
  if (snapshot === null) return null;
  if (snapshot.takenBackTree !== undefined) {
    return { status: 'taken_back', changes: await changesBackFrom(cwd, snapshot.takenBackTree) };
  }
  if (snapshot.result === undefined && snapshot.inProgress !== true) return null;
  await recoverInterruptedGitState(cwd);
  if (snapshot.result === undefined) {
    await rollBack(context, snapshot);
    return null;
  }
  const before = await resolveTree(cwd, snapshot.wipCommit ?? snapshot.preOpHead);
  if (await holdsOnlyContentOf(cwd, before, snapshot.result.contentTree)) {
    return { status: 'finished', ...(await land(context, snapshot, snapshot.result)) };
  }
  return { status: 'taken_back', changes: await takeResultBack(context, snapshot, snapshot.result) };
}

/** The result of combining everything: the commit to be on, and all content, uncommitted work included. */
type Combination = { readonly open: readonly GitMergeConflictPath[] } | { readonly open: null; readonly result: GitOperationOutcomeState };

async function combineSwitch(
  { cwd, operationId, store }: OperationContext,
  head: string,
  work: WorkInProgress | null,
  branch: string,
  choices: readonly GitConflictResolutionChoice[],
): Promise<Combination> {
  const target = await revision(cwd, `refs/heads/${branch}`);
  if (work === null) return { open: null, result: { headCommit: target, contentTree: await resolveTree(cwd, target) } };
  const combined = await combineForSwitch(cwd, head, target, work.commit);
  const answered = await answerConflicts(cwd, combined, { operationId, store, choices, ours: combined.ours, theirs: work.commit });
  if (answered.open !== null) return answered;
  return { open: null, result: { headCommit: target, contentTree: await replaceInTree(cwd, combined.tree, answered.answers) } };
}

/**
 * Combines a pull in one merge of everything the project holds, uncommitted work included, with the
 * remote: each file is asked about once, with the user's complete present version as their side. The
 * merge commit itself gets only committed content, plus the answers to conflicts between commits.
 */
async function combinePull(
  { cwd, operationId, store }: OperationContext,
  head: string,
  work: WorkInProgress | null,
  side: Extract<IncomingSide, { kind: 'pull' }>,
  choices: readonly GitConflictResolutionChoice[],
): Promise<Combination> {
  const remote = await revision(cwd, `refs/remotes/origin/${side.branch}`);
  const mine = work?.commit ?? head;
  const combined = await combineCommits(cwd, mine, remote);
  const answered = await answerConflicts(cwd, combined, { operationId, store, choices, ours: mine, theirs: remote });
  if (answered.open !== null) return answered;
  const contentTree = await replaceInTree(cwd, combined.tree, answered.answers);

  const { stdout } = await runGitCommand(cwd, { command: 'merge-base', positionals: [head, remote] });
  const shared = readRevParseAnswer(stdout);
  if (shared === remote || shared === head) {
    return { open: null, result: { headCommit: shared === remote ? head : remote, contentTree } };
  }
  const committed = await combineCommits(cwd, head, remote);
  const finalEntries = committed.conflicts.length === 0 ? null : await readTreeEntries(cwd, contentTree);
  const chosen = new Map(choices.map((choice) => [choice.path, choice.resolution]));
  const replacements = new Map<string, TreeEntry | null>();
  for (const { path: filePath, ours } of committed.conflicts) {
    // Keeping my version commits what I had committed; the rest of it stays uncommitted on top.
    const keepsMine = chosen.get(filePath) === 'ours' && answered.answers.has(filePath);
    replacements.set(filePath, keepsMine ? ours : (finalEntries?.get(filePath) ?? null));
  }
  const headCommit = await commitTree(
    cwd,
    await replaceInTree(cwd, committed.tree, replacements),
    [head, remote],
    `Merge remote-tracking branch 'origin/${side.branch}'`,
    side.author,
  );
  return { open: null, result: { headCommit, contentTree } };
}

/**
 * Combines the project's present content with the incoming side using the answers given so far, and
 * either lands the complete result or, when an answer is missing or no longer fits, leaves the project
 * untouched and reports what to ask. All uncommitted work is pinned under the operation's backup ref
 * first; a landing that fails is taken back.
 *
 * @param context - The operation.
 * @param incoming - The remote branch being pulled or the branch being switched to.
 * @param choices - The answers so far.
 * @returns The finished operation, or the conflicts to ask about.
 * @throws {GitProcessError} If a `git` step fails.
 * @throws {ConflictNotRecordedError} If the conflicts can not be recorded for the user.
 * @throws {LandingUnfinishedError} If a landing that failed could not be taken back either.
 */
export async function finishOrAsk(
  context: OperationContext,
  incoming: IncomingSide,
  choices: readonly GitConflictResolutionChoice[],
): Promise<FinishedOperation | UnansweredOperation> {
  const { cwd, operationId, store } = context;
  for (let attempt = 1; attempt <= CONTENT_SETTLING_ATTEMPTS; attempt += 1) {
    const head = await revision(cwd, 'HEAD');
    const sourceBranch = incoming.kind === 'switch' ? await checkedOutBranch(cwd) : null;
    const work = await captureWorkInProgress(cwd, head, []);
    await runGitCommand(cwd, {
      command: 'update-ref',
      positionals: [`${BACKUP_REF_PREFIX}${operationId.value}`, work?.commit ?? head],
    });
    const prior: ConflictUndoSnapshot = {
      preOpHead: head,
      branch: incoming.branch,
      ...(work === null ? {} : { wipCommit: work.commit }),
      ...(sourceBranch === null ? {} : { sourceBranch }),
    };
    const combination =
      incoming.kind === 'switch'
        ? await combineSwitch(context, head, work, incoming.branch, choices)
        : await combinePull(context, head, work, incoming, choices);
    if (combination.open !== null) {
      const recorded = await store?.writeSnapshot(operationId, prior);
      return { open: combination.open, undoPointRecorded: recorded?.success === true };
    }

    // Somebody's save since the work was captured would otherwise be missing from the result.
    if ((await readProjectContentTree(cwd)) !== (work?.tree ?? (await resolveTree(cwd, head)))) continue;
    const recorded = await store?.writeSnapshot(operationId, { ...prior, result: combination.result });
    if (recorded && !recorded.success) throw new Error('The result of the operation could not be recorded.');
    try {
      return await land(context, { ...prior, result: combination.result }, combination.result);
    } catch (error) {
      await rollBack(context, { ...prior, result: combination.result }).catch(() => {
        throw new LandingUnfinishedError();
      });
      throw error;
    }
  }
  throw new Error('The project kept changing while the operation was being finished.');
}
