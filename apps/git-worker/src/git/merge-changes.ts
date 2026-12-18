import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  fitsEditableTextSize,
  isBinaryFormatPath,
  projectFileKind,
  type GitMergeFileChange,
  type GitSkippedEntryKind,
} from '@asciidocollab/domain';
import { guessMimeType } from './guess-mime-type.js';
import { isUnsmudgedLfsPointer } from './lfs-pointer.js';
import { mapBounded } from './map-bounded.js';
import { runGitCommand, runGitCommandForBytes } from './run-git-command.js';

/**
 * Reads a text file as it was at a commit or tree, with the same conversions a checkout applies. Null for
 * a file that could not be a document there (too large, a binary format, not text), and when the content
 * is not available here (large content not downloaded).
 *
 * The raw blob is looked at before the filtered one is read: filtering a Git LFS pointer fetches the
 * large file it stands for, which is done only when that file could be a document.
 */
async function readBase(workingDirectory: string, revision: string, filePath: string): Promise<Buffer | null> {
  if (isBinaryFormatPath(filePath)) return null;
  const object = `${revision}:${filePath}`;
  const { stdout: size } = await runGitCommand(workingDirectory, { command: 'cat-file', flags: ['-s'], positionals: [object] });
  if (!fitsEditableTextSize(filePath, Number(size.trim()))) return null;
  const raw = await runGitCommandForBytes(workingDirectory, { command: 'cat-file', flags: ['blob'], positionals: [object] });
  if (isUnsmudgedLfsPointer(raw)) {
    // The pointer records the size of the file it stands for; only one that could be a document is fetched.
    const stored = /^size (\d+)$/m.exec(raw.toString('utf8'));
    if (stored === null || !fitsEditableTextSize(filePath, Number(stored[1]))) return null;
  } else if (projectFileKind(filePath, raw) !== 'document') {
    return null;
  }
  const content = await runGitCommandForBytes(workingDirectory, {
    command: 'cat-file',
    flags: ['--filters'],
    positionals: [object],
  });
  return isUnsmudgedLfsPointer(content) || projectFileKind(filePath, content) !== 'document' ? null : content;
}

/** Adds to each change what the file held before it, for text that people edit together. */
function withBases(
  workingDirectory: string,
  revision: string,
  changes: readonly GitMergeFileChange[],
): Promise<GitMergeFileChange[]> {
  return mapBounded(changes, async (change) => {
    if (change.type === 'added' || change.type === 'skipped') return change;
    const base = await readBase(workingDirectory, revision, change.type === 'renamed' ? change.fromPath : change.path);
    return base === null ? change : { ...change, base };
  });
}

/** The mode git records for a submodule (a commit of another repository) and for a symbolic link. */
const SUBMODULE_MODE = '160000';
const SYMBOLIC_LINK_MODE = '120000';
/** The mode of a path a side of the diff does not have. */
const ABSENT_MODE = '000000';

/** What a tree entry of `mode` is to the project: a file, an entry it can not hold, or nothing at all. */
function entryOf(mode: string): 'file' | 'absent' | GitSkippedEntryKind {
  if (mode === SUBMODULE_MODE) return 'submodule';
  if (mode === SYMBOLIC_LINK_MODE) return 'symbolic_link';
  if (mode === ABSENT_MODE) return 'absent';
  return 'file';
}

/** One record of `git diff --raw -z`: the modes of both sides, the status letter and the path(s). */
interface RawDiffRecord {
  readonly before: 'file' | 'absent' | GitSkippedEntryKind;
  readonly after: 'file' | 'absent' | GitSkippedEntryKind;
  readonly status: string;
  readonly path: string;
  readonly toPath: string | null;
}

/** Splits `git diff --raw -z` output into its records. */
function parseRawDiff(stdout: string): RawDiffRecord[] {
  const tokens = stdout.split('\0');
  const records: RawDiffRecord[] = [];
  let index = 0;
  while (index < tokens.length) {
    const header = tokens[index];
    if (!header.startsWith(':')) {
      index += 1;
      continue;
    }
    const fields = header.slice(1).split(' ');
    const [beforeMode = '', afterMode = ''] = fields;
    const status = fields[4] ?? '';
    const twoPaths = status.startsWith('R') || status.startsWith('C');
    records.push({
      before: entryOf(beforeMode),
      after: entryOf(afterMode),
      status: status.charAt(0),
      path: tokens[index + 1] ?? '',
      toPath: twoPaths ? (tokens[index + 2] ?? '') : null,
    });
    index += twoPaths ? 3 : 2;
  }
  return records;
}

/**
 * The status letters `git diff --raw -M` emits for a change between two trees or a tree and the working
 * tree. Any other (a copy, an unmerged or unknown entry) contributes nothing rather than being guessed at.
 */
const LANDED_STATUSES: ReadonlySet<string> = new Set(['A', 'M', 'T', 'D', 'R']);

/** The change a landing makes to the project's file tree for one diff record, or none. */
async function changeFor(workingDirectory: string, record: RawDiffRecord): Promise<GitMergeFileChange[]> {
  const { before, after, status, path: fromPath } = record;
  if (!LANDED_STATUSES.has(status)) return [];
  const toPath = record.toPath ?? fromPath;
  const read = () => readFile(path.join(workingDirectory, toPath));
  if (after === 'submodule' || after === 'symbolic_link') {
    // The tree can not hold it: what stood here, or what it was renamed from, leaves the tree. A
    // submodule or link that only changed what it points at was never in the tree to begin with.
    if (before === 'submodule' || before === 'symbolic_link') {
      return status === 'R' ? [{ type: 'skipped', path: toPath, entry: after }] : [];
    }
    const leaving: GitMergeFileChange[] = status === 'R' ? [{ type: 'removed', path: fromPath }] : [];
    return [...leaving, { type: 'skipped', path: toPath, entry: after }];
  }
  if (status === 'D') {
    return before === 'file' ? [{ type: 'removed', path: fromPath }] : [];
  }
  if (before === 'submodule' || before === 'symbolic_link') {
    // A file where the tree held nothing: it arrives as a new one.
    return [{ type: 'added', path: toPath, content: await read(), mimeType: guessMimeType(toPath) }];
  }
  if (status === 'R') {
    return [{ type: 'renamed', fromPath, toPath, content: await read(), mimeType: guessMimeType(toPath) }];
  }
  // A `T` (a regular file becoming executable or not) records what an `M` does.
  return [
    { type: status === 'A' ? 'added' : 'modified', path: toPath, content: await read(), mimeType: guessMimeType(toPath) },
  ];
}

/**
 * Computes the file-level change-set landed against `fromCommit`, as `git diff --raw -M -z
 * <fromCommit> [<toCommit>]`.
 *
 * A clean merge passes both commits (`fromCommit` = post-flush pre-merge `HEAD`, `toCommit` =
 * post-merge `HEAD`), so the result is exactly the REMOTE's contribution, excluding the live local
 * edits the domain already holds. A clean branch switch passes ONLY `fromCommit` (the pre-switch
 * `HEAD`), diffing it against the CURRENT working tree instead of a second commit, so the re-applied
 * live edits — which sit uncommitted in the working tree after the stash-pop — are INCLUDED in the
 * result alongside the target branch's own content. Either way, the added/modified/renamed bytes are
 * read from the working tree on disk, which the domain's own `ProjectFileStore` cannot see.
 *
 * The raw records carry each side's mode, which tells a regular file from a submodule or a symbolic
 * link. Neither of those is read: a submodule is a directory on disk, and a link is written as a file
 * holding its target (`core.symlinks=false`). They come back as `skipped` changes, so the project
 * leaves them out and says so. `-M` enables rename detection; copy detection is not requested.
 * `core.quotePath` is globally disabled, so every path token is already raw bytes needing no unescaping.
 *
 * Each changed, renamed or removed text file also carries what it held at `fromCommit`, so
 * that landing it can tell git's change from what somebody typed into the open document meanwhile.
 *
 * @param workingDirectory - The working tree the changed bytes are read from.
 * @param fromCommit - The base commit to diff from.
 * @param toCommit - The commit to diff to, or omitted to diff `fromCommit` against the working tree.
 * @returns The changes, in the order git reports them.
 */
export async function computeMergeChanges(
  workingDirectory: string,
  fromCommit: string,
  toCommit?: string,
): Promise<GitMergeFileChange[]> {
  const { stdout } = await runGitCommand(workingDirectory, {
    command: 'diff',
    flags: ['--raw', '-M', '-z'],
    positionals: toCommit === undefined ? [fromCommit, '--'] : [fromCommit, toCommit, '--'],
  });
  const changes: GitMergeFileChange[] = [];
  for (const record of parseRawDiff(stdout)) {
    changes.push(...(await changeFor(workingDirectory, record)));
  }
  return withBases(workingDirectory, fromCommit, changes);
}
