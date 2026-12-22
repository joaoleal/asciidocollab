import type { EditorState, TransactionSpec } from '@codemirror/state';
import type { Command } from '@codemirror/view';
import { language } from '@codemirror/language';
import type { Parser } from '@lezer/common';
import { enclosingBlock, isVerbatimAt } from './asciidoc-verbatim';

/** The six inline styles the toolbar can apply and remove. */
export type InlineFormat = 'bold' | 'italic' | 'monospace' | 'highlight' | 'subscript' | 'superscript';

/** Where a style's markup sits in the document: its outer bounds and how many mark characters open and close it. */
export interface InlineSpan {
  /** Document position of the opening mark. */
  from: number;
  /** Document position just after the closing mark. */
  to: number;
  /** Characters in each of the opening and closing marks: 1 constrained, 2 unconstrained. */
  markerLength: number;
  /** Characters of opening markup, a role in front of the marks included (`[.role]*`); the marks alone when absent. */
  openLength?: number;
}

interface FormatSpec {
  mark: string;
  placeholder: string;
  // Whether the grammar reads the doubled (unconstrained) form as one node; otherwise only the inner single form is
  // a node and the doubling is recognised around it.
  doubledNode: boolean;
}

const FORMATS: Readonly<Record<InlineFormat, FormatSpec>> = {
  bold: { mark: '*', placeholder: 'bold', doubledNode: true },
  italic: { mark: '_', placeholder: 'italic', doubledNode: true },
  monospace: { mark: '`', placeholder: 'code', doubledNode: true },
  highlight: { mark: '#', placeholder: 'highlight', doubledNode: true },
  subscript: { mark: '~', placeholder: 'sub', doubledNode: false },
  superscript: { mark: '^', placeholder: 'sup', doubledNode: false },
};

const FORMAT_OF_NODE: Readonly<Record<string, InlineFormat>> = {
  Bold: 'bold',
  Italic: 'italic',
  Monospace: 'monospace',
  Highlight: 'highlight',
  Subscript: 'subscript',
  Superscript: 'superscript',
};

/**
 * `selected` (or `placeholder` when nothing is selected) wrapped in `mark`, with the inner text's bounds in the result.
 *
 * @param selected - Text being wrapped.
 * @param mark - Mark written on both sides.
 * @param placeholder - Text wrapped instead when `selected` is empty.
 * @returns The text to insert and where its inner text starts and ends.
 */
export function wrapWith(selected: string, mark: string, placeholder = ''): { insert: string; innerFrom: number; innerTo: number } {
  const inner = selected === '' ? placeholder : selected;
  return { insert: `${mark}${inner}${mark}`, innerFrom: mark.length, innerTo: mark.length + inner.length };
}

/** STEM content is maths, not prose: inline styles do not apply there either. */
const STEM_BLOCK: ReadonlySet<string> = new Set(['StemBlock']);

/**
 * Line starts that are not inline text: indentation, a section marker, a block-title dot, or a list marker (with a
 * checkbox). They are stripped so the rest parses as a plain paragraph line, where the grammar reads inline styles.
 * Indentation goes too: an indented line read alone is a literal paragraph, while the positions where one really is
 * verbatim are refused before this.
 */
const LINE_PREFIX = /^[ \t]*(?:(?:={1,6}|#{1,6})[ \t]+|\.(?=[^.\s])|(?:\*{1,5}|-|\.{1,5}|\d+\.)[ \t]+(?:\[[ xX*]\][ \t]+)?)?/;

/**
 * `[.role]#text#` or `[#id]#text#`: the grammar's node for `#` marks with an attribute list in front. Asciidoctor renders
 * it as a span carrying the role or id, not a `<mark>`, so it is no highlight; the styles written inside it still count.
 */
const ROLE_SPAN_NODE = 'RoleSpan';

/** What the selection lies inside: each inline style with its span, and the innermost role span, if any. */
interface InlineContext {
  spans: Map<InlineFormat, InlineSpan>;
  /** The innermost role span's `#` marks and the text between them; its attribute list is left out. */
  roleSpan: InlineSpan | null;
  /** Whether any enclosing role span is unconstrained (`##`): its closing marks would match a `##` written inside. */
  inUnconstrainedRoleSpan: boolean;
}

/** The style spans of `text` containing `[from, to]` (relative to `text`), shifted by `base`, innermost last. */
function spansIn(parser: Parser, text: string, base: number, from: number, to: number, context: InlineContext): void {
  const found = context.spans;
  const inner: Array<[number, number]> = [];
  parser.parse(text).iterate({
    enter(node) {
      if (node.name === ROLE_SPAN_NODE) {
        const open = text.indexOf(']', node.from) + 1;
        const markerLength = text[open + 1] === '#' && text[node.to - 2] === '#' ? 2 : 1;
        if (open === 0 || open + markerLength > from || to > node.to - markerLength) return;
        context.roleSpan = { from: base + open, to: base + node.to, markerLength };
        if (markerLength === 2) context.inUnconstrainedRoleSpan = true;
        inner.push([open + markerLength, node.to - markerLength]);
        return;
      }
      const format = FORMAT_OF_NODE[node.name];
      if (format === undefined) return;
      const { mark, doubledNode } = FORMATS[format];
      let start = node.from;
      let end = node.to;
      let markerLength = 1;
      // A role in front of the marks (`[.role]*bold*`) is part of the span's opening markup.
      const role = text[start] === '[' ? text.indexOf(']', start) + 1 - start : 0;
      if (role > 0) {
        markerLength = text[start + role + 1] === mark && text[end - 2] === mark ? 2 : 1;
        const coversSpan = from === start && to === end;
        if (!coversSpan && (start + role + markerLength > from || to > end - markerLength)) return;
        found.set(format, { from: base + start, to: base + end, markerLength, openLength: role + markerLength });
        inner.push([start + role + markerLength, end - markerLength]);
        return;
      }
      if (doubledNode && text.startsWith(mark.repeat(2), start) && end - start >= 4 && text.slice(end - 2, end) === mark.repeat(2)) {
        markerLength = 2;
      } else if (!doubledNode && text[start - 1] === mark && text[end] === mark) {
        start -= 1;
        end += 1;
        markerLength = 2;
      }
      // Inside means within the marks, or a selection of exactly the styled text marks included.
      const covered = from === start && to === end;
      if (!covered && (start + markerLength > from || to > end - markerLength)) return;
      found.set(format, { from: base + start, to: base + end, markerLength });
      inner.push([start + markerLength, end - markerLength]);
    },
  });
  // A style written inside another is one opaque token to the grammar, so its content is read again on its own.
  for (const [start, end] of inner) spansIn(parser, text.slice(start, end), base + start, from - start, to - start, context);
}

/**
 * Every inline style the main selection lies wholly inside, with the span of each.
 *
 * Only the selection's line is parsed, on its own, with the document's AsciiDoc parser: a lone line reads as the first
 * line of a paragraph, so styles on continuation lines, in block bodies, titles and table cells are found by the same
 * rules the highlighter uses. Nothing is found inside listing, literal, passthrough, comment or STEM blocks.
 * Limit: a style crossing a line break is not found; toggling there wraps, as before. A multi-line parse would
 * lift that.
 *
 * @param state - Editor state asked.
 * @returns The styles found, each with its span, and the role span around the selection; empty when there is no
 * parser or none applies.
 */
function inlineContextAt(state: EditorState): InlineContext {
  const found: InlineContext = { spans: new Map(), roleSpan: null, inUnconstrainedRoleSpan: false };
  const parser = state.facet(language)?.parser;
  const { from, to } = state.selection.main;
  const line = state.doc.lineAt(from);
  if (parser === undefined || to > line.to) return found;
  if (isVerbatimAt(state, from) || enclosingBlock(state, from, STEM_BLOCK)) return found;
  const prefix = LINE_PREFIX.exec(line.text)?.[0].length ?? 0;
  const base = line.from + prefix;
  if (from < base) return found;
  spansIn(parser, line.text.slice(prefix), base, from - base, to - base, found);
  return found;
}

/**
 * The inline styles the main selection lies wholly inside.
 *
 * @param state - Editor state asked.
 * @returns The styles, for the toolbar's pressed states.
 */
export function activeInlineFormats(state: EditorState): ReadonlySet<InlineFormat> {
  return new Set(inlineContextAt(state).spans.keys());
}

/**
 * The span of `format` around the main selection, if the selection lies wholly inside one.
 *
 * @param state - Editor state asked.
 * @param format - Style looked for.
 * @returns The span, or `null` when the selection is not inside that style.
 */
export function inlineFormatAt(state: EditorState, format: InlineFormat): InlineSpan | null {
  return inlineContextAt(state).spans.get(format) ?? null;
}

/**
 * The change that toggles `format` at the main selection: inside the style it removes the opening and closing marks,
 * keeping the cursor or selection on the same text; elsewhere it wraps the selection, or a selected placeholder, in
 * the marks.
 *
 * Inside a role span (`[.role]#text#`) a highlight is written with unconstrained marks, which Asciidoctor reads before
 * the span's own: `[.role]#te##x##t#`. Where those marks would touch the span's (`[.role]###x##t#`), or any enclosing
 * role span is unconstrained (its `##` would close on them), no highlight mark would parse, so nothing changes.
 *
 * @param state - Editor state the change applies to.
 * @param format - Style toggled.
 * @returns The transaction to dispatch, or `null` when the style cannot be written there.
 */
export function toggleInlineFormatChange(state: EditorState, format: InlineFormat): TransactionSpec | null {
  const { spans, roleSpan, inUnconstrainedRoleSpan } = inlineContextAt(state);
  const span = spans.get(format) ?? null;
  if (span !== null) {
    return {
      changes: [
        { from: span.from, to: span.from + (span.openLength ?? span.markerLength) },
        { from: span.to - span.markerLength, to: span.to },
      ],
    };
  }
  const { placeholder } = FORMATS[format];
  let { mark } = FORMATS[format];
  const { from, to } = state.selection.main;
  if (format === 'highlight' && roleSpan !== null) {
    const touchesMarks = from === roleSpan.from + roleSpan.markerLength || to === roleSpan.to - roleSpan.markerLength;
    if (inUnconstrainedRoleSpan || touchesMarks) return null;
    mark = mark.repeat(2);
  }
  const { insert, innerFrom, innerTo } = wrapWith(state.sliceDoc(from, to), mark, placeholder);
  return { changes: { from, to, insert }, selection: { anchor: from + innerFrom, head: from + innerTo } };
}

/**
 * A command toggling `format`, for key bindings and the toolbar alike.
 *
 * @param format - Style toggled.
 * @returns The command; it handles the key unless the editor is read-only or the style cannot be written there, where
 * it changes nothing.
 */
export function toggleInlineFormat(format: InlineFormat): Command {
  return (view) => {
    if (view.state.readOnly) return false;
    const change = toggleInlineFormatChange(view.state, format);
    if (change === null) return false;
    view.dispatch(change);
    return true;
  };
}
