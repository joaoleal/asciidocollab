import type {
  ChangedSinceOperationReason,
  ChangesSinceOperation,
  CommitSinceOperation,
  GitOperationOutcomeState,
} from '@asciidocollab/domain';
import { listChangedPaths } from './content-trees.js';
import { runGitCommand } from './run-git-command.js';

/** How many commits and how many paths a refusal names; the totals cover the rest. */
const LISTED_ENTRIES = 10;

/** How a project differs from the state an operation left it in. */
interface PresentState {
  /** What the operation left. */
  readonly result: GitOperationOutcomeState;
  /** Whether another branch is checked out now. */
  readonly branchChanged: boolean;
  /** The commit `HEAD` is on now. */
  readonly headCommit: string;
  /** The tree of all project content now. */
  readonly contentTree: string;
}

/** Reads the commits `HEAD` has that the operation's outcome lacks. */
async function readCommitsSince(
  cwd: string,
  from: string,
  to: string,
): Promise<{ commits: CommitSinceOperation[]; count: number }> {
  const range = `${from}..${to}`;
  const counted = await runGitCommand(cwd, { command: 'rev-list', flags: ['--count'], positionals: [range] });
  const listed = await runGitCommand(cwd, {
    command: 'log',
    flags: ['-z', '--format=%H%x1f%an%x1f%s', `--max-count=${LISTED_ENTRIES}`, '--no-show-signature'],
    positionals: [range],
  });
  const commits = listed.stdout
    .split('\0')
    .filter((record) => record.length > 0)
    .map((record) => {
      const [hash = '', authorName = '', subject = ''] = record.split('\u001F');
      return { hash: hash.trim(), authorName, subject };
    });
  return { commits, count: Number(counted.stdout.trim()) };
}

/**
 * Describes what happened in a project since an operation left it. Never fails: what can no longer be
 * listed (a commit or tree git has meanwhile pruned) is left out, since the refusal it explains
 * stands either way.
 *
 * @param cwd - The project's working tree.
 * @param present - The state the operation left and the state now.
 * @returns The commits and paths that changed since, and the weightiest reason to refuse.
 */
export async function describeChangesSince(cwd: string, present: PresentState): Promise<ChangesSinceOperation> {
  const { result, branchChanged, headCommit, contentTree } = present;
  const since =
    headCommit === result.headCommit
      ? { commits: [], count: 0 }
      : await readCommitsSince(cwd, result.headCommit, headCommit).catch(() => ({ commits: [], count: 0 }));
  const paths = await listChangedPaths(cwd, result.contentTree, contentTree).catch((): string[] => []);
  let reason: ChangedSinceOperationReason = 'files';
  if (headCommit !== result.headCommit) reason = 'commits';
  if (branchChanged) reason = 'branch';
  return {
    reason,
    commits: since.commits,
    commitCount: since.count,
    paths: paths.slice(0, LISTED_ENTRIES),
    pathCount: paths.length,
  };
}
