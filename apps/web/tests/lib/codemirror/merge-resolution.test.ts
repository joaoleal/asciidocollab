/* @jest-environment jsdom */
import { EditorState, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { history, undo } from '@codemirror/commands';
import { computeThreeWayMerge } from '@/lib/git/three-way-merge';
import {
  alignmentSegments,
  applyHunkAction,
  getMergeHunks,
  getActiveHunk,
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

  it('ignores a conflict by keeping the result text and marking it resolved', () => {
    const state = resultState();
    const next = state.update(applyHunkAction(state, 0, 'ignore')).state;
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

describe('result decorations', () => {
  it('marks unresolved, merged and active regions with distinct line classes', () => {
    const view = mount(resultState());
    const conflictLine = view.dom.querySelector('.cm-merge-chunk-unresolved');
    expect(conflictLine).toHaveTextContent('base line');
    expect(conflictLine).toHaveClass('cm-merge-chunk-active');
    expect(view.dom.querySelector('.cm-merge-chunk-merged')).toHaveTextContent('theirs appended');
  });

  it('shows per-conflict action buttons that apply to that conflict', () => {
    const view = mount(resultState());
    const actions = view.dom.querySelector('.cm-merge-chunk-actions');
    expect(actions).not.toBeNull();
    const acceptLeft = [...(actions?.querySelectorAll('button') ?? [])].find((button) => button.textContent === 'Accept left');
    acceptLeft?.click();

    expect(regionText(view.state, 0)).toBe('ours line\n');
    expect(view.dom.querySelector('.cm-merge-chunk-actions')).toBeNull();
    expect(view.dom.querySelector('.cm-merge-chunk-resolved')).toHaveTextContent('ours line');
  });
});

describe('side panes', () => {
  it('derives each side region with its status against the current result', () => {
    const state = resultState();
    expect(sideHunksFor(state, 'ours')).toEqual([
      { from: OURS.indexOf('ours line'), to: OURS.indexOf('middle'), status: 'conflict', active: true },
      { from: OURS.length, to: OURS.length, status: 'differs', active: false },
    ]);
    expect(sideHunksFor(state, 'theirs')[1]).toEqual({
      from: THEIRS.indexOf('theirs appended'),
      to: THEIRS.length,
      status: 'same',
      active: false,
    });

    const resolved = state.update(applyHunkAction(state, 0, 'ours')).state;
    expect(sideHunksFor(resolved, 'ours')[0].status).toBe('same');
    expect(sideHunksFor(resolved, 'theirs')[0].status).toBe('differs');
  });

  it('decorates the side lines it is given', () => {
    const view = mount(EditorState.create({ doc: OURS, extensions: [mergeSideExtension()] }));
    expect(view.dom.querySelector('.cm-merge-side-conflict')).toBeNull();

    view.dispatch({ effects: setSideHunksEffect.of(sideHunksFor(resultState(), 'ours')) });

    const line = view.dom.querySelector('.cm-merge-side-conflict');
    expect(line).toHaveTextContent('ours line');
    expect(line).toHaveClass('cm-merge-chunk-active');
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
