/**
 * The AsciiDoc token grammar for the extraction engine: every regular expression the structural
 * analysis matches against, in one place. Keeping the grammar centralized means a rule tweak happens
 * once and every concern (references, symbols, attribute resolution, include graph, level offset) sees
 * it consistently. The single copy shared by the server (`@asciidocollab/domain`) and the editor
 * (`apps/web`).
 */

export const XREF_RE = /<<([^,>\n<]+)(?:,[^>\n<]*)?>>|xref:((?:(?!xref:)[^[\n])+)\[/g;
// An include directive must occupy the WHOLE line (trailing whitespace only) to be processed by
// Asciidoctor — `include::x[] trailing` is a paragraph, not a directive. End-anchored so the symbol
// index, reference extraction, and offset/inheritance walks all agree with the preview assembler.
export const INCLUDE_RE = /^[ \t]*include::((?:(?!include::)[^[\n])+)\[((?:(?!include::)[^\]\n])*)\][ \t]*$/gm;
export const IMAGE_RE = /image::?((?:(?!image:)[^[\n])+)\[/g;
export const ATTR_REF_RE = /\{([A-Za-z0-9][\w-]*)\}/g;
// An anchor: a bibliography entry `[[[id]]]` / `[[[id,label]]]`, `[[id]]` / `[[id,reftext]]`, `[#id]`, or
// `anchor:id[]`. The bibliography form comes first so its id is matched from its own opening bracket.
// The label / reftext may hold single brackets (`[[fig,Figure [1]]]`) but runs to the first `]]` and
// never across a `[[`, so a scan from one opener never runs past the next.
export const ANCHOR_RE = /\[\[\[([\p{L}_:][\p{L}\p{N}_:.-]*)(?:,(?:[^[\]\n]|\[(?!\[)|\](?!\]))*)?\]\]\]|\[\[([\p{L}_:][\p{L}\p{N}_:.-]*)(?:,(?:[^[\]\n]|\[(?!\[)|\](?!\]))*)?\]\]|\[#([\p{L}_:][\p{L}\p{N}_:.-]*)\]|anchor:([\p{L}_:](?:(?!anchor:)[\p{L}\p{N}_:.-])*)\[/gu;

/**
 * The id an `ANCHOR_RE` match declares, whichever of its four forms matched.
 *
 * @param match - A match of {@link ANCHOR_RE}.
 * @returns The anchor id, or `undefined` when no form captured one.
 */
export function anchorId(match: RegExpMatchArray): string | undefined {
  return match[1] ?? match[2] ?? match[3] ?? match[4];
}
// The name an attribute entry starts with; group 2 marks an unset.
export const ATTR_DEF_RE = /^:([A-Za-z0-9][\w-]*)(!?):/;
// Attribute definition WITH its value: `:name: value` (an unset `:name!:` does not match). Group 2
// captures the raw remainder of the line; the caller trims surrounding spaces/tabs. Capturing the
// whole tail (rather than a `[ \t]*(value)[ \t]*$` sandwich) keeps matching linear — the two
// whitespace runs around an optional value are a polynomial-ReDoS shape flagged by CodeQL.
export const ATTR_DEF_VALUE_RE = /^:([A-Za-z0-9][\w-]*):(.*)$/gm;
// A single attribute-entry LINE (anchored, not global): a set `:name: value`, a prefix unset
// `:!name:`, or a suffix unset `:name!:`. Group 1/3 = name (set / suffix-unset), group 2 = value,
// group 4 = prefix-unset name. Used by the line-scanning event builder so wrapping continuation
// (a trailing `\`) and unset can be handled, which the global value regex cannot express.
export const ATTR_ENTRY_LINE_RE = /^:([A-Za-z0-9][\w-]*):[ \t]*([^ \t\n][^\n]*|)$|^:!([A-Za-z0-9][\w-]*):[ \t]*$|^:([A-Za-z0-9][\w-]*)!:[ \t]*$/;
// Inline attribute assignment in body text: `{set:name:value}` (set) or `{set:name!}` (unset).
export const INLINE_SET_RE = /\{set:([A-Za-z0-9][\w-]*)(?:!|:([^{}]*))\}/g;
// A soft-set precedence marker: a value ending in `@` is an overridable default (Asciidoctor
// soft-set), so it must NOT clobber an attribute already in scope. The marker is stripped.
export const SOFT_SET_SUFFIX = '@';
// A trailing `\` past a space continues an attribute value on the next line; one right after text, as in a
// Windows path, is part of the value.
export const VALUE_CONTINUATION_RE = / \\[ \t]*$/;
// Partial-include selectors in an include directive's attribute list: `tags=`/`tag=` and `lines=`.
// The value may be quoted; tokens are separated by `;` or `,`.
export const INCLUDE_TAGS_RE = /\btags?\s*=\s*(?:"([^"]*)"|'([^']*)'|([^,\]]+))/;
export const INCLUDE_LINES_RE = /\blines\s*=\s*(?:"([^"]*)"|'([^']*)'|([^,\]]+))/;
export const SELECTOR_SEPARATOR_RE = /[;,]/;
// An explicit block id (`[#id]` or `[[id]]`) on its own line. When it sits
// immediately above a heading it overrides the auto-generated section id. As in Asciidoctor, the
// reference text of `[[id,text]]` runs to the last `]]` on the line, so it may end in a bracket.
export const SECTION_ID_ATTR_RE = /^[ \t]*(?:\[#([\p{L}_:][\p{L}\p{N}_:.-]*)\]|\[\[([\p{L}_:][\p{L}\p{N}_:.-]*)(?:,.*)?\]\])[ \t]*$/u;
// A `==`-line is only a section title at a block boundary. Plain prose opens a paragraph that
// absorbs every following non-blank line until a blank line, so `prose\n== Foo` is paragraph text,
// not a heading. A blank line, a closing delimited block, or a single-line block construct keeps the
// next line at a boundary.
// A table fence is one of `|`, `,`, `:` and `!` and three or more `=`; like every fence, only the same line closes it.
export const DELIMITER_LINE_RE = /^(?:-{4,}|\.{4,}|\+{4,}|\/{4,}|={4,}|\*{4,}|_{4,}|--|[|,:!]={3,})[ \t]*$/;
// The fence of a block that holds other blocks, or of a table. Group 1 is the fence without trailing whitespace.
export const COMPOUND_FENCE_RE = /^(={4,}|\*{4,}|_{4,}|--|[|,:!]={3,})[ \t]*$/;
const BOUNDARY_CONSTRUCT_RE = /^(?::!?[\p{L}\p{N}_][\p{L}\p{N}_-]*!?:|\[.+\]$|\.[^\s.[]|\/\/|[A-Za-z0-9_-]+::\S)/u;

/**
 * Whether a line at a block boundary is a block of its own on one line, or leads up to one: an attribute
 * entry, a block attribute line or anchor, a block title, a comment or a block macro. Unlike text it opens no
 * paragraph, so a title right below it is one.
 *
 * @param line - The line; whitespace around it is ignored.
 * @returns `false` for text, a list item, a title and a fence.
 */
export function isBoundaryBlockConstruct(line: string): boolean {
  return BOUNDARY_CONSTRUCT_RE.test(line.trim());
}
// Verbatim/comment delimited-block fences whose bodies are NOT subject to xref/attribute/macro
// substitution: listing (`----`), literal (`....`), passthrough (`++++`), and comment (`////`).
// Example/sidebar/quote/open blocks DO substitute, so they are deliberately excluded here. The
// fence must begin at column 0 (only trailing whitespace allowed) — Asciidoctor does not treat an
// INDENTED run as a delimiter, so matching a trimmed line would mask real references after stray
// indented content. Capture group 1 is the delimiter token (length-sensitive close matching).
export const VERBATIM_FENCE_RE = /^(-{4,}|\.{4,}|\+{4,}|\/{4,})[ \t]*$/;
// An attribute-form `:leveloffset:` entry: a relative `+N`/`-N` shift, an absolute `N` set, or an
// unset that returns to the base. Asciidoctor unsets an attribute with EITHER the prefix form
// (`:!leveloffset:`, group 1) or the suffix form (`:leveloffset!:`, group 2); an empty value (group 3)
// is also a reset. Mirrors the document-order `ATTR_ENTRY_LINE_RE` unset handling so the assembler's
// inlined offset tracking agrees with the resolution layer's event-based walk for both unset forms.
export const LEVELOFFSET_ENTRY_RE = /^:(!?)leveloffset(!?):[ \t]*([^ \t\n][^\n]*|)$/;

// The line Asciidoctor reads as block attributes or a block anchor, which ends the paragraph above it: stricter
// than any bracketed line, so `[-x]` is text.
export const BLOCK_ATTRIBUTES_RE = /^\[(?:|[\p{L}\p{N}_.#%{,"'].*|\[(?:|[\p{L}_:][\p{L}\p{N}_\-:.]*(?:,.+)?)\])\][ \t]*$/u;

// A bulleted, numbered, lettered or callout item: its text is a block of its own when it opens a block or
// continues a list.
const LIST_MARKER_RE = /^[ \t]*(?:[*-]+|\.+|\d+\.|[A-Za-z]\.|[ivxIVX]+\)|<(?:\d+|\.)>)[ \t]+\S/;

// The separator after a description-list term.
const TERM_SEPARATOR_RE = /[^:\s]:{2,4}(?:[ \t]|$)|[^;\s];;(?:[ \t]|$)/;

/** Whether a line starts a list item of any kind, a description-list entry included. */
export function isListItemLine(line: string): boolean {
  return LIST_MARKER_RE.test(line) || (!line.startsWith('//') && TERM_SEPARATOR_RE.test(line));
}

// A Markdown code fence line: three backticks and an optional language. A bare one closes the block.
export const FENCED_CODE_RE = /^```[^`]*$/;

/** Whether a list item line is a description list's, which a block attribute line right under it ends. */
export function isTermLine(line: string): boolean {
  return !LIST_MARKER_RE.test(line) && TERM_SEPARATOR_RE.test(line);
}
