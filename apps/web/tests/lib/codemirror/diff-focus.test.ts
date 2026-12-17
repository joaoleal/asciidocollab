/* @jest-environment jsdom */
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { MergeView, unifiedMergeView } from '@codemirror/merge';
import {
  DIFF_COLLAPSE,
  focusedLineNumber,
  locateLine,
  revealDiffLine,
} from '@/lib/codemirror/diff-focus';

function lines(count: number, prefix = 'line'): string {
  return Array.from({ length: count }, (_, index) => `${prefix} ${index + 1}`).join('\n');
}

describe('locateLine', () => {
  const text = ['alpha', 'beta', 'gamma', 'beta', 'delta'].join('\n');

  test('finds the line whose text matches exactly', () => {
    expect(locateLine(text, 'gamma', 1)).toBe(3);
  });

  test('picks the matching line nearest the hint when the text repeats', () => {
    expect(locateLine(text, 'beta', 1)).toBe(2);
    expect(locateLine(text, 'beta', 5)).toBe(4);
  });

  test('falls back to the hint, kept inside the document, when no line matches', () => {
    expect(locateLine(text, 'omega', 3)).toBe(3);
    expect(locateLine(text, 'omega', 99)).toBe(5);
    expect(locateLine(text, 'omega', 0)).toBe(1);
  });

  test('finds a blamed line whatever line endings the two versions have', () => {
    const windows = text.replaceAll('\n', '\r\n');
    expect(locateLine(windows, 'gamma\r', 1)).toBe(3);
    expect(locateLine(windows, 'gamma', 1)).toBe(3);
    expect(locateLine(text, 'gamma\r', 1)).toBe(3);
  });

  test('uses the hint as given when there is no line text to match', () => {
    expect(locateLine(text, undefined, 4)).toBe(4);
  });
});

describe('revealDiffLine', () => {
  const original = lines(60);
  const changed = original.replace('line 2\n', 'line two\n');

  test('expands the collapsed unchanged region holding the line and marks it as focused', () => {
    const parent = document.createElement('div');
    document.body.append(parent);
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: changed,
        extensions: [unifiedMergeView({ original, mergeControls: false, collapseUnchanged: DIFF_COLLAPSE })],
      }),
    });
    expect(view.dom.querySelectorAll('.cm-collapsedLines')).toHaveLength(1);

    revealDiffLine(view, 40);

    expect(view.dom.querySelectorAll('.cm-collapsedLines')).toHaveLength(0);
    expect(focusedLineNumber(view.state)).toBe(40);
    expect(view.dom.querySelector('.cm-diff-focus-line')?.textContent).toBe('line 40');
    view.destroy();
    parent.remove();
  });

  test('expands the matching region on both sides of a side-by-side view', () => {
    const parent = document.createElement('div');
    document.body.append(parent);
    const merge = new MergeView({ a: { doc: original }, b: { doc: changed }, parent, collapseUnchanged: DIFF_COLLAPSE });
    expect(merge.a.dom.querySelectorAll('.cm-collapsedLines')).toHaveLength(1);
    expect(merge.b.dom.querySelectorAll('.cm-collapsedLines')).toHaveLength(1);

    revealDiffLine(merge.b, 50);

    expect(merge.a.dom.querySelectorAll('.cm-collapsedLines')).toHaveLength(0);
    expect(merge.b.dom.querySelectorAll('.cm-collapsedLines')).toHaveLength(0);
    expect(focusedLineNumber(merge.b.state)).toBe(50);
    merge.destroy();
    parent.remove();
  });

  test('leaves the collapsed regions alone when the line is already visible', () => {
    const parent = document.createElement('div');
    document.body.append(parent);
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: changed,
        extensions: [unifiedMergeView({ original, mergeControls: false, collapseUnchanged: DIFF_COLLAPSE })],
      }),
    });

    revealDiffLine(view, 3);

    expect(view.dom.querySelectorAll('.cm-collapsedLines')).toHaveLength(1);
    expect(focusedLineNumber(view.state)).toBe(3);
    view.destroy();
    parent.remove();
  });

  test('clamps a line past the end of the document to the last line', () => {
    const parent = document.createElement('div');
    document.body.append(parent);
    const view = new EditorView({ parent, state: EditorState.create({ doc: 'a\nb' }) });

    revealDiffLine(view, 10);

    expect(focusedLineNumber(view.state)).toBe(2);
    view.destroy();
    parent.remove();
  });
});
