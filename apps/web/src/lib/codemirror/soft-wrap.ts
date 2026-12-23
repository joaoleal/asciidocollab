import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { RangeSetBuilder, type Extension } from '@codemirror/state';

/** How much further a wrapped line's continuation starts than its first row, in `ch`. */
export const WRAP_HANG_CH = 2;

/**
 * Hanging indent for soft-wrapped lines: every row after a line's first starts {@link WRAP_HANG_CH}
 * characters further in, so a wrapped line can no longer be mistaken for the next line. The first
 * row keeps its place (`text-indent` pulls it back by what the padding adds). Inline-block content
 * inside a line, such as a widget, resets the indent so it is not pulled left as well. A line with a tab
 * has no hang: tab stops are counted from the padding, so pulling the first row back would change how wide
 * its tabs are, and tab-indented text would stop lining up. A line inside a collaborator's selection
 * (`cm-yLineSelection`) trades its padding for a margin, which would add to the hang, so it keeps the padding
 * of any other line: a selection made elsewhere must not move or re-wrap the text here.
 */
const hangingIndent = EditorView.theme({
  '.cm-content.cm-lineWrapping .cm-line': {
    paddingLeft: `calc(6px + ${WRAP_HANG_CH}ch)`,
    textIndent: `-${WRAP_HANG_CH}ch`,
  },
  '.cm-content.cm-lineWrapping .cm-line.cm-yLineSelection': { margin: '0', paddingRight: '2px' },
  '.cm-content.cm-lineWrapping .cm-line *': { textIndent: '0' },
  '.cm-content.cm-lineWrapping .cm-line.cm-tabbed-line': { paddingLeft: '6px', textIndent: '0' },
});

/** Marks the visible lines that contain a tab. */
function tabbedLines(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const tabbed = Decoration.line({ class: 'cm-tabbed-line' });
  // A fold splits a line over two visible ranges; it is marked once.
  let done = -1;
  for (const { from, to } of view.visibleRanges) {
    for (let position = from; position <= to;) {
      const line = view.state.doc.lineAt(position);
      if (line.from > done && line.text.includes('\t')) builder.add(line.from, line.from, tabbed);
      done = line.from;
      position = line.to + 1;
    }
  }
  return builder.finish();
}

/** Keeps the marks on lines with a tab current as the text and the visible part change. */
const tabbedLineMarks = ViewPlugin.define(
  (view) => ({
    decorations: tabbedLines(view),
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged) this.decorations = tabbedLines(update.view);
    },
  }),
  { decorations: (plugin) => plugin.decorations },
);

/**
 * What the soft-wrap preference turns on: wrapping, and the hanging indent that shows where a line
 * wrapped.
 *
 * @param softWrap - Whether the user wants long lines wrapped.
 * @returns The extensions for the editor's line-wrap compartment.
 */
export function softWrapExtensions(softWrap: boolean): Extension[] {
  return softWrap ? [EditorView.lineWrapping, hangingIndent, tabbedLineMarks] : [];
}
