import { conflictSideLabels, DEFAULT_CONFLICT_SIDE_LABELS } from '@/lib/git/conflict-side-labels';

describe('conflictSideLabels', () => {
  it('names a paused pull\'s sides as your branch and the incoming remote branch', () => {
    expect(conflictSideLabels('PULL', 'main')).toMatchObject({
      ours: 'Yours — main',
      theirs: 'Incoming — main on the remote',
      oursShort: 'yours',
      theirsShort: 'incoming',
    });
  });

  it('names a paused branch switch\'s sides as the target branch and your moved changes', () => {
    expect(conflictSideLabels('BRANCH_SWITCH', 'feature')).toMatchObject({
      ours: 'feature — the branch you are switching to',
      theirs: 'Your changes (uncommitted)',
      oursShort: 'branch',
      theirsShort: 'your changes',
    });
  });

  it('falls back to generic names without a branch or a known operation', () => {
    expect(conflictSideLabels('PULL', null)).toMatchObject({
      ours: 'Yours (local)',
      theirs: 'Incoming (remote)',
      oursShort: 'yours',
      theirsShort: 'incoming',
    });
    expect(conflictSideLabels('BRANCH_SWITCH', undefined)).toMatchObject({
      ours: 'The branch you are switching to',
      theirs: 'Your changes (uncommitted)',
    });
    expect(conflictSideLabels(null, 'main')).toEqual(DEFAULT_CONFLICT_SIDE_LABELS);
    expect(DEFAULT_CONFLICT_SIDE_LABELS).toMatchObject({
      ours: 'Ours (current)',
      theirs: 'Theirs (incoming)',
      oursShort: 'ours',
      theirsShort: 'theirs',
    });
  });

  it('keeps each short name a word of its pane heading, so a "Use …" button points at the pane it takes from', () => {
    for (const labels of [
      conflictSideLabels('PULL', 'main'),
      conflictSideLabels('PULL', null),
      conflictSideLabels('BRANCH_SWITCH', 'feature'),
      DEFAULT_CONFLICT_SIDE_LABELS,
    ]) {
      expect(labels.ours.toLowerCase()).toContain(labels.oursShort);
      expect(labels.theirs.toLowerCase()).toContain(labels.theirsShort);
    }
  });

  it('names the whole-file choices apart from the ones for a single conflict, and says which side is the user\'s own', () => {
    expect(conflictSideLabels('PULL', 'main')).toMatchObject({ allOurs: 'All yours', allTheirs: 'All incoming', ownSide: 'ours' });
    expect(conflictSideLabels('BRANCH_SWITCH', 'feature')).toMatchObject({
      allOurs: 'All from the branch',
      allTheirs: 'All your changes',
      ownSide: 'theirs',
    });
    expect(DEFAULT_CONFLICT_SIDE_LABELS).toMatchObject({ allOurs: 'All ours', allTheirs: 'All theirs', ownSide: 'ours' });
  });

  it('words a paused pull\'s actions and instructions as a pull', () => {
    expect(conflictSideLabels('PULL', 'main')).toMatchObject({
      operation: 'pull',
      undoAction: 'Undo pull',
      completeAction: 'Complete pull',
      instructions:
        'Resolve each conflicting file, then complete the pull. Undo the pull to go back to how things were before it started.',
    });
  });

  it('words a paused branch switch\'s actions and instructions as a switch, never as a pull', () => {
    const labels = conflictSideLabels('BRANCH_SWITCH', 'feature');
    expect(labels).toMatchObject({
      operation: 'branch switch',
      undoAction: 'Undo switch',
      completeAction: 'Complete switch',
      instructions:
        'Resolve each conflicting file, then complete the switch. The project stays on its current branch until then. Undo the switch to leave it there, with your changes as they were.',
    });
    expect(JSON.stringify(labels)).not.toMatch(/pull/i);
  });

  it('words an unknown paused operation neutrally', () => {
    expect(DEFAULT_CONFLICT_SIDE_LABELS).toMatchObject({
      operation: 'operation',
      undoAction: 'Undo',
      completeAction: 'Complete',
      instructions:
        'Resolve each conflicting file, then complete the operation. Undo it to go back to how things were before it started.',
    });
  });
});
