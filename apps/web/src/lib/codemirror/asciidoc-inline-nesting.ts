import type { Input, NestedParse, Parser, SyntaxNodeRef } from '@lezer/common';

/** The formatting spans whose text is parsed for the markup inside it, and the mark each is written with. */
const SPAN_MARKS: Readonly<Record<string, string>> = {
  Bold: '*', Italic: '_', Monospace: '`', Highlight: '#', RoleSpan: '#', Subscript: '~', Superscript: '^',
};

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

/**
 * Parse the text of a formatting span for the markup nested in it (`*see _this_ link:a[page]*`).
 *
 * The tokenizer reads a span as one token, since only it can apply the word-boundary rules; the nested
 * tree is laid over the text between the marks, so the span's own node stays as it was.
 *
 * @param node - The node the outer parse produced.
 * @param input - The document.
 * @param parserFor - The parser for text inside a span of the given node name.
 * @returns The nested parse, or `null` for any other node or a span with no markup in it.
 */
export function nestInlineMarkup(node: SyntaxNodeRef, input: Input, parserFor: (span: string) => Parser): NestedParse | null {
  if (SPAN_MARKS[node.name] === undefined) return null;
  const span = input.read(node.from, node.to);
  const range = spanTextRange(node.name, span);
  if (range === null || range.from >= range.to || !MARKUP_RE.test(span.slice(range.from, range.to))) return null;
  return { parser: parserFor(node.name), overlay: [{ from: node.from + range.from, to: node.from + range.to }] };
}
