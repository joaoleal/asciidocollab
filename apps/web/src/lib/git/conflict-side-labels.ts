/**
 * Pane headings for a conflict's two sides in the merge editor, derived from the operation that
 * paused on the conflict. Kept out of the panel component so the editor layout can compute them
 * without importing (or, in tests, mocking) the panel.
 */
import type { GitOperationKind } from '@asciidocollab/shared';

/** Pane headings for the two sides of a conflict, saying whose version each one is. */
export interface ConflictSideLabels {
  /** Heading for the "ours" side (git's stage 2 — the checked-out branch). */
  ours: string;
  /** Heading for the "theirs" side (git's stage 3 — what is being merged in). */
  theirs: string;
}

/**
 * Names a conflict's two sides from the operation that paused on it and the checked-out branch. A
 * pull merges the remote branch into the local one, so "ours" is the author's branch and "theirs"
 * the incoming remote; a branch switch re-applies the author's uncommitted edits on top of the target
 * branch, so "ours" is that branch and "theirs" the moved edits.
 *
 * @param kind - The paused operation's kind, when known.
 * @param branch - The checked-out branch, when known.
 * @returns The two pane headings.
 */
export function conflictSideLabels(
  kind: GitOperationKind | null | undefined,
  branch: string | null | undefined,
): ConflictSideLabels {
  switch (kind) {
    case 'PULL': {
      return branch
        ? { ours: `Yours — ${branch}`, theirs: `Incoming — ${branch} on the remote` }
        : { ours: 'Yours (local)', theirs: 'Incoming (remote)' };
    }
    case 'BRANCH_SWITCH': {
      return {
        ours: branch ? `${branch} — the branch you switched to` : 'The branch you switched to',
        theirs: 'Your uncommitted changes',
      };
    }
    default: {
      return { ours: 'Ours (current)', theirs: 'Theirs (incoming)' };
    }
  }
}
