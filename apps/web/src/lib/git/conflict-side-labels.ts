/**
 * Everything the conflict panel says that depends on the operation that paused on the conflict: the
 * merge editor's pane headings for the two sides, and the operation's own name, buttons and
 * instructions. One object per operation, so no component has to branch on the operation kind. Kept
 * out of the panel component so the editor layout can compute it without importing (or, in tests,
 * mocking) the panel.
 */
import type { GitOperationKind } from '@asciidocollab/shared';

/** Words for a paused operation's conflict: whose version each side is, and what the operation is called. */
export interface ConflictSideLabels {
  /** Heading for the "ours" side (git's stage 2 — the checked-out branch). */
  ours: string;
  /** Heading for the "theirs" side (git's stage 3 — what is being merged in). */
  theirs: string;
  /** A word of the "ours" heading, for the actions that take that side ("Use yours"). */
  oursShort: string;
  /** A word of the "theirs" heading, for the actions that take that side ("Use incoming"). */
  theirsShort: string;
  /** The paused operation as a noun, for sentences such as "There is no paused pull to undo". */
  operation: string;
  /** The button that abandons the paused operation and restores the state before it. */
  undoAction: string;
  /** The button that finishes the paused operation once every file is resolved. */
  completeAction: string;
  /** The panel's one-paragraph explanation of what to do and what undoing does. */
  instructions: string;
}

/** The operation-specific words for a pull, which merges the remote branch into the local one. */
const PULL_WORDING = {
  operation: 'pull',
  undoAction: 'Undo pull',
  completeAction: 'Complete pull',
  instructions:
    'Resolve each conflicting file, then complete the pull. Undo the pull to go back to how things were before it started.',
};

/** The operation-specific words for a branch switch, which re-applies uncommitted edits on another branch. */
const BRANCH_SWITCH_WORDING = {
  operation: 'branch switch',
  undoAction: 'Undo switch',
  completeAction: 'Complete switch',
  instructions:
    'Resolve each conflicting file, then complete the switch. Undo the switch to go back to the branch you were on, with your changes as they were.',
};

/** The names used when the paused operation is unknown: git's own. */
export const DEFAULT_CONFLICT_SIDE_LABELS: ConflictSideLabels = {
  ours: 'Ours (current)',
  theirs: 'Theirs (incoming)',
  oursShort: 'ours',
  theirsShort: 'theirs',
  operation: 'operation',
  undoAction: 'Undo',
  completeAction: 'Complete',
  instructions:
    'Resolve each conflicting file, then complete the operation. Undo it to go back to how things were before it started.',
};

/**
 * Names a conflict's two sides from the operation that paused on it and the checked-out branch. A
 * pull merges the remote branch into the local one, so "ours" is the author's branch and "theirs"
 * the incoming remote; a branch switch re-applies the author's uncommitted edits on top of the target
 * branch, so "ours" is that branch and "theirs" the moved edits.
 *
 * @param kind - The paused operation's kind, when known.
 * @param branch - The checked-out branch, when known.
 * @returns The pane headings, the short names the resolver's actions use, and the operation's wording.
 */
export function conflictSideLabels(
  kind: GitOperationKind | null | undefined,
  branch: string | null | undefined,
): ConflictSideLabels {
  switch (kind) {
    case 'PULL': {
      const short = { oursShort: 'yours', theirsShort: 'incoming', ...PULL_WORDING };
      return branch
        ? { ours: `Yours — ${branch}`, theirs: `Incoming — ${branch} on the remote`, ...short }
        : { ours: 'Yours (local)', theirs: 'Incoming (remote)', ...short };
    }
    case 'BRANCH_SWITCH': {
      return {
        ours: branch ? `${branch} — the branch you switched to` : 'The branch you switched to',
        theirs: 'Your changes (uncommitted)',
        oursShort: 'branch',
        theirsShort: 'your changes',
        ...BRANCH_SWITCH_WORDING,
      };
    }
    default: {
      return DEFAULT_CONFLICT_SIDE_LABELS;
    }
  }
}
