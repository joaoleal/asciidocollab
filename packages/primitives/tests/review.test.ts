import {
  ANCHOR_STATES,
  REVIEW_ITEM_KINDS,
  REVIEW_ITEM_STATUSES,
  isAnchorState,
  isReviewItemKind,
  isReviewItemStatus,
} from '../src';

describe('review value sets', () => {
  it('lists comments, tasks and suggestions as the item kinds, lowercase', () => {
    expect([...REVIEW_ITEM_KINDS]).toEqual(['comment', 'task', 'suggestion']);
  });

  it('lists the task statuses in lifecycle order and the anchor states best first', () => {
    expect([...REVIEW_ITEM_STATUSES]).toEqual(['open', 'in_progress', 'resolved', 'wontfix']);
    expect([...ANCHOR_STATES]).toEqual(['located', 'section', 'detached']);
  });

  it('recognises every published member', () => {
    for (const kind of REVIEW_ITEM_KINDS) expect(isReviewItemKind(kind)).toBe(true);
    for (const status of REVIEW_ITEM_STATUSES) expect(isReviewItemStatus(status)).toBe(true);
    for (const state of ANCHOR_STATES) expect(isAnchorState(state)).toBe(true);
  });

  it('rejects stored-case spellings, unknown tokens and non-strings', () => {
    expect(isReviewItemKind('SUGGESTION')).toBe(false);
    expect(isReviewItemKind('')).toBe(false);
    expect(isReviewItemKind(null)).toBe(false);
    expect(isReviewItemStatus('done')).toBe(false);
    expect(isReviewItemStatus(2)).toBe(false);
    expect(isAnchorState('orphaned')).toBe(false);
    expect(isAnchorState(undefined)).toBe(false);
  });
});
