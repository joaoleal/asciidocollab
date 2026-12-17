import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { isCoEditableTextPath, type GitMergeFileChange } from '@asciidocollab/domain';
import { guessMimeType } from './guess-mime-type.js';
import { isUnsmudgedLfsPointer } from './lfs-pointer.js';
import { mapBounded } from './map-bounded.js';
import { runGitCommand, runGitCommandForBytes } from './run-git-command.js';

/**
 * Reads a co-editable file as it was at a commit or tree, with the same conversions a checkout applies.
 * Null for any other file, and when the content is not available here (large content not downloaded).
 */
async function readBase(workingDirectory: string, revision: string, filePath: string): Promise<Buffer | null> {
  if (!isCoEditableTextPath(filePath)) return null;
  const content = await runGitCommandForBytes(workingDirectory, {
    command: 'cat-file',
    flags: ['--filters'],
    positionals: [`${revision}:${filePath}`],
  });
  return isUnsmudgedLfsPointer(content) ? null : content;
}

/** Adds to each change what the file held before it, for text that people edit together. */
function withBases(
  workingDirectory: string,
  revision: string,
  changes: readonly GitMergeFileChange[],
): Promise<GitMergeFileChange[]> {
  return mapBounded(changes, async (change) => {
    if (change.type === 'added') return change;
    const base = await readBase(workingDirectory, revision, change.type === 'renamed' ? change.fromPath : change.path);
    return base === null ? change : { ...change, base };
  });
}

/**
 * Computes the file-level change-set landed against `fromCommit`, as `git diff --name-status -M -z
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
 * The `-z` name-status stream is NUL-delimited: each record is `status` then its path(s) as
 * separate tokens — `A`/`M`/`D` take one path, `R<score>` takes two (old, then new). `-M` enables
 * rename detection; copy detection is not requested, so no `C` record can appear. `core.quotePath`
 * is globally disabled, so every path token is already raw bytes needing no unescaping.
 *
 * Each changed, renamed or removed AsciiDoc or theme file also carries what it held at `fromCommit`, so
 * that landing it can tell git's change from what somebody typed into the open document meanwhile.
 *
 * @param workingDirectory - The working tree the changed bytes are read from.
 * @param fromCommit - The base commit to diff from.
 * @param toCommit - The commit to diff to, or omitted to diff `fromCommit` against the working tree.
 * @returns One {@link GitMergeFileChange} per changed file.
 */
export async function computeMergeChanges(
  workingDirectory: string,
  fromCommit: string,
  toCommit?: string,
): Promise<GitMergeFileChange[]> {
  const { stdout } = await runGitCommand(workingDirectory, {
    command: 'diff',
    flags: ['--name-status', '-M', '-z'],
    positionals: toCommit === undefined ? [fromCommit, '--'] : [fromCommit, toCommit, '--'],
  });
  const tokens = stdout.split('\0');
  const changes: GitMergeFileChange[] = [];

  let index = 0;
  while (index < tokens.length) {
    const status = tokens[index];
    if (status.length === 0) {
      index += 1;
      continue;
    }

    const code = status[0];
    switch (code) {
      // A `T` (type change, e.g. a path switching between a regular file and a symlink) records the
      // same thing the reconciler needs as an `M`: the path still exists and its content is now
      // whatever the merge wrote. Landing it as `modified` keeps the file model in step with the tree.
      case 'A':
      case 'M':
      case 'T': {
        const changedPath = tokens[index + 1];
        const content = await readFile(path.join(workingDirectory, changedPath));
        changes.push({
          type: code === 'A' ? 'added' : 'modified',
          path: changedPath,
          content,
          mimeType: guessMimeType(changedPath),
        });
        index += 2;
        break;
      }
      case 'D': {
        changes.push({ type: 'removed', path: tokens[index + 1] });
        index += 2;
        break;
      }
      case 'R': {
        const fromPath = tokens[index + 1];
        const toPath = tokens[index + 2];
        const content = await readFile(path.join(workingDirectory, toPath));
        changes.push({ type: 'renamed', fromPath, toPath, content, mimeType: guessMimeType(toPath) });
        index += 3;
        break;
      }
      default: {
        // A/M/D/R/T are the only statuses these flags can emit (copy detection is off; `-z` never
        // emits the octal-escape case core.quotePath would). Advance past status + one path
        // defensively rather than looping on anything unforeseen.
        index += 2;
      }
    }
  }
  return withBases(workingDirectory, fromCommit, changes);
}
