import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { softWrapExtensions, WRAP_HANG_CH } from '@/lib/codemirror/soft-wrap';

/** Mounts an editor with the given soft-wrap setting and returns its first line element. */
function firstLine(softWrap: boolean): { line: HTMLElement; view: EditorView } {
  const parent = document.createElement('div');
  document.body.append(parent);
  const view = new EditorView({ state: EditorState.create({ doc: 'a long line', extensions: softWrapExtensions(softWrap) }), parent });
  const line = view.contentDOM.querySelector<HTMLElement>('.cm-line');
  if (line === null) throw new Error('no line rendered');
  return { line, view };
}

describe('softWrapExtensions', () => {
  test('a wrapped line continues further in than it starts, and its first row stays in place', () => {
    const { line, view } = firstLine(true);
    expect(view.contentDOM).toHaveClass('cm-lineWrapping');
    const style = getComputedStyle(line);
    expect(style.textIndent).toBe(`-${WRAP_HANG_CH}ch`);
    // The browser may reorder the sum; what matters is the base padding plus the hang.
    expect(style.paddingLeft).toMatch(new RegExp(String.raw`^calc\((6px \+ ${WRAP_HANG_CH}ch|${WRAP_HANG_CH}ch \+ 6px)\)$`));
    view.destroy();
  });

  test('a line with a tab does not hang, so its tabs keep their width; the mark follows the text', () => {
    const { line, view } = firstLine(true);
    expect(line).not.toHaveClass('cm-tabbed-line');
    view.dispatch({ changes: { from: 0, insert: '\t' } });
    const tabbed = view.contentDOM.querySelector('.cm-line');
    if (tabbed === null) throw new Error('no line rendered');
    expect(tabbed).toHaveClass('cm-tabbed-line');
    expect(getComputedStyle(tabbed).textIndent).toMatch(/^0(px)?$/);
    expect(getComputedStyle(tabbed).paddingLeft).toBe('6px');
    view.dispatch({ changes: { from: 0, to: 1 } });
    expect(view.contentDOM.querySelector('.cm-tabbed-line')).toBeNull();
    view.destroy();
  });

  test('without soft wrap there is no wrapping and no hanging indent', () => {
    const { line, view } = firstLine(false);
    expect(view.contentDOM).not.toHaveClass('cm-lineWrapping');
    expect(getComputedStyle(line).textIndent).not.toBe(`-${WRAP_HANG_CH}ch`);
    view.destroy();
  });
});
