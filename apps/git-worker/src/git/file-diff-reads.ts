import { lstat, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import {
  GitCommandFailedError,
  type GitChangedFile,
  type GitFileVersion,
  type GitFileVersions,
  type GitListChangedFilesInput,
  type GitPendingChangeType,
  type GitReadFileVersionsInput,
  type ProjectId,
  type Result,
} from '@asciidocollab/domain';
import { escapesWorkingRoot, staysInsideWorkingTree } from './git-command-helpers.js';
import { runGitCommand, runGitCommandForBytes } from './run-git-command.js';
import { resolveWorkingTreePath } from './working-tree.js';

/** How far into a file git itself looks for a NUL byte when deciding whether it is binary. */
const BINARY_SNIFF_BYTES = 8000;

/** `git diff --name-status` letters this reader reports, mapped to the domain's change kinds. */
const STATUS_LETTERS: Readonly<Record<string, GitPendingChangeType>> = {
  A: 'added',
  M: 'modified',
  D: 'removed',
  // A type change (say, a file that became a symlink) and an unmerged path are both still "this
  // file differs" to someone reading a diff.
  T: 'modified',
  U: 'modified',
  R: 'renamed',
  C: 'copied',
};

/**
 * Parses `git diff --name-status -z` / `git diff-tree --name-status -z` output: NUL-separated
 * fields, each entry a status token (`M`, `A`, `D`, `T`, `U`, or `R`/`C` followed by a similarity
 * score) then one path — or, for a rename or copy, the source path and then the destination. An
 * unrecognised status letter is skipped together with its path.
 *
 * @param stdout - The command's raw output.
 * @returns The changed files, in output order.
 */
export function parseNameStatusOutput(stdout: string): GitChangedFile[] {
  const fields = stdout.split('\0');
  const files: GitChangedFile[] = [];
  let index = 0;
  while (index < fields.length) {
    const status = fields[index];
    index += 1;
    if (status === '') continue;
    const letter = status.charAt(0);
    const changeType = STATUS_LETTERS[letter];
    if (letter === 'R' || letter === 'C') {
      const oldPath = fields[index];
      const newPath = fields[index + 1];
      index += 2;
      if (changeType && oldPath && newPath) files.push({ path: newPath, oldPath, changeType });
      continue;
    }
    const filePath = fields[index];
    index += 1;
    if (changeType && filePath) files.push({ path: filePath, changeType });
  }
  return files;
}

/** Orders changed files by path, the order a file list beside a diff reads naturally in. */
function byPath(left: GitChangedFile, right: GitChangedFile): number {
  if (left.path < right.path) return -1;
  return left.path > right.path ? 1 : 0;
}

/**
 * Classifies a side's bytes the way a diff viewer needs: text only when it carries no NUL byte in
 * the region git itself sniffs AND decodes as UTF-8 — anything else could not be shown as lines.
 */
function classifyBytes(bytes: Buffer): GitFileVersion {
  if (bytes.subarray(0, BINARY_SNIFF_BYTES).includes(0)) return { kind: 'binary' };
  try {
    return { kind: 'text', content: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  } catch {
    return { kind: 'binary' };
  }
}

/**
 * Reads what a two-document diff viewer needs from a project's repository: the files a commit (or
 * the working tree) changed, and both full sides of one of them. Purely local reads — no network.
 *
 * Every commit and path arrives as a positional after `--end-of-options`; a commit is resolved to a
 * commit object (`<rev>^{commit}`) before use, so nothing but an existing commit is ever read.
 */
export class FileDiffReads {
  /** @param storageRoot - Root directory for per-project storage (see {@link resolveWorkingTreePath}). */
  constructor(private readonly storageRoot: string) {}

  /**
   * Lists the files `input.commit` changed against its first parent (a root commit against
   * nothing — every file added), or, with no commit, the working tree against HEAD with untracked,
   * non-ignored files reported as added. Renames are detected (`-M`).
   *
   * @param projectId - The project whose repository to read.
   * @param input - The commit to list, or nothing for the working tree.
   * @returns The changed files in path order; a `GitCommandFailedError` when the commit is unknown
   *   or a git command fails.
   */
  async listChangedFiles(
    projectId: ProjectId,
    input: GitListChangedFilesInput,
  ): Promise<Result<GitChangedFile[], GitCommandFailedError>> {
    const cwd = resolveWorkingTreePath(this.storageRoot, projectId);
    try {
      const files =
        input.commit === undefined ? await this.listWorkingTree(cwd) : await this.listCommit(cwd, input.commit);
      return { success: true, value: files.toSorted(byPath) };
    } catch {
      return { success: false, error: new GitCommandFailedError('The changed files could not be listed.') };
    }
  }

  /**
   * Reads both sides of one changed file: the commit's first parent and the commit (no old side for
   * a root commit), or HEAD and the working-tree file. Each side is absent, text, binary, or — when
   * its size alone exceeds `input.maxBytes` — too large, in which case its bytes are never read.
   *
   * @param projectId - The project whose repository to read.
   * @param input - The commit (or working tree), the path and its pre-change path, and the size cap.
   * @returns Both sides; a `GitCommandFailedError` when a path leaves the working tree, the commit is
   *   unknown, or a git command fails.
   */
  async readFileVersions(
    projectId: ProjectId,
    input: GitReadFileVersionsInput,
  ): Promise<Result<GitFileVersions, GitCommandFailedError>> {
    const failure: Result<GitFileVersions, GitCommandFailedError> = {
      success: false,
      error: new GitCommandFailedError('The file could not be read for a diff.'),
    };
    const cwd = resolveWorkingTreePath(this.storageRoot, projectId);
    const oldPath = input.oldPath ?? input.path;
    if (!staysInsideWorkingTree(cwd, input.path) || !staysInsideWorkingTree(cwd, oldPath)) return failure;

    try {
      if (input.commit !== undefined) {
        const commit = await this.resolveCommit(cwd, input.commit);
        const parent = await this.firstParent(cwd, commit);
        const oldSide: GitFileVersion =
          parent === null ? { kind: 'absent' } : await this.readBlob(cwd, parent, oldPath, input.maxBytes);
        const newSide = await this.readBlob(cwd, commit, input.path, input.maxBytes);
        return { success: true, value: { old: oldSide, new: newSide } };
      }

      const hasHead = await this.hasHead(cwd);
      const oldSide: GitFileVersion = hasHead
        ? await this.readBlob(cwd, 'HEAD', oldPath, input.maxBytes)
        : { kind: 'absent' };
      const newSide = await this.readWorkingTreeFile(cwd, input.path, input.maxBytes);
      return { success: true, value: { old: oldSide, new: newSide } };
    } catch {
      return failure;
    }
  }

  /** Lists one commit's changes against its first parent, or the whole tree for a root commit. */
  private async listCommit(cwd: string, requested: string): Promise<GitChangedFile[]> {
    const commit = await this.resolveCommit(cwd, requested);
    const parent = await this.firstParent(cwd, commit);
    const { stdout } = await runGitCommand(cwd, {
      command: 'diff-tree',
      flags: ['-r', '-z', '-M', '--name-status', '--no-commit-id', ...(parent === null ? ['--root'] : [])],
      positionals: parent === null ? [commit] : [parent, commit],
    });
    return parseNameStatusOutput(stdout);
  }

  /** Lists the working tree's changes against HEAD, untracked files as added. */
  private async listWorkingTree(cwd: string): Promise<GitChangedFile[]> {
    if (!(await this.hasHead(cwd))) {
      const { stdout } = await runGitCommand(cwd, {
        command: 'ls-files',
        flags: ['-z', '--cached', '--others', '--exclude-standard'],
      });
      return this.asAdded(stdout);
    }
    const tracked = await runGitCommand(cwd, {
      command: 'diff',
      flags: ['-z', '-M', '--name-status'],
      positionals: ['HEAD', '--'],
    });
    const untracked = await runGitCommand(cwd, {
      command: 'ls-files',
      flags: ['-z', '--others', '--exclude-standard'],
    });
    return [...parseNameStatusOutput(tracked.stdout), ...this.asAdded(untracked.stdout)];
  }

  /** Turns `ls-files -z` output into added-file entries. */
  private asAdded(stdout: string): GitChangedFile[] {
    return stdout
      .split('\0')
      .filter((entry) => entry.length > 0)
      .map((entry) => ({ path: entry, changeType: 'added' }));
  }

  /** Resolves a requested commit to its full object name, throwing when it names no commit. */
  private async resolveCommit(cwd: string, requested: string): Promise<string> {
    const { stdout } = await runGitCommand(cwd, {
      command: 'rev-parse',
      flags: ['--verify', '-q'],
      positionals: [`${requested}^{commit}`],
    });
    return stdout.trim();
  }

  /** The commit's first parent, or null for a root commit. */
  private async firstParent(cwd: string, commit: string): Promise<string | null> {
    const { stdout } = await runGitCommand(cwd, {
      command: 'rev-list',
      flags: ['--parents', '-n', '1'],
      positionals: [commit],
    });
    const [, parent] = stdout.trim().split(' ');
    return parent && parent.length > 0 ? parent : null;
  }

  /** Whether the repository has any commit yet. */
  private async hasHead(cwd: string): Promise<boolean> {
    return runGitCommand(cwd, { command: 'rev-parse', flags: ['--verify', '-q'], positionals: ['HEAD'] })
      .then(() => true)
      .catch(() => false);
  }

  /** Reads `<rev>:<path>`, sizing it first so an oversized blob is never loaded. */
  private async readBlob(cwd: string, rev: string, filePath: string, maxBytes: number): Promise<GitFileVersion> {
    const object = `${rev}:${filePath}`;
    let size: number;
    try {
      const { stdout } = await runGitCommand(cwd, { command: 'cat-file', flags: ['-s'], positionals: [object] });
      size = Number.parseInt(stdout.trim(), 10);
    } catch {
      // The path does not exist in that commit's tree.
      return { kind: 'absent' };
    }
    if (size > maxBytes) return { kind: 'tooLarge' };
    return classifyBytes(await runGitCommandForBytes(cwd, { command: 'cat-file', flags: ['blob'], positionals: [object] }));
  }

  /**
   * Reads a working-tree file, refusing (by throwing) one whose real location is outside the
   * working tree — a symlinked directory along the path must not let a diff read the host's files.
   */
  private async readWorkingTreeFile(cwd: string, filePath: string, maxBytes: number): Promise<GitFileVersion> {
    const absolute = path.join(cwd, filePath);
    let real: string;
    try {
      real = await realpath(absolute);
    } catch {
      return { kind: 'absent' };
    }
    const root = await realpath(cwd);
    if (escapesWorkingRoot(path.relative(root, real))) {
      throw new GitCommandFailedError('The file is outside the working tree.');
    }
    const stats = await lstat(real);
    if (stats.isDirectory()) return { kind: 'absent' };
    if (!stats.isFile()) return { kind: 'binary' };
    if (stats.size > maxBytes) return { kind: 'tooLarge' };
    return classifyBytes(await readFile(real));
  }
}
