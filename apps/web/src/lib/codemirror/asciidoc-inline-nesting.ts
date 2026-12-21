import { dataCellTextRange } from './asciidoc-data-table';
import type { Input, NestedParse, Parser, SyntaxNodeRef } from '@lezer/common';

/** The formatting spans whose text is parsed for the markup inside it, and the mark each is written with. */
const SPAN_MARKS: Readonly<Record<string, string>> = {
  Bold: '*', Italic: '_', Monospace: '`', Highlight: '#', RoleSpan: '#', Subscript: '~', Superscript: '^',
};

/** An inline macro whose bracketed text is the words the reader sees: a link, an email link, an xref. */
const LABELLED_MACRO_RE = /^(?:link:|mailto:|xref:|(?:https?|ftp|irc):\/\/)/;

/** The spans written with a doubled mark too (`**bold**`), beside the single one. */
const DOUBLED_SPANS = new Set(['Bold', 'Italic', 'Monospace', 'Highlight', 'RoleSpan']);

/** A character that may open markup inside a span; a span with none needs no parse of its own. */
const MARKUP_RE = /[*_`#~^<[{(&+:"'\\]/;

/**
 * Where the text of a formatting span lies between its marks: past `[.role]`, if any, and the opening
 * mark, up to the closing one.
 *
 * @param name - The span's node name (`Bold`, `RoleSpan`…).
 * @param span - The span as written, marks included.
 * @returns The text's range within the span, or `null` when the node is no formatting span.
 */
export function spanTextRange(name: string, span: string): { from: number; to: number } | null {
  const mark = SPAN_MARKS[name];
  if (mark === undefined) return null;
  const open = span.startsWith('[') ? span.indexOf(']') + 1 : 0;
  if (span[open] !== mark) return null;
  const width = DOUBLED_SPANS.has(name) && span[open + 1] === mark ? 2 : 1;
  return { from: open + width, to: span.length - width };
}

/** `[from, to)` of `text` without surrounding whitespace, or `null` when nothing else is left. */
function trimmedRange(text: string, from: number, to: number): { from: number; to: number } | null {
  const inner = text.slice(from, to);
  const start = from + inner.length - inner.trimStart().length;
  const end = from + inner.trimEnd().length;
  return start < end ? { from: start, to: end } : null;
}

/** A link whose target is wrapped in a passthrough, which may hold a `[` of its own. */
const PASSED_TARGET_RE = /^link:(?:\+{3}.+?\+{3}|\+{2}.+?\+{2}|\${2}.+?\${2}|pass:\[[^\]]*\])/;

/** Brackets that open with a named attribute (`[window=_blank]`): the link shows its target, not a label. */
const ATTRIBUTE_FIRST_RE = /^[ \t]*[\p{L}\p{N}_][\p{L}\p{N}_.-]*[ \t]*=/u;

/**
 * The label a link or cross-reference shows in place of its target (`<<id,the guide>>`,
 * `link:url[the guide^]`, `https://url[the guide,window=_blank]`, `mailto:me@x.org[me,Subject]`).
 *
 * @param name - The node's name: `InlineMacro`, or `XrefLabel` for the label of a `<<…>>`.
 * @param source - The node as written.
 * @returns The label's range in it, without quotes, the `^` new-window mark or trailing attributes, or
 *   `null` when it shows none.
 */
export function labelRange(name: string, source: string): { from: number; to: number } | null {
  if (name === 'XrefLabel') return trimmedRange(source, 0, source.length);
  if (name !== 'InlineMacro' || !LABELLED_MACRO_RE.test(source) || !source.endsWith(']')) return null;
  const from = source.indexOf('[', PASSED_TARGET_RE.exec(source)?.[0].length ?? 0) + 1;
  let to = source.length - 1;
  if (source[from] === '"') {
    const close = source.indexOf('"', from + 1);
    return close === -1 || close >= to ? null : trimmedRange(source, from + 1, close);
  }
  // Attributes follow the label once one is named; an email link's subject and body need no name.
  const content = source.slice(from, to);
  if (ATTRIBUTE_FIRST_RE.test(content)) return null;
  const comma = content.indexOf(',');
  if (comma !== -1 && (content.includes('=') || source.startsWith('mailto:'))) to = from + comma;
  if (source[to - 1] === '^') to--;
  return trimmedRange(source, from, to);
}

/**
 * Where the text of a footnote lies in its macro: between the brackets, past the id in the older
 * `footnoteref:[id,text]`.
 *
 * @param source - The macro as written.
 * @returns The text's range, or `null` when the macro only refers to a footnote by its id.
 */
export function footnoteTextRange(source: string): { from: number; to: number } | null {
  const open = source.indexOf('[') + 1;
  const comma = source.startsWith('footnoteref:') ? source.indexOf(',', open) + 1 : open;
  return comma === 0 ? null : trimmedRange(source, comma, source.length - 1);
}

/** The inline nodes beside the formatting spans that hold text with markup of its own. */
const LABEL_NODES = new Set(['InlineMacro', 'XrefLabel', 'Footnote']);

/** The cells of a delimited-data table whose text holds inline markup; a literal cell's is verbatim. */
const INLINE_DATA_CELLS = new Set([
  'DataCell', 'HeaderDataCell', 'HeaderStyleDataCell', 'StrongDataCell', 'EmphasisDataCell', 'MonospaceDataCell',
]);

/** Whether a node is a cell of a comma- or tab-separated table, which may be quoted. */
export function isQuotedDataCell(node: SyntaxNodeRef): boolean {
  return node.node.parent?.name === 'CsvTableBlock';
}

/**
 * Parse the text of a cell of a delimited-data table (`,===`): inline markup, or the blocks of an AsciiDoc cell.
 *
 * @param node - The node the outer parse produced.
 * @param input - The document.
 * @param inlineParser - The parser for inline text.
 * @param blockParser - The parser for an AsciiDoc cell's blocks.
 * @returns The nested parse, or `null` for any other node or a text with nothing to parse.
 */
export function nestDataCell(node: SyntaxNodeRef, input: Input, inlineParser: () => Parser, blockParser: () => Parser): NestedParse | null {
  const holdsBlocks = node.name === 'AsciidocDataCell';
  if (!holdsBlocks && !INLINE_DATA_CELLS.has(node.name)) return null;
  const source = input.read(node.from, node.to);
  const range = dataCellTextRange(source, isQuotedDataCell(node));
  if (range === null || (!holdsBlocks && !MARKUP_RE.test(source.slice(range.from, range.to)))) return null;
  return {
    parser: holdsBlocks ? blockParser() : inlineParser(),
    overlay: [{ from: node.from + range.from, to: node.from + range.to }],
  };
}

/**
 * Parse the text of a formatting span, a link's label or a footnote for the markup nested in it
 * (`*see _this_ link:a[the `x` page]*`).
 *
 * The tokenizer reads a span as one token, since only it can apply the word-boundary rules; the nested
 * tree is laid over the text between the marks, so the span's own node stays as it was.
 *
 * @param node - The node the outer parse produced.
 * @param input - The document.
 * @param parserFor - The parser for text inside a span of the given node name.
 * @returns The nested parse, or `null` for any other node or a text with no markup in it.
 */
export function nestInlineMarkup(node: SyntaxNodeRef, input: Input, parserFor: (span: string) => Parser): NestedParse | null {
  if (SPAN_MARKS[node.name] === undefined && !LABEL_NODES.has(node.name)) return null;
  const span = input.read(node.from, node.to);
  const range = node.name === 'Footnote' ? footnoteTextRange(span) : (spanTextRange(node.name, span) ?? labelRange(node.name, span));
  if (range === null || range.from >= range.to || !MARKUP_RE.test(span.slice(range.from, range.to))) return null;
  return { parser: parserFor(node.name), overlay: [{ from: node.from + range.from, to: node.from + range.to }] };
}
