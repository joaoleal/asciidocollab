import { conflictSideLabels } from '@/lib/git/conflict-side-labels';

describe('conflictSideLabels', () => {
  it('names a paused pull\'s sides as your branch and the incoming remote branch', () => {
    expect(conflictSideLabels('PULL', 'main')).toEqual({ ours: 'Yours — main', theirs: 'Incoming — main on the remote' });
  });

  it('names a paused branch switch\'s sides as the target branch and your moved changes', () => {
    expect(conflictSideLabels('BRANCH_SWITCH', 'feature')).toEqual({
      ours: 'feature — the branch you switched to',
      theirs: 'Your uncommitted changes',
    });
  });

  it('falls back to generic names without a branch or a known operation', () => {
    expect(conflictSideLabels('PULL', null)).toEqual({ ours: 'Yours (local)', theirs: 'Incoming (remote)' });
    expect(conflictSideLabels('BRANCH_SWITCH', undefined)).toEqual({
      ours: 'The branch you switched to',
      theirs: 'Your uncommitted changes',
    });
    expect(conflictSideLabels(null, 'main')).toEqual({ ours: 'Ours (current)', theirs: 'Theirs (incoming)' });
  });
});
