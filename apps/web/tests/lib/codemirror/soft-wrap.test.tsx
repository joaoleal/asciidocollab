import { EditorState, type Extension } from '@codemirror/state';
import { Decoration, EditorView } from '@codemirror/view';
import { softWrapExtensions, WRAP_HANG_CH } from '@/lib/codemirror/soft-wrap';

/** Mounts an editor with the given soft-wrap setting and returns its first line element. */
function firstLine(softWrap: boolean, more: Extension = []): { line: HTMLElement; view: EditorView } {
  const parent = document.createElement('div');
  document.body.append(parent);
  const view = new EditorView({ state: EditorState.create({ doc: 'a long line', extensions: [softWrapExtensions(softWrap), more] }), parent });
  const line = view.contentDOM.querySelector<HTMLElement>('.cm-line');
  if (line === null) throw new Error('no line rendered');
  return { line, view };
}

/** What decides where a line's text starts and how much room it has. */
function box(line: HTMLElement) {
  const { marginLeft, marginRight, paddingLeft, paddingRight, textIndent } = getComputedStyle(line);
  return { marginLeft: Number.parseFloat(marginLeft) || 0, marginRight: Number.parseFloat(marginRight) || 0, paddingLeft, paddingRight, textIndent };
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

  test('a line inside a collaborator\'s selection keeps its place and its width', () => {
    // How y-codemirror styles and marks a fully selected line.
    const remote = [
      EditorView.baseTheme({ '.cm-yLineSelection': { padding: 0, margin: '0px 2px 0px 4px' } }),
      EditorView.decorations.of(Decoration.set([Decoration.line({ class: 'cm-yLineSelection' }).range(0)])),
    ];
    const plain = firstLine(true);
    const selected = firstLine(true, remote);
    expect(selected.line).toHaveClass('cm-yLineSelection');
    expect(box(selected.line)).toEqual(box(plain.line));
    plain.view.destroy();
    selected.view.destroy();
  });

  test('without soft wrap there is no wrapping and no hanging indent', () => {
    const { line, view } = firstLine(false);
    expect(view.contentDOM).not.toHaveClass('cm-lineWrapping');
    expect(getComputedStyle(line).textIndent).not.toBe(`-${WRAP_HANG_CH}ch`);
    view.destroy();
  });
});
