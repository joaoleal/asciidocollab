import { EditorView } from '@codemirror/view';
import type { Extension } from '@codemirror/state';

/** How much further a wrapped line's continuation starts than its first row, in `ch`. */
export const WRAP_HANG_CH = 2;

/**
 * Hanging indent for soft-wrapped lines: every row after a line's first starts {@link WRAP_HANG_CH}
 * characters further in, so a wrapped line can no longer be mistaken for the next line. The first
 * row keeps its place (`text-indent` pulls it back by what the padding adds). Inline-block content
 * inside a line, such as a widget, resets the indent so it is not pulled left as well.
 */
const hangingIndent = EditorView.theme({
  '.cm-content.cm-lineWrapping .cm-line': {
    paddingLeft: `calc(6px + ${WRAP_HANG_CH}ch)`,
    textIndent: `-${WRAP_HANG_CH}ch`,
  },
  '.cm-content.cm-lineWrapping .cm-line *': { textIndent: '0' },
});

/**
 * What the soft-wrap preference turns on: wrapping, and the hanging indent that shows where a line
 * wrapped.
 *
 * @param softWrap - Whether the user wants long lines wrapped.
 * @returns The extensions for the editor's line-wrap compartment.
 */
export function softWrapExtensions(softWrap: boolean): Extension[] {
  return softWrap ? [EditorView.lineWrapping, hangingIndent] : [];
}
