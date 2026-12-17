'use client';

import type { FileGitStatus } from '@asciidocollab/shared';
import { cn } from '@/lib/utilities';
import { FILE_STATUS_STYLES, type ChangeKindStyle } from '@/components/git/pending-changes-model';
import type { FileTreeNode } from './types';

/**
 * How each status is drawn: the colours of the git dialogs' file lists, so a file reads the same in
 * both. Unchanged files, which is most of them, stay plain.
 */
const TREE_STATUS_STYLES: Readonly<Record<FileGitStatus, ChangeKindStyle | null>> = {
  unchanged: null,
  modified: FILE_STATUS_STYLES.modified,
  added: FILE_STATUS_STYLES.added,
  renamed: FILE_STATUS_STYLES.renamed,
  untracked: FILE_STATUS_STYLES.untracked,
  removed: FILE_STATUS_STYLES.deleted,
  conflicted: FILE_STATUS_STYLES.conflicted,
  ignored: FILE_STATUS_STYLES.ignored,
};

/**
 * Looks up a status's name and text colour, which the row's name takes.
 *
 * @param status - The file's status, or a folder's rolled-up one.
 * @returns The style, or null for `'unchanged'`.
 */
export function gitStatusStyle(status: FileGitStatus): ChangeKindStyle | null {
  return TREE_STATUS_STYLES[status];
}

/**
 * Descendant-file statuses that mean a folder gets a roll-up badge, most urgent first. A folder shows
 * whichever of these is present among its descendants, in this order — e.g. one conflicted file
 * outranks any number of new ones. `ignored` is not a change, so it never rolls up.
 */
const FOLDER_ROLLUP_PRECEDENCE: readonly FileGitStatus[] = ['conflicted', 'removed', 'modified', 'renamed', 'untracked', 'added'];

/**
 * Aggregates a folder's descendant FILE statuses (recursively, at any depth) into the single status
 * its roll-up badge should show, or `null` when every descendant is unchanged (or absent from the
 * map) — no folder badge in that case. When multiple descendants carry different statuses, the
 * highest-precedence one wins (see {@link FOLDER_ROLLUP_PRECEDENCE}). Pure and exported for unit
 * testing; O(subtree) per folder, which is fine for these tree sizes.
 */
export function rollUpFolderStatus(
  node: FileTreeNode,
  statusByFileNodeId: Readonly<Record<string, FileGitStatus>>,
): FileGitStatus | null {
  const found = new Set<FileGitStatus>();
  const walk = (current: FileTreeNode): void => {
    for (const child of current.children) {
      if (child.type === 'file') {
        const status = statusByFileNodeId[child.id];
        if (status) found.add(status);
      } else {
        walk(child);
      }
    }
  };
  walk(node);

  return FOLDER_ROLLUP_PRECEDENCE.find((status) => found.has(status)) ?? null;
}

/** Props for {@link GitStatusBadge}. */
export interface GitStatusBadgeProperties {
  /** The file or folder's current (or, for a folder, rolled-up) git status. */
  status: FileGitStatus;
  /**
   * True for a folder's aggregate badge (from {@link rollUpFolderStatus}) rather than a file's own
   * status — adjusts the accessible label/tooltip to say so, e.g. "Contains changes: Modified".
   */
  rollup?: boolean;
}

/**
 * Marks a row with its git status: a conflicting file with "!", and a folder holding changes with a dot.
 * For any other file the colour of its name is the only thing drawn, which keeps the tree quiet; the
 * status is still named for assistive technology. Renders nothing for an unchanged status.
 */
export function GitStatusBadge({ status, rollup = false }: GitStatusBadgeProperties): React.JSX.Element | null {
  const style = gitStatusStyle(status);
  if (!style) return null;

  const label = rollup ? `Contains changes: ${style.label}` : style.label;
  if (!rollup && status !== 'conflicted') return <span role="img" aria-label={label} className="w-0 shrink-0" />;

  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={cn('flex w-4 shrink-0 items-center justify-center font-mono text-xs font-semibold', style.className)}
    >
      {rollup ? <span className="h-1.5 w-1.5 rounded-full bg-current" /> : style.letter}
    </span>
  );
}
