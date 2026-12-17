/* @jest-environment jsdom */
import { EditorState, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { history, undo } from '@codemirror/commands';
import { computeThreeWayMerge } from '@/lib/git/three-way-merge';
import { createWordDiffMemo, diffWords } from '@/lib/git/word-diff';
import {
  alignmentSegments,
  applyHunkAction,
  getMergeHunks,
  getActiveHunk,
  MERGE_TONES,
  mergeTone,
  mergeResultExtension,
  mergeSideExtension,
  setActiveHunkEffect,
  setSideHunksEffect,
  sideHunksFor,
  unresolvedConflictCount,
} from '@/lib/codemirror/merge-resolution';

function file(...lines: string[]): string {
  return lines.map((line) => `${line}\n`).join('');
}

const BASE = file('title', 'base line', 'middle', 'tail');
const OURS = file('title', 'ours line', 'middle', 'tail');
const THEIRS = file('title', 'theirs line', 'middle', 'tail', 'theirs appended');

function resultState(extra: Extension = []) {
  const merge = computeThreeWayMerge(BASE, OURS, THEIRS);
  return EditorState.create({ doc: merge.result, extensions: [mergeResultExtension(merge.hunks), extra] });
}

function regionText(state: EditorState, index: number): string {
  const hunk = getMergeHunks(state)[index];
  return state.doc.sliceString(hunk.from, hunk.to);
}

const views: EditorView[] = [];
afterEach(() => {
  for (const view of views.splice(0)) view.destroy();
});

function mount(state: EditorState): EditorView {
  const view = new EditorView({ state, parent: document.body });
  views.push(view);
  return view;
}

describe('merge result tracking', () => {
  it('starts with the conflict unresolved, the one-sided change merged, and the conflict active', () => {
    const state = resultState();
    const hunks = getMergeHunks(state);
    expect(hunks.map((hunk) => [hunk.kind, hunk.resolved])).toEqual([
      ['conflict', false],
      ['theirs', true],
    ]);
    expect(unresolvedConflictCount(state)).toBe(1);
    expect(getActiveHunk(state)).toBe(0);
    expect(regionText(state, 0)).toBe('base line\n');
    expect(regionText(state, 1)).toBe('theirs appended\n');
  });

  it('keeps each region on its text when the author edits before it', () => {
    const state = resultState();
    const next = state.update({ changes: { from: 0, insert: 'new first line\n' } }).state;
    expect(regionText(next, 0)).toBe('base line\n');
    expect(regionText(next, 1)).toBe('theirs appended\n');
  });

  it('grows a region to include text typed at its boundary', () => {
    const state = resultState();
    const start = getMergeHunks(state)[0].from;
    const next = state.update({ changes: { from: start, insert: 'typed ' } }).state;
    expect(regionText(next, 0)).toBe('typed base line\n');
  });

  it('leaves the conflict unresolved after a manual edit inside it', () => {
    const state = resultState();
    const hunk = getMergeHunks(state)[0];
    const next = state.update({ changes: { from: hunk.from, to: hunk.to, insert: 'hand merged\n' } }).state;
    expect(getMergeHunks(next)[0].resolved).toBe(false);
    expect(regionText(next, 0)).toBe('hand merged\n');
  });
});

describe('applyHunkAction', () => {
  it.each([
    ['ours', 'ours line\n'],
    ['theirs', 'theirs line\n'],
    ['ours-then-theirs', 'ours line\ntheirs line\n'],
    ['theirs-then-ours', 'theirs line\nours line\n'],
  ] as const)('replaces the region with %s and marks it resolved', (action, expected) => {
    const state = resultState();
    const next = state.update(applyHunkAction(state, 0, action)).state;
    expect(regionText(next, 0)).toBe(expected);
    expect(getMergeHunks(next)[0].resolved).toBe(true);
    expect(unresolvedConflictCount(next)).toBe(0);
    expect(next.doc.toString()).toBe(file('title', ...expected.trimEnd().split('\n'), 'middle', 'tail', 'theirs appended'));
  });

  it('marks a conflict resolved keeping the result text as it is', () => {
    const state = resultState();
    const next = state.update(applyHunkAction(state, 0, 'mark-resolved')).state;
    expect(next.doc.toString()).toBe(state.doc.toString());
    expect(getMergeHunks(next)[0].resolved).toBe(true);
  });

  it('can still be undone, restoring both the text and the unresolved state', () => {
    const view = mount(resultState([history()]));
    view.dispatch(applyHunkAction(view.state, 0, 'theirs'));
    expect(unresolvedConflictCount(view.state)).toBe(0);

    undo(view);

    expect(regionText(view.state, 0)).toBe('base line\n');
    expect(unresolvedConflictCount(view.state)).toBe(1);
  });

  it('resets a decided conflict to its original text and makes it unresolved again', () => {
    const state = resultState();
    const decided = state.update(applyHunkAction(state, 0, 'theirs')).state;
    const edited = decided.update({ changes: { from: getMergeHunks(decided)[0].from, insert: 'typed ' } }).state;

    const reset = edited.update(applyHunkAction(edited, 0, 'reset')).state;

    expect(regionText(reset, 0)).toBe('base line\n');
    expect(getMergeHunks(reset)[0].resolved).toBe(false);
    expect(unresolvedConflictCount(reset)).toBe(1);
    expect(getActiveHunk(reset)).toBe(0);
  });

  it('resets a change that merged on its own to its merged text, which needs no decision', () => {
    const state = resultState();
    const edited = state.update({ changes: { from: getMergeHunks(state)[1].from, insert: 'typed ' } }).state;

    const reset = edited.update(applyHunkAction(edited, 1, 'reset')).state;

    expect(regionText(reset, 1)).toBe('theirs appended\n');
    expect(getMergeHunks(reset)[1].resolved).toBe(true);
  });

  it('does nothing for an index with no hunk', () => {
    const state = resultState();
    expect(state.update(applyHunkAction(state, 9, 'ours')).state.doc.toString()).toBe(state.doc.toString());
  });
});

describe('active hunk', () => {
  it('follows the effect, and is cleared by a null', () => {
    const state = resultState();
    const selected = state.update({ effects: setActiveHunkEffect.of(1) }).state;
    expect(getActiveHunk(selected)).toBe(1);
    expect(getActiveHunk(selected.update({ effects: setActiveHunkEffect.of(null) }).state)).toBeNull();
  });
});

describe('active hunk from the cursor', () => {
  it('aims at the region the cursor moves into, and stays put outside any region', () => {
    const state = resultState();
    const merged = getMergeHunks(state)[1];
    const inMerged = state.update({ selection: { anchor: merged.from + 1 } }).state;
    expect(getActiveHunk(inMerged)).toBe(1);
    expect(getActiveHunk(inMerged.update({ selection: { anchor: 0 } }).state)).toBe(1);
  });
});

/** The marked runs of one kind, as a reader sees them. */
function marked(view: EditorView, kind: 'added' | 'removed'): Array<string | null> {
  return [...view.dom.querySelectorAll(`.cm-diff-${kind}`)].map((element) => element.textContent);
}

function mountResult(base: string, ours: string, theirs: string): EditorView {
  const merge = computeThreeWayMerge(base, ours, theirs);
  return mount(EditorState.create({ doc: merge.result, extensions: [mergeResultExtension(merge.hunks)] }));
}

describe('result decorations', () => {
  it('marks unresolved, merged and active regions with distinct line classes', () => {
    const view = mount(resultState());
    const conflictLine = view.dom.querySelector('.cm-merge-chunk-unresolved');
    expect(conflictLine).toHaveTextContent('base line');
    expect(conflictLine).toHaveClass('cm-merge-chunk-active');
    expect(view.dom.querySelector('.cm-merge-chunk-merged')).toHaveTextContent('theirs appended');
  });

  it('gives each conflict its own colour, numbered in document order, and none to a change that merged on its own', () => {
    const merge = computeThreeWayMerge(file('a', 'b', 'c', 'd', 'e'), file('A1', 'b', 'c', 'd', 'E1'), file('A2', 'b', 'c', 'd', 'E2'));
    const state = EditorState.create({ doc: merge.result, extensions: [mergeResultExtension(merge.hunks)] });
    expect(getMergeHunks(state).map((hunk) => hunk.conflictNumber)).toEqual([1, 2]);
    expect(getMergeHunks(state).map((hunk) => mergeTone(hunk.conflictNumber))).toEqual([0, 1]);
    expect(getMergeHunks(resultState()).map((hunk) => hunk.conflictNumber)).toEqual([1, null]);
    expect(mergeTone(null)).toBeNull();
    expect(mergeTone(MERGE_TONES.length + 1)).toBe(0);

    const view = mount(state);
    const lines = [...view.dom.querySelectorAll('.cm-merge-chunk')];
    expect(lines[0]).toHaveClass('cm-merge-tone-0');
    expect(lines[1]).toHaveClass('cm-merge-tone-1');
  });

  it('colours each conflict from the theme tokens only, never a literal colour', () => {
    for (const token of MERGE_TONES) expect(token).toMatch(/^--[a-z-]+$/);
  });

  it('keeps every conflict colour away from the red and green that mean removed and added', () => {
    for (const token of MERGE_TONES) expect(token).not.toMatch(/destructive|success|diff|string|callout|spelling/);
  });

  it('strikes through the words of an undecided region that either side took out', () => {
    const view = mountResult(file('The quick brown fox.'), file('The quick red fox.'), file('The slow brown fox.'));
    expect(marked(view, 'removed')).toEqual(['quick', 'brown']);
    expect(marked(view, 'added')).toEqual([]);
  });

  it('shows words typed into an undecided region as added, not as removed', () => {
    const view = mountResult(file('The quick brown fox.'), file('The quick red fox.'), file('The slow brown fox.'));
    view.dispatch({ changes: { from: 0, insert: 'Look: ' } });
    expect(marked(view, 'added')).toEqual(['Look: ']);
    expect(marked(view, 'removed')).toEqual(['quick', 'brown']);
  });

  it('strikes nothing through once a region is decided: only what the decision added is marked', () => {
    const view = mountResult(file('The quick brown fox.'), file('The quick red fox.'), file('The slow brown fox.'));
    view.dispatch(applyHunkAction(view.state, 0, 'ours'));
    expect(marked(view, 'removed')).toEqual([]);
    expect(marked(view, 'added')).toEqual(['red']);
  });

  it('marks on each side the words that side added', () => {
    const merge = computeThreeWayMerge(file('Open the file.'), file('Open the shared file.'), file('Open a file.'));
    const state = EditorState.create({ doc: merge.result, extensions: [mergeResultExtension(merge.hunks)] });

    const sides = mount(EditorState.create({ doc: file('Open the shared file.'), extensions: [mergeSideExtension()] }));
    sides.dispatch({ effects: setSideHunksEffect.of(sideHunksFor(state, 'ours')) });
    expect(marked(sides, 'added')).toEqual(['shared ']);
    expect(marked(sides, 'removed')).toEqual([]);
  });
});

/** Two conflicts; a keystroke in the first must not re-diff the second, however large it is. */
function twoConflicts() {
  return computeThreeWayMerge(file('a', 'b', 'c', 'd', 'e'), file('A1', 'b', 'c', 'd', 'E1'), file('A2', 'b', 'c', 'd', 'E2'));
}

describe('word diffs per keystroke', () => {
  it('re-diffs only the result region a keystroke edits', () => {
    const merge = twoConflicts();
    const compute = jest.fn(diffWords);
    let state = EditorState.create({
      doc: merge.result,
      extensions: [mergeResultExtension(merge.hunks, createWordDiffMemo(compute))],
    });
    state.facet(EditorView.decorations);
    // Each region is diffed against the text both sides started from and against either side.
    expect(compute).toHaveBeenCalledTimes(6);

    compute.mockClear();
    state = state.update({ changes: { from: getMergeHunks(state)[0].from, insert: 'x' } }).state;
    state.facet(EditorView.decorations);
    expect(compute).toHaveBeenCalledTimes(3);
    expect(compute.mock.calls.every((texts) => texts.some((text) => text.startsWith('x')))).toBe(true);
  });

  it('diffs each side region once, however much is typed into the result', () => {
    const merge = twoConflicts();
    const compute = jest.fn(diffWords);
    const memo = createWordDiffMemo(compute);
    let state = EditorState.create({ doc: merge.result, extensions: [mergeResultExtension(merge.hunks)] });
    const before = sideHunksFor(state, 'ours', memo);
    expect(compute).toHaveBeenCalledTimes(2);

    compute.mockClear();
    state = state.update({ changes: { from: getMergeHunks(state)[0].from, insert: 'x' } }).state;
    const after = sideHunksFor(state, 'ours', memo);
    expect(compute).not.toHaveBeenCalled();
    expect(after[1].words).toEqual(before[1].words);
    expect(after).toEqual(sideHunksFor(state, 'ours'));
  });
});

describe('side panes', () => {
  it('derives each side region with its status against the result, its conflict number and the words it added', () => {
    const state = resultState();
    const oursFrom = OURS.indexOf('ours line');
    expect(sideHunksFor(state, 'ours')).toEqual([
      {
        from: oursFrom,
        to: OURS.indexOf('middle'),
        status: 'conflict',
        active: true,
        conflictNumber: 1,
        words: [{ from: oursFrom, to: oursFrom + 'ours'.length, kind: 'added' }],
      },
      { from: OURS.length, to: OURS.length, status: 'differs', active: false, conflictNumber: null, words: [] },
    ]);
    expect(sideHunksFor(state, 'theirs')[1]).toEqual({
      from: THEIRS.indexOf('theirs appended'),
      to: THEIRS.length,
      status: 'same',
      active: false,
      conflictNumber: null,
      words: [{ from: THEIRS.indexOf('theirs appended'), to: THEIRS.length, kind: 'added' }],
    });

    const resolved = state.update(applyHunkAction(state, 0, 'ours')).state;
    expect(sideHunksFor(resolved, 'ours')[0]).toMatchObject({ status: 'same', words: [{ kind: 'added' }] });
    expect(sideHunksFor(resolved, 'theirs')[0].status).toBe('differs');
  });

  it('decorates the side lines it is given', () => {
    const view = mount(EditorState.create({ doc: OURS, extensions: [mergeSideExtension()] }));
    expect(view.dom.querySelector('.cm-merge-side-conflict')).toBeNull();

    view.dispatch({ effects: setSideHunksEffect.of(sideHunksFor(resultState(), 'ours')) });

    const line = view.dom.querySelector('.cm-merge-side-conflict');
    expect(line).toHaveTextContent('ours line');
    expect(line).toHaveClass('cm-merge-chunk-active');
    expect(line).toHaveClass('cm-merge-tone-0');
    expect(line).toHaveAttribute('data-conflict-label', 'Conflict 1');
    expect(view.dom.querySelector('.cm-diff-added')).toHaveTextContent('ours');
  });
});

describe('alignmentSegments', () => {
  it('pairs each region in the result with the same region in a side, by line', () => {
    const state = resultState();
    const theirs = EditorState.create({ doc: THEIRS }).doc;
    expect(alignmentSegments(state, theirs, 'theirs')).toEqual([
      { a: { from: 1, to: 2 }, b: { from: 1, to: 2 } },
      { a: { from: 4, to: 5 }, b: { from: 4, to: 5 } },
    ]);
    const ours = EditorState.create({ doc: OURS }).doc;
    expect(alignmentSegments(state, ours, 'ours')[1]).toEqual({ a: { from: 4, to: 5 }, b: { from: 4, to: 4 } });
  });
});
