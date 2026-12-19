import {
  BranchExistsOnRemoteError,
  GitCommandFailedError,
  type GitBranchList,
  type GitCreateBranchInput,
  type GitCreatedBranch,
  type ProjectId,
  type Result,
} from '@asciidocollab/domain';
import { readCurrentBranch, readUnbornBranch, referenceExists } from './git-command-helpers.js';
import { runGitCommand } from './run-git-command.js';
import { resolveWorkingTreePath } from './working-tree.js';

/** Names every ref below `prefix` without it. Git's own short names add to one that a tag shares. */
async function listReferenceNames(cwd: string, prefix: string): Promise<string[]> {
  const { stdout } = await runGitCommand(cwd, { command: 'for-each-ref', flags: ['--format=%(refname)', prefix] });
  return stdout
    .split('\n')
    .filter((line) => line.startsWith(prefix))
    .map((line) => line.slice(prefix.length));
}

/**
 * Local branch-management git operations: enumerating a project's local branches and creating a new
 * one from the current tip. Both touch no network — purely local reads/writes against the project's
 * own working tree.
 */
export class BranchOps {
  /**
   * @param storageRoot - Root directory for per-project storage (see {@link resolveWorkingTreePath}).
   */
  constructor(private readonly storageRoot: string) {}

  /**
   * Lists the project's local branches, which one is currently checked out, and the remote's branches
   * that have no local counterpart yet, as of the last fetch. Touches no network.
   *
   * HEAD's symbolic ref names the checked-out branch, so one that has no commit yet is found too (and
   * added to the list).
   *
   * @param projectId - The project whose working tree to list branches for.
   * @returns The current branch and the names of the local and remote branches; a `GitCommandFailedError` (generic
   *   message) when the underlying git command fails.
   */
  async listBranches(projectId: ProjectId): Promise<Result<GitBranchList, GitCommandFailedError>> {
    const cwd = resolveWorkingTreePath(this.storageRoot, projectId);

    try {
      // A branch with no commit yet (a project connected to an empty remote) is still the current
      // branch, and listed as one, although `rev-parse HEAD` cannot resolve it.
      const unborn = await readUnbornBranch(cwd);
      const current = unborn ?? (await readCurrentBranch(cwd)) ?? 'HEAD';

      const branches = await listReferenceNames(cwd, 'refs/heads/');
      if (unborn !== null && !branches.includes(unborn)) branches.push(unborn);
      const local = new Set(branches);
      const onRemote = await listReferenceNames(cwd, 'refs/remotes/origin/');
      // `origin/HEAD` only says which branch is the remote's default.
      const remoteBranches = onRemote.filter((name) => name !== 'HEAD' && !local.has(name));

      return { success: true, value: { current, branches, remoteBranches } };
    } catch {
      return { success: false, error: new GitCommandFailedError('The project branches could not be listed.') };
    }
  }

  /**
   * Creates a new local branch from the current branch tip WITHOUT switching to it (HEAD unchanged).
   * Touches no network. A name the remote already has is refused: the new branch would start from the
   * wrong commit, so that its first push is rejected and a pull mixes two unrelated branches. "Already
   * has" means what the last fetch saw, or `input.remoteBranches` when the caller just asked the remote.
   *
   * `git branch <name>` with `name` as a positional AFTER `--end-of-options` (the option-injection
   * guard `runGitCommand` applies to every positional), so a name beginning with `-` can never be
   * reparsed as a flag. The name is not validated here: a duplicate name, or one git rejects as an
   * invalid ref name, exits non-zero and becomes a generic `GitCommandFailedError`.
   *
   * @param projectId - The project whose working tree to create the branch in.
   * @param input - The new branch's name.
   * @returns The created branch on success; a `GitCommandFailedError` (generic message) when the
   *   underlying git command fails (a duplicate or invalid name); a `BranchExistsOnRemoteError` when
   *   the remote has a branch of that name and the project does not.
   */
  async createBranch(
    projectId: ProjectId,
    input: GitCreateBranchInput,
  ): Promise<Result<GitCreatedBranch, GitCommandFailedError | BranchExistsOnRemoteError>> {
    const cwd = resolveWorkingTreePath(this.storageRoot, projectId);

    try {
      if (
        !(await referenceExists(cwd, `refs/heads/${input.name}`)) &&
        ((input.remoteBranches?.includes(input.name) ?? false) ||
          (await referenceExists(cwd, `refs/remotes/origin/${input.name}`)))
      ) {
        return { success: false, error: new BranchExistsOnRemoteError() };
      }
      await runGitCommand(cwd, { command: 'branch', positionals: [input.name] });
      return { success: true, value: { name: input.name } };
    } catch {
      return { success: false, error: new GitCommandFailedError('The branch could not be created.') };
    }
  }
}
