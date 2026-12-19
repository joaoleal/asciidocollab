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
  /** Heading for the "ours" side (git's stage 2 — the branch the project ends on). */
  ours: string;
  /** Heading for the "theirs" side (git's stage 3 — what is being merged in). */
  theirs: string;
  /** A word of the "ours" heading, for the actions that take that side ("Use yours"). */
  oursShort: string;
  /** A word of the "theirs" heading, for the actions that take that side ("Use incoming"). */
  theirsShort: string;
  /** The action that takes the "ours" side of every conflict in a file at once ("All yours"). */
  allOurs: string;
  /** The action that takes the "theirs" side of every conflict in a file at once ("All incoming"). */
  allTheirs: string;
  /** Which side holds what this user wrote, as opposed to what arrives from elsewhere. */
  ownSide: 'ours' | 'theirs';
  /** The paused operation as a noun, for sentences such as "There is no paused pull to undo". */
  operation: string;
  /** The button that abandons the paused operation and restores the state before it. */
  undoAction: string;
  /** The button that finishes the paused operation once every file is resolved. */
  completeAction: string;
  /** The panel's one-paragraph explanation of what to do and what undoing does. */
  instructions: string;
}

/** Everything an operation words the same whichever branch is checked out. */
type OperationWording = Omit<ConflictSideLabels, 'ours' | 'theirs'>;

/** The operation-specific words for a pull, which merges the remote branch into the local one. */
const PULL_WORDING: OperationWording = {
  oursShort: 'yours',
  theirsShort: 'incoming',
  allOurs: 'All yours',
  allTheirs: 'All incoming',
  ownSide: 'ours',
  operation: 'pull',
  undoAction: 'Undo pull',
  completeAction: 'Complete pull',
  instructions:
    'Resolve each conflicting file, then complete the pull. Undo the pull to go back to how things were before it started.',
};

/** The operation-specific words for a branch switch, which re-applies uncommitted edits on another branch. */
const BRANCH_SWITCH_WORDING: OperationWording = {
  oursShort: 'branch',
  theirsShort: 'your changes',
  allOurs: 'All from the branch',
  allTheirs: 'All your changes',
  ownSide: 'theirs',
  operation: 'branch switch',
  undoAction: 'Undo switch',
  completeAction: 'Complete switch',
  instructions:
    'Resolve each conflicting file, then complete the switch. The project stays on its current branch until then. Undo the switch to leave it there, with your changes as they were.',
};

/** The names used when the paused operation is unknown: git's own. */
export const DEFAULT_CONFLICT_SIDE_LABELS: ConflictSideLabels = {
  ours: 'Ours (current)',
  theirs: 'Theirs (incoming)',
  oursShort: 'ours',
  theirsShort: 'theirs',
  allOurs: 'All ours',
  allTheirs: 'All theirs',
  ownSide: 'ours',
  operation: 'operation',
  undoAction: 'Undo',
  completeAction: 'Complete',
  instructions:
    'Resolve each conflicting file, then complete the operation. Undo it to go back to how things were before it started.',
};

/**
 * Names a conflict's two sides from the operation that paused on it and the branch it is about. A
 * pull merges the remote branch into the local one, so "ours" is the author's branch and "theirs"
 * the incoming remote; a branch switch re-applies the author's uncommitted edits on top of the target
 * branch, so "ours" is that branch and "theirs" the moved edits.
 *
 * @param kind - The paused operation's kind, when known.
 * @param branch - The branch being pulled, or the one being switched to, when known.
 * @returns The pane headings, the short names the resolver's actions use, and the operation's wording.
 */
export function conflictSideLabels(
  kind: GitOperationKind | null | undefined,
  branch: string | null | undefined,
): ConflictSideLabels {
  switch (kind) {
    case 'PULL': {
      return branch
        ? { ours: `Yours — ${branch}`, theirs: `Incoming — ${branch} on the remote`, ...PULL_WORDING }
        : { ours: 'Yours (local)', theirs: 'Incoming (remote)', ...PULL_WORDING };
    }
    case 'BRANCH_SWITCH': {
      return {
        ours: branch ? `${branch} — the branch you are switching to` : 'The branch you are switching to',
        theirs: 'Your changes (uncommitted)',
        ...BRANCH_SWITCH_WORDING,
      };
    }
    default: {
      return DEFAULT_CONFLICT_SIDE_LABELS;
    }
  }
}
