import { EditorState, Prec } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { asciidocBlockDecorations, SPAN_MARK_CLASS } from '@/lib/codemirror/asciidoc-block-decorations';
import { asciidoc } from '@/lib/codemirror/asciidoc-language';
import { asciidocTheme } from '@/lib/codemirror/asciidoc-theme';

/** The first line of `doc`, as the editor draws it. */
function drawnLine(doc: string): Element | null {
  const view = new EditorView({
    parent: document.body,
    state: EditorState.create({ doc, extensions: [asciidoc(), Prec.highest(asciidocTheme), asciidocBlockDecorations()] }),
  });
  return view.dom.querySelector('.cm-line');
}

test('a code span is one box, its faint marks inside it', () => {
  const line = drawnLine('A `code` b');
  const boxes = [...(line?.children ?? [])].filter((element) => element.textContent?.includes('`'));
  expect(boxes.map((box) => box.textContent)).toEqual(['`code`']);
  expect([...boxes[0].querySelectorAll(`.${SPAN_MARK_CLASS}`)].map((mark) => mark.textContent)).toEqual(['`', '`']);
});

test('the marks follow an edit', () => {
  const line = drawnLine('A b');
  const view = line instanceof HTMLElement ? EditorView.findFromDOM(line) : null;
  view?.dispatch({ changes: { from: 2, to: 3, insert: '*b*' } });
  expect([...(view?.dom.querySelectorAll(`.${SPAN_MARK_CLASS}`) ?? [])].map((mark) => mark.textContent)).toEqual(['*', '*']);
});
