import type { InputStream, Stack } from '@lezer/lr';

import {
  NEWLINE, SPACE, TAB, EQUALS, DASH, STAR, UNDERSCORE, BACKTICK,
  PLUS, SLASH, COLON, SEMICOLON, PIPE, DOT, LBRACK, RBRACK, COMMA,
  APOSTROPHE, LANGLE, BANG, BACKSLASH, HASH, TILDE, CARET,
  isBreakLine,
  endsLine,
  isBlockAttributeLine,
  isBlockAnchorLine,
  startsListMarker,
  startsDelimitedBlock,
  isLineStart,
  consumeToEOL,
  descTermSeparatorLength,
  bareUrlLength,
  setextTitleLevel,
  indexTermAt,
  inlineMacroAt,
  wordBeforeMacro, wordBeforeSeparator,
  endsTermLineText,
  isUnderTermText,
  passthroughLength,
  startsBlockAttributesAt,
  startsCalloutMarker,
  listMarkerKey,
  isAttributeEntryLine,
  type CellStops,
  type InlineMacroKind,
  isFencedCodeLine,
  isMarkdownBreakLine,
  markdownTitleMarkerLength,
  advanceBy,
  consumeAttributeEntry,
  isAuthorLine,
  isRevisionLine,
  peekString,
  isAlphaNumber,
  isAlphaNumberOrDash,
  scanInlineMark,
  opensCrossReference,
  findDescriptionTerm,
  lettersMarkerLength,
  scanScriptMark,
  SpanScanMemo,
} from './asciidoc-block-token-helpers';
import { dataCellEnd, directiveAt, endsDataAt, isCommentLine, type DataTableFormat } from './asciidoc-data-table';
import { normalizeDiagramNotation, type DiagramNotation } from './diagram-notations';
import {
  HEADER_START, HEADER_AFTER_TITLE, HEADER_AFTER_AUTHOR, openFences, openTable, headerState, parseCellSpec, cellStyle,
  openVerbatimFence, pendingStyle, pendingTableFormat, listState, markerEndsParagraph, markerEndsLiteral, continuesOpenList, standsInList, cellSeparators, outerCellSeparators,
  LIST_NONE, LIST_ATTACHING, LIST_ATTACHING_LED, LIST_AFTER_BLANK, LIST_ATTACHED, LIST_BARE_TERM, LIST_METADATA, LIST_TEXT_METADATA, LIST_WRAPPED,
  openDataTable, dataCellStyle,
  type BlockContext, type DataTableFrame,
} from './asciidoc-block-context-logic';

/**
 * When the cursor sits on the opening `[` of a line, reports the diagram notation it declares — but
 * ONLY when the line is a well-formed block-attribute line whose first attribute is a recognised
 * notation (`[mermaid]`, `[graphviz]`, `[vega]`, `[vegalite]`, `vega-lite` folded) AND the
 * IMMEDIATELY following physical line is a delimited-block delimiter (`----` / `....` / …). This is
 * what distinguishes a diagram-block declaration from a generic `[source,ruby]` listing. Returns
 * `null` when any of those conditions fails, so the line falls through to the generic block-attribute
 * branch unchanged.
 */
function diagramDeclNotation(input: InputStream): DiagramNotation | null {
  if (input.peek(1) === LBRACK) return null; // `[[` block anchor
  let offset = 1;
  let name = '';
  while (offset < 200) {
    const code = input.peek(offset);
    if (code === RBRACK || code === COMMA || code === SPACE || code === TAB) break;
    if (code === NEWLINE || code === -1) return null;
    name += String.fromCodePoint(code);
    offset++;
  }
  const notation = normalizeDiagramNotation(name);
  if (notation === null) return null;
  if (!isBlockAttributeLine(input)) return null;
  // Locate the start of the NEXT physical line (just past this line's newline); a diagram
  // declaration REQUIRES a delimiter line immediately after it.
  let lineEnd = 0;
  for (;;) {
    const code = input.peek(lineEnd);
    if (code === -1) return null;
    if (code === NEWLINE) break;
    lineEnd++;
  }
  return startsDelimitedBlock(input, lineEnd + 1) ? notation : null;
}

/** The characters a cell specifier is written with: digits, `.`, `*`, `+`, alignment marks and a style letter. */
function isCellSpecChar(code: number): boolean {
  return (code >= 48 && code <= 57) || code === DOT || code === STAR || code === PLUS || code === LANGLE ||
    code === 94 /* ^ */ || code === 62 /* > */ || (code >= 97 && code <= 122);
}

/**
 * The length of the cell mark at the cursor: an unescaped separator, or a specifier (at a line start or
 * after whitespace, as Asciidoctor requires) directly followed by one.
 *
 * @param input - The token position.
 * @param separator - The table's cell separator.
 * @returns The mark's length including the separator, or `0` when no cell starts here.
 */
function cellMarkLength(input: InputStream, separator: number): number {
  if (input.next === separator) return input.peek(-1) === BACKSLASH ? 0 : 1;
  const before = input.peek(-1);
  if (!(before === -1 || before === NEWLINE || before === SPACE || before === TAB)) return 0;
  let length = 0;
  while (length < 16 && isCellSpecChar(input.peek(length))) length++;
  if (length === 0 || input.peek(length) !== separator) return 0;
  return parseCellSpec(readText(input, length)) === null ? 0 : length + 1;
}

/**
 * The length of a literal cell's text from the cursor: up to the next cell mark on the line, or the
 * line's end.
 *
 * @param input - The token position, inside a literal cell.
 * @param separators - The open tables' cell separators.
 * @param from - The offset the text starts at.
 * @returns The offset the text ends at.
 */
function literalRunLength(input: InputStream, separators: CellStops, from = 0): number {
  let offset = from;
  for (;;) {
    const code = input.peek(offset);
    if (code === NEWLINE || code === -1) return offset;
    if (separators.includes(code) && input.peek(offset - 1) !== BACKSLASH) {
      let start = offset;
      while (start > from && isCellSpecChar(input.peek(start - 1))) start--;
      const lead = input.peek(start - 1);
      const specStarts = start < offset && (start > from ? lead === SPACE || lead === TAB : lead === NEWLINE) &&
        parseCellSpec(readText(input, offset, start)) !== null;
      return specStarts ? start : offset;
    }
    offset++;
  }
}

/** The text of `length` characters from the cursor (from `from`), for short runs like a cell specifier. */
function readText(input: InputStream, length: number, from = 0): string {
  let text = '';
  for (let offset = from; offset < length; offset++) text += String.fromCodePoint(input.peek(offset));
  return text;
}

/** True when the line at the cursor is a table delimiter: `|===` or `!===` (three or more `=`) alone on the line. */
function isTableFenceLine(input: InputStream): boolean {
  if (input.next !== PIPE && input.next !== BANG) return false;
  let equals = 0;
  while (input.peek(1 + equals) === EQUALS) equals++;
  return equals >= 3 && endsLine(input, 1 + equals);
}

/** How far past an admonition style line its fence is looked for: metadata lines rarely run this long. */
const MAX_ADMONITION_METADATA_LINES = 32;

/**
 * True when an admonition style line at the cursor (`[NOTE]`, `[TIP]`…) styles an example block: past
 * the metadata Asciidoctor collects in between (blank lines, comment lines, attribute lines and a block
 * title), the next line is an example fence (`====` or longer) that opens a block. A fence that repeats
 * a block already open closes that block instead, so the style line styles nothing below it. Over any
 * other line, the style line is an ordinary block attribute line (`[NOTE]` over a paragraph).
 *
 * @param input - The token position, at the start of the style line.
 * @param fences - The fences of the compound blocks open here, outermost first.
 * @returns Whether an opening example fence follows the style line's metadata.
 */
function admonitionFenceFollows(input: InputStream, fences: readonly string[]): boolean {
  let offset = 0;
  for (let lines = 0; lines < MAX_ADMONITION_METADATA_LINES; lines++) {
    while (input.peek(offset) !== NEWLINE) {
      if (input.peek(offset) === -1) return false;
      offset++;
    }
    offset++; // the start of the next line
    const first = input.peek(offset);
    let end = offset;
    while (input.peek(end) !== NEWLINE && input.peek(end) !== -1) end++;
    let last = end - 1;
    while (last >= offset && (input.peek(last) === SPACE || input.peek(last) === TAB)) last--;
    if (last < offset) continue; // blank
    const second = input.peek(offset + 1);
    const isComment = first === SLASH && second === SLASH && !(input.peek(offset + 2) === SLASH && input.peek(offset + 3) === SLASH);
    const isAttributeLine = first === LBRACK && input.peek(last) === RBRACK;
    const isTitle = first === DOT && second !== DOT && second !== SPACE && second !== TAB;
    if (isComment || isAttributeLine || isTitle) continue;
    let equals = 0;
    while (input.peek(offset + equals) === EQUALS) equals++;
    return equals >= 4 && endsLine(input, offset + equals) && !fences.includes('='.repeat(equals));
  }
  return false;
}

/** True when the line after the cursor's line is a passthrough fence: four or more `+` alone on the line. */
function nextLineIsPassthroughFence(input: InputStream): boolean {
  let offset = 0;
  while (input.peek(offset) !== NEWLINE) {
    if (input.peek(offset) === -1) return false;
    offset++;
  }
  let pluses = 0;
  while (input.peek(offset + 1 + pluses) === PLUS) pluses++;
  return pluses >= 4 && endsLine(input, offset + 1 + pluses);
}

/**
 * AsciiDoc block-level external-tokenizer logic — the SINGLE source of truth shared by the
 * production tokenizer (`asciidoc-block-tokens.ts`, which injects the generated term ids) and
 * the grammar test harness (`tests/helpers/asciidoc-test-tokenizer.ts`, which injects the term
 * ids from `buildParser`). It deliberately imports NOTHING from the generated `asciidoc-parser`
 * (which is ESM the jest transform can't load), taking the term-id map `T` as a parameter
 * instead — so the same code runs (and is covered) in both contexts and can never diverge.
 *
 * The reusable char-code constants and stateless scanning predicates live in the sibling
 * `asciidoc-block-token-helpers` module; this file keeps the per-position tokenizer dispatch.
 *
 * `T` is keyed by the external token names declared in `asciidoc.grammar` (`docTitleToken`,
 * `heading1Token`, …). `createBlockTokenLogic` destructures them ONCE (mirroring the original
 * `import { … as … }` aliases) so the hot-path tokenizer body reads free local bindings.
 */

// Conditional preprocessor directives — highlighted distinctly from generic block macros.
const CONDITIONAL_DIRECTIVES = ['ifdef::', 'ifndef::', 'ifeval::', 'endif::'];

/**
 * Whether the line at the current position begins a conditional preprocessor directive
 * (`ifdef::`/`ifndef::`/`ifeval::`/`endif::`).
 *
 * Asciidoctor resolves these line-by-line in the PRE-processor, before any block is parsed, so a
 * directive is always a directive regardless of what surrounds it — in particular a closing
 * `endif::[]` sits directly under the block content it wraps, with no blank line between. Without
 * this, that `endif::[]` line trips the mid-paragraph absorption rule and is swallowed as paragraph
 * text (while the opening `ifdef::`, which usually follows a blank line, highlights) — the exact
 * asymmetry a reader sees as "endif isn't highlighted like ifdef". Treating a directive line like a
 * delimited-block delimiter (it terminates an open paragraph) makes both ends highlight identically.
 */
function startsConditionalDirective(input: InputStream): boolean {
  return CONDITIONAL_DIRECTIVES.some((directive) => peekString(input, directive));
}

/** The first letters of the URL schemes Asciidoctor links bare (`http`, `ftp`, `irc`, `file`). */
const URL_SCHEME_STARTS = new Set([...'hfi'].map((char) => char.codePointAt(0)));

/** A block macro line (`image::a.png[]`, `toc::[]`), which ends a list item's text. */
const BLOCK_MACRO_START_RE = /^[\p{L}\p{N}_-]+::[^\s[]*\[/u;

/**
 * Whether the line at the cursor ends the text of the list item or description above it rather than
 * continuing it: a list marker of any kind, a block attribute line or anchor, a delimiter, a block
 * macro, a `+` alone or a preprocessor directive, as Asciidoctor reads list text. Past the text's first
 * line a block macro is more text.
 *
 * @param input - The token position, at a non-blank line start.
 * @param isWrapped - Whether the text above has already run past its first line.
 * @returns `true` when the line starts something of its own.
 */
function endsItemText(input: InputStream, isWrapped = false): boolean {
  let indent = 0;
  while (input.peek(indent) === SPACE || input.peek(indent) === TAB) indent++;
  if (startsListMarker(input, indent) || startsCalloutMarker(input, 0) || findDescriptionTerm(input) !== null) return true;
  if (startsBlockAttributesAt(input, 0) || startsDelimitedBlock(input) || isPlusLine(input, 0)) return true;
  if (startsConditionalDirective(input) || peekString(input, 'include::')) return true;
  return !isWrapped && isBlockMacroLine(input);
}

/** Whether the line at the cursor is a block macro alone on it. */
function isBlockMacroLine(input: InputStream): boolean {
  let length = 0;
  while (input.peek(length) !== NEWLINE && input.peek(length) !== -1 && length < 2000) length++;
  const line = readText(input, length).trimEnd();
  return BLOCK_MACRO_START_RE.test(line) && line.endsWith(']');
}

/** Whether the line at the cursor goes on with the verse paragraph above it. */
function goesOnWithVerse(input: InputStream, stack: Stack): boolean {
  if (!stack.context.inVerse || isPlusLine(input, 0) || startsConditionalDirective(input) || startsNextItem(input, stack, 0)) return false;
  if (!startsDelimitedBlock(input)) return true;
  const fence = readText(input, nextLineOffset(input, 0)).trimEnd();
  return !standsInList(stack.context) && !openFences(stack.context).includes(fence);
}

/** Whether the line at the cursor is a thematic break (`'''`, `---`, `* * *`) or a page break (`<<<`). */
function isThematicOrPageBreak(input: InputStream): boolean {
  return isMarkdownBreakLine(input) || isBreakLine(input, APOSTROPHE, 3) || isBreakLine(input, LANGLE, 3);
}

/** The styles under which Asciidoctor reads a list's lines as the verbatim text of a paragraph. */
const LIST_VERBATIM_STYLES = new Set(['source', 'listing', 'literal']);

/** The styles that make a title a heading of its own, which may stand inside a block, unlike a section's. */
const DISCRETE_STYLES = new Set(['discrete', 'float']);

/**
 * Whether a title may stand at the stack: outside every delimited block and list item, or anywhere when it
 * is discrete. A list goes on past blank lines, but then only another item's marker does not end it.
 */
function titleMayStand(input: InputStream, stack: Stack): boolean {
  if (DISCRETE_STYLES.has(pendingStyle(stack.context) ?? '')) return true;
  if (openFences(stack.context).length > 0) return false;
  const state = listState(stack.context);
  if (state === LIST_NONE) return true;
  return (state === LIST_AFTER_BLANK || !standsInList(stack.context)) && listMarkerKey(input, 0) === null;
}

/** Whether the cursor is under attribute lines straight below the first line of an item's text, which the line goes on with. */
function isGluedToItem(stack: Stack): boolean {
  return listState(stack.context) === LIST_TEXT_METADATA && standsInList(stack.context);
}

/** The styles that make a paragraph a block of their own, whose text an admonition label or a list marker is part of. */
const PARAGRAPH_STYLES = new Set(['quote', 'verse', 'abstract', 'partintro', 'example', 'sidebar', 'open']);

/** A line an admonition label opens (`NOTE: text`). */
const ADMONITION_LABELS = ['NOTE: ', 'TIP: ', 'WARNING: ', 'IMPORTANT: ', 'CAUTION: '];

/**
 * Accept a BLOCK-START token, but only where the parser is actually positioned to shift it.
 *
 * Every branch below recognises its construct from the LINE ALONE, which is right at a block boundary
 * and wrong inside a delimited block: `----`/`....`/`====` bodies are verbatim, so `:name: v`, `==
 * Heading`, `// note`, `* item`, `ifdef::x[]` and friends are sample TEXT there, not constructs. The
 * grammar says as much — `blockBody { bodyLine* }` admits only `rawBodyLine`/`blankLine` plus the
 * block's own closing delimiter — so emitting a block token inside a body handed the parser a token it
 * could not shift. It error-recovered by ending the block at the fence it had, then reading the
 * CLOSING fence as the opening of a new block that ran to EOF, silently swallowing the rest of the
 * document: everything after such a line stopped being parsed as prose and was never spell/grammar
 * checked (it is body text of a block that never closes).
 *
 * `Stack.canShift` is the same gate `paragraphLineToken`, `continuationLineToken` and `blankLineToken`
 * already use. Declining after `consumeToEOL` has advanced is safe and deliberate: a token is only
 * produced by `acceptToken`, so the parser falls through to the grammar's `rawBodyLine`, which is
 * exactly what a verbatim body line should be. At a real block boundary `canShift` is true and every
 * branch behaves exactly as before.
 *
 * @param input - The token position (already advanced over the construct by the calling branch).
 * @param stack - The parser stack, consulted for whether `token` can be shifted here.
 * @param token - The block-start term id the branch matched.
 * @returns Whether the token was accepted.
 */
function acceptBlockToken(input: InputStream, stack: Stack, token: number): boolean {
  if (!stack.canShift(token)) return false;
  input.acceptToken(token);
  return true;
}

/**
 * Accept the fence line of a compound block (example, sidebar, quote, open) at the cursor.
 *
 * Asciidoctor reads a delimited block's lines up to the first line that repeats its own fence, whatever
 * was opened inside it, so the OUTERMOST open block whose fence the line repeats closes there. When that
 * is the innermost block, the line is its closing fence. When blocks inside it are still open (an
 * unclosed open block, a listing that never closed), each is closed first by a zero-length closing token
 * at the start of the line, one per call, until the matching block is innermost. A line that repeats no
 * open fence opens a new block, which nests: `======` inside a `====` block does not close it.
 *
 * @param input - The token position, at the start of the fence line.
 * @param stack - The parser stack, whose context names the open fences.
 * @param fence - The fence line, without trailing whitespace.
 * @param open - The term id of the opening fence.
 * @param close - The term id of the closing fence.
 * @param closeInnermost - The closing term that ends the innermost construct here, or `null`.
 * @returns Whether a fence token was accepted.
 */
function acceptCompoundFence(
  input: InputStream, stack: Stack, fence: string, open: number, close: number,
  closeInnermost: (stack: Stack) => number | null,
): boolean {
  const fences = openFences(stack.context);
  const depth = fences.indexOf(fence);
  if (depth !== -1) {
    if (depth === fences.length - 1 && stack.canShift(close)) {
      consumeToEOL(input);
      input.acceptToken(close);
      return true;
    }
    const inner = closeInnermost(stack);
    if (inner !== null) {
      input.acceptToken(inner);
      return true;
    }
  }
  consumeToEOL(input);
  return acceptBlockToken(input, stack, open);
}

/**
 * Accept a verbatim block's fence line. Inside an open verbatim block only its own fence line closes
 * it, as in Asciidoctor: a `----` inside a `------` block is a line of the listing.
 *
 * @param input - The token position, at the fence line's start.
 * @param stack - The parser stack the token is gated on.
 * @param token - The fence's token.
 * @returns Whether the fence was accepted.
 */
function acceptVerbatimFence(input: InputStream, stack: Stack, token: number): boolean {
  const open = openVerbatimFence(stack.context);
  let length = 0;
  while (input.peek(length) !== NEWLINE && input.peek(length) !== -1) length++;
  if (open !== null && open !== '' && readText(input, length).trimEnd() !== open) return false;
  consumeToEOL(input);
  return acceptBlockToken(input, stack, token);
}

/** Whether the line at `offset` is blank: nothing but spaces and tabs. */
function isBlankLine(input: InputStream, offset: number): boolean {
  let at = offset;
  while (input.peek(at) === SPACE || input.peek(at) === TAB) at++;
  return input.peek(at) === NEWLINE || input.peek(at) === -1;
}

/** The offset just past the line at `offset`, its newline included. */
function nextLineOffset(input: InputStream, offset: number): number {
  let at = offset;
  while (input.peek(at) !== NEWLINE && input.peek(at) !== -1) at++;
  return input.peek(at) === NEWLINE ? at + 1 : at;
}

/** The fence at the cursor of a table of delimited data: its first char and the `=` after it. */
function readDataFence(input: InputStream): string {
  let length = 1;
  while (input.peek(length) === EQUALS) length++;
  return readText(input, length);
}

/** Whether the line at `offset` is an open block's `--` fence. */
function isOpenFenceLine(input: InputStream, offset: number): boolean {
  return input.peek(offset) === DASH && input.peek(offset + 1) === DASH && endsLine(input, offset + 2);
}

/**
 * The char outside a nested text that a mark at its edge abuts. Asciidoctor reads bold, code and passthroughs before
 * the marks that hold them turn into tags, so the `_` of `_*a*_` stands against the `*`; a highlight, a
 * later one, sees no mark there.
 */
function edgeAt(stack: Stack, mark: number): number {
  const context: BlockContext = stack.context;
  return mark === STAR || mark === BACKTICK || mark === PLUS ? (context.edge ?? -1) : -1;
}

/** Whether the line at `offset` is the next item of a list that is still open. */
function startsOpenListItem(input: InputStream, stack: Stack, offset: number): boolean {
  if (listState(stack.context) === LIST_NONE) return false;
  const marker = listMarkerKey(input, offset);
  return marker !== null && continuesOpenList(stack.context, marker);
}

/** Whether the line at `offset`, in an indented literal paragraph of a list item, starts the next item. */
function endsLiteral(input: InputStream, stack: Stack, offset: number): boolean {
  const marker = listState(stack.context) === LIST_NONE ? null : listMarkerKey(input, offset);
  return marker !== null && markerEndsLiteral(stack.context, marker);
}

/** Whether the line at `offset`, in a paragraph of a list item, starts the next item instead of running on. */
function startsNextItem(input: InputStream, stack: Stack, offset: number): boolean {
  if (listState(stack.context) === LIST_NONE) return false;
  const marker = listMarkerKey(input, offset);
  return marker !== null && markerEndsParagraph(stack.context, marker);
}

/**
 * The length of the paragraph starting at `offset`: its lines up to a blank line, a delimiter line, a
 * block attribute line or the end, as Asciidoctor reads a paragraph.
 *
 * @param input - The token position.
 * @param offset - The first char of the paragraph's first line.
 * @param stops - The open tables' cell separators, in a table cell.
 * @param endsAt - Whether a line further down ends the paragraph for a reason of the caller's.
 * @returns The paragraph's length, its last newline included.
 */
function paragraphLength(input: InputStream, offset: number, stops?: CellStops, endsAt?: (line: number) => boolean): number {
  if (stops !== undefined) {
    // In a table cell the text ends with the cell, wherever on its line the next one starts.
    const whole = paragraphLength(input, offset, undefined, endsAt);
    for (let line = offset; line < offset + whole; line = nextLineOffset(input, line)) {
      const end = literalRunLength(input, stops, line);
      if (input.peek(end) !== NEWLINE && input.peek(end) !== -1) return end - offset;
    }
    return whole;
  }
  let at = nextLineOffset(input, offset);
  while (input.peek(at) !== -1 && !isBlankLine(input, at) && !startsDelimitedBlock(input, at) &&
      !startsBlockAttributesAt(input, at) && !isPlusLine(input, at) && endsAt?.(at) !== true) at = nextLineOffset(input, at);
  return at - offset;
}

/**
 * The length of the paragraph at the cursor under a verbatim style (`[source]`, `[literal]`), which
 * Asciidoctor reads to a blank line or a lone `+`, over any fence or attribute line but the closing
 * line of a block around it.
 *
 * @param input - The token position.
 * @param fences - The fence lines of the open blocks.
 * @param stops - The open tables' cell separators, in a table cell.
 * @param endsItem - Whether a line ends the list item the paragraph is in.
 * @returns The paragraph's length, its last newline included.
 */
function verbatimBodyLength(input: InputStream, fences: readonly string[], stops: CellStops | undefined,
  endsItem: (line: number) => boolean): number {
  const closesBlock = (line: number): boolean => fences.some((fence) =>
    [...fence].every((char, index) => input.peek(line + index) === char.codePointAt(0)) && endsLine(input, line + fence.length));
  let at = 0;
  do {
    if (stops !== undefined) {
      const end = literalRunLength(input, stops, at);
      if (input.peek(end) !== NEWLINE && input.peek(end) !== -1) return end;
    }
    at = nextLineOffset(input, at);
  } while (input.peek(at) !== -1 && !isBlankLine(input, at) && !isPlusLine(input, at) && !closesBlock(at) && !endsItem(at));
  return at;
}

/**
 * The length of the `--` open block starting at `offset`, through its closing `--` (or to the end).
 *
 * @param input - The token position.
 * @param offset - The first char of the opening fence.
 * @returns The block's length, its closing fence's newline included.
 */
function openBlockLength(input: InputStream, offset: number): number {
  let at = nextLineOffset(input, offset);
  while (input.peek(at) !== -1 && !isOpenFenceLine(input, at)) at = nextLineOffset(input, at);
  return (input.peek(at) === -1 ? at : nextLineOffset(input, at)) - offset;
}

/** Whether the line at the cursor is a section title: one to six `=`, a space or tab, then text. */
function startsSectionTitle(input: InputStream): boolean {
  let count = 0;
  while (input.peek(count) === EQUALS) count++;
  if (count === 0 || count > 6 || (input.peek(count) !== SPACE && input.peek(count) !== TAB)) return false;
  return !endsLine(input, count);
}

/**
 * Whether the line at the cursor starts a list of any kind (bulleted, numbered, lettered, a description
 * list or callouts), its marker maybe indented.
 *
 * @param input - The token position, at a line start.
 * @returns `true` when a list starts here.
 */
function startsList(input: InputStream): boolean {
  let indent = 0;
  while (input.peek(indent) === SPACE || input.peek(indent) === TAB) indent++;
  return startsListMarker(input, indent) || startsCalloutMarker(input, 0) || findDescriptionTerm(input) !== null;
}

/**
 * Whether the line at the cursor is the body a pending style applies to: a paragraph line or an open
 * block's fence, not more metadata (an attribute line, an anchor, a title, a comment, a directive), another delimited
 * block, which takes the style its own way, or a section title. As in Asciidoctor, only a verbatim style
 * (`source`, `listing`, `literal`, `verse`) turns a list, a break or a block macro into its text; under
 * any other each stays what it is.
 *
 * @param input - The token position, at a line start.
 * @param verbatim - Whether the pending style is one that reads any of those as its text.
 * @param sectionsAllowed - Whether a section title may stand here (outside every delimited block).
 * @returns `true` when the style turns this line's block verbatim.
 */
function startsStyledBody(input: InputStream, verbatim: boolean, sectionsAllowed: boolean): boolean {
  const first = input.peek(0);
  if (first === NEWLINE || first === -1 || first === LBRACK) return false;
  if (first === SLASH && input.peek(1) === SLASH) return false;
  if (first === DOT && input.peek(1) !== SPACE && input.peek(1) !== DOT && input.peek(1) !== NEWLINE) return false;
  if (first === COLON || startsConditionalDirective(input)) return false;
  if (sectionsAllowed && (startsSectionTitle(input) || markdownTitleMarkerLength(input) > 0 || setextTitleLevel(input) !== null)) return false;
  if (!verbatim && (startsList(input) || isThematicOrPageBreak(input) || isBlockMacroLine(input))) return false;
  return isOpenFenceLine(input, 0) || !startsDelimitedBlock(input);
}

/** Whether the line at `offset` is a `+` alone (trailing spaces aside). */
function isPlusLine(input: InputStream, offset: number): boolean {
  return input.peek(offset) === PLUS && isBlankLine(input, offset + 1);
}

/** The length of an attribute list `[…]` at the cursor (no newline or nested bracket inside), or `0`. */
function roleAttributeLength(input: InputStream): number {
  for (let offset = 1; offset < 120; offset++) {
    const code = input.peek(offset);
    if (code === RBRACK) return offset > 1 ? offset + 1 : 0;
    if (code === NEWLINE || code === -1 || code === LBRACK) return 0;
  }
  return 0;
}

/**
 * The separators that end the table cell the stack stands in, so no span runs past it. Asciidoctor
 * splits a table's text into cells before it reads any of them, so it ends a cell even where a block
 * inside the cell is open.
 *
 * @param stack - The parse stack, whose context knows the open table.
 * @returns The char codes of every open table's separator, or `undefined` outside a table.
 */
function cellStopsAt(stack: Stack): CellStops | undefined {
  const separators = cellSeparators(stack.context);
  return separators.length === 0 ? undefined : separators.map((separator) => separator.codePointAt(0) ?? PIPE);
}

/** One scan memo per parse: each parse reads its own input, so positions never mean other text. */
const scanMemos = new WeakMap<InputStream, SpanScanMemo>();

/**
 * The scan memo of the parse reading `input`, and the cursor's absolute position in it.
 *
 * @param input - The parse's input stream.
 * @returns The memo and the position {@link scanInlineMark} keys it by.
 */
function scanMemo(input: InputStream): { memo: SpanScanMemo; position: number } {
  let memo = scanMemos.get(input);
  if (memo === undefined) {
    memo = new SpanScanMemo();
    scanMemos.set(input, memo);
  }
  return { memo, position: input.pos };
}

/**
 * Build the block-tokenizer read function bound to a term-id map. Term ids are destructured
 * once here; the returned closure (called per token position) reads only free locals.
 */
export function createBlockTokenLogic(T: Record<string, number>): (input: InputStream, stack: Stack) => void {
  const {
    docTitleToken: documentTitleToken,
    heading1Token, heading2Token, heading3Token, heading4Token, heading5Token,
    setextDocTitleToken, setextHeading1Token, setextHeading2Token, setextHeading3Token, setextHeading4Token,
    setextUnderlineToken, quoteMarkToken, itemCommentToken, itemAttributeToken, roleSpanToken,
    indexTermToken, concealedIndexTermToken,
    attrEntryToken: attributeEntryToken,
    commentBlockDelim, commentLineToken, blockMacroToken, descListToken, descTermSeparator, bareUrlToken,
    listingDelim, literalDelim, exampleDelim, sidebarDelim, quoteDelim, passthroughDelim,
    openDelim, tableDelim, csvTableDelim, dsvTableDelim, tableEndDelim,
    cellMark, literalCellMark, monoCellMark, strongCellMark, emphasisCellMark, headerCellMark, headerStyleCellMark,
    asciidocCellMark,
    literalCellText,
    dataCell, literalDataCell, monoDataCell, strongDataCell, emphasisDataCell, headerDataCell, headerStyleDataCell,
    asciidocDataCell, dataCellMark, dataRowEndToken, verbatimTextToken,
    exampleEndDelim, sidebarEndDelim, quoteEndDelim, openEndDelim,
    stemAttrToken: stemAttributeToken,
    diagramDeclToken,
    admonNoteAttrToken, admonTipAttrToken, admonWarningAttrToken, admonImportantAttrToken, admonCautionAttrToken,
    admonNoteLineToken, admonTipLineToken, admonWarningLineToken, admonImportantLineToken, admonCautionLineToken,
    conditionalToken,
    blockAttrToken: blockAttributeToken, blockAnchorToken,
    checkDoneMarker, checkTodoMarker, unorderedMarker, orderedMarker, calloutListMarker,
    inlineMacroToken, footnoteToken, inlineStemToken, wordBeforeMacroToken,
    blockTitleToken,
    thematicBreakToken, pageBreakToken, hardBreakToken,
    continuationLineToken, paragraphLineToken, verbatimParagraphToken, commentParagraphToken,
    authorLineToken, revisionLineToken,
    boldMarkToken, italicMarkToken, monoMarkToken, highlightMarkToken, subscriptMarkToken, superscriptMarkToken, xrefOpen,
    passthroughMarkToken, listContinuationToken, attachedContinuationToken,
    blockColsToken,
    blankLineToken, endOfInputToken,
  } = T;

  const admonitionStyles: [string, number][] = [
    ['[NOTE]', admonNoteAttrToken], ['[TIP]', admonTipAttrToken], ['[WARNING]', admonWarningAttrToken],
    ['[IMPORTANT]', admonImportantAttrToken], ['[CAUTION]', admonCautionAttrToken],
  ];
  const compoundCloser = new Map<string, number>([
    ['=', exampleEndDelim], ['*', sidebarEndDelim], ['_', quoteEndDelim], ['-', openEndDelim], ['|', tableEndDelim], ['!', tableEndDelim],
  ]);
  // By the count of `=`: one is the document title, six the deepest section; seven or more is text.
  const titleTokens = [documentTitleToken, heading1Token, heading2Token, heading3Token, heading4Token, heading5Token];
  const setextTitleTokens = [setextDocTitleToken, setextHeading1Token, setextHeading2Token, setextHeading3Token, setextHeading4Token];
  /**
   * Open a description-list entry when the line at the cursor holds a term: the token is the term's
   * indent, so the term itself is read as inline text up to its separator.
   *
   * @param input - The token position, at a line start.
   * @param stack - The parser stack the token is gated on.
   * @returns Whether the entry was opened.
   */
  function acceptDescTerm(input: InputStream, stack: Stack): boolean {
    if (!stack.canShift(descListToken) || findDescriptionTerm(input) === null) return false;
    let indent = 0;
    while (input.peek(indent) === SPACE || input.peek(indent) === TAB) indent++;
    input.advance(indent);
    input.acceptToken(descListToken);
    return true;
  }

  /**
   * Whether the line at the cursor is read by the line-start branches before any inline token: it
   * belongs to the open block, starts a description-list term (`` `code`:: ``), or is the author line.
   */
  function startsOwnLineAt(input: InputStream, stack: Stack): boolean {
    return isLineStart(input) && (stack.canShift(paragraphLineToken) || stack.canShift(continuationLineToken) ||
      (stack.canShift(descListToken) && findDescriptionTerm(input) !== null) ||
      (headerState(stack.context) === HEADER_AFTER_TITLE && stack.canShift(authorLineToken)));
  }

  // The styles that make a paragraph or an open block verbatim, and the one that makes it a comment.
  const styledBodyTokens = new Map([
    ...['source', 'listing', 'literal', 'pass'].map((style): [string, number] => [style, verbatimParagraphToken]),
    ['comment', commentParagraphToken],
  ]);
  const macroTokens: Record<InlineMacroKind, number> = { footnote: footnoteToken, stem: inlineStemToken, macro: inlineMacroToken };
  const emphasisTokens = new Map([[STAR, boldMarkToken], [UNDERSCORE, italicMarkToken], [BACKTICK, monoMarkToken], [HASH, highlightMarkToken]]);
  const dataTableDelims = new Map([['csv', csvTableDelim], ['tsv', csvTableDelim], ['dsv', dsvTableDelim]]);
  const verbatimClosers = [listingDelim, literalDelim, passthroughDelim, commentBlockDelim, csvTableDelim, dsvTableDelim];
  const cellMarks = new Map<string, number>([
    ['l', literalCellMark], ['m', monoCellMark], ['s', strongCellMark], ['e', emphasisCellMark],
    ['H', headerCellMark], ['h', headerStyleCellMark], ['a', asciidocCellMark],
  ]);
  const dataCells = new Map<string, number>([
    ['l', literalDataCell], ['m', monoDataCell], ['s', strongDataCell], ['e', emphasisDataCell],
    ['H', headerDataCell], ['h', headerStyleDataCell], ['a', asciidocDataCell],
  ]);

  /** The fence token of a table of delimited data: the one that closes the open table, else the pending format's. */
  function dataFence(stack: Stack, fence: string): number | undefined {
    return openVerbatimFence(stack.context) === fence
      ? [csvTableDelim, dsvTableDelim].find((term) => stack.canShift(term))
      : dataTableDelims.get(pendingTableFormat(stack.context) ?? '');
  }

  /**
   * Read a verbatim block standing in a table cell up to the separator that ends the cell. Asciidoctor
   * splits the table first, so the separator ends the block too, wherever in it the separator stands.
   */
  function acceptCellEndInBlock(input: InputStream, stack: Stack, stops: CellStops): boolean {
    // A comment line is dropped before the table is split, so nothing in it ends the cell.
    if (isLineStart(input) && isCommentLine(input, 0)) return false;
    if (stops.some((separator) => cellMarkLength(input, separator) > 0)) {
      const closer = closeInnermost(stack);
      if (closer === null) return false;
      input.acceptToken(closer);
      return true;
    }
    if (!stack.canShift(verbatimTextToken)) return false;
    const length = literalRunLength(input, stops);
    if (length === 0 || input.peek(length) === NEWLINE || input.peek(length) === -1) return false;
    input.acceptToken(verbatimTextToken, length);
    return true;
  }

  /** The token of a line that is gone before Asciidoctor splits a table into cells: a comment or a preprocessor directive. */
  function droppedLineToken(input: InputStream): number | null {
    if (isCommentLine(input, 0)) return commentLineToken;
    const directive = directiveAt(input, 0);
    if (directive === null) return null;
    return directive === 'include' ? blockMacroToken : conditionalToken;
  }

  /** Read the next cell, separator or line end of a table of delimited data; not its fence or a blank line. */
  function acceptDataTableToken(input: InputStream, stack: Stack, table: DataTableFrame & DataTableFormat, stops: CellStops | undefined): boolean {
    const accept = (token: number, length: number): boolean => {
      if (length === 0 || !stack.canShift(token)) return false;
      input.acceptToken(token, length);
      return true;
    };
    if (isLineStart(input)) {
      if (isBlankLine(input, 0) || endsDataAt(input, 0, table)) return false;
      const dropped = droppedLineToken(input);
      if (dropped !== null) return accept(dropped, nextLineOffset(input, 0));
    }
    if (input.next === NEWLINE) return accept(dataRowEndToken, 1);
    if (input.next === table.separator.codePointAt(0)) return accept(dataCellMark, 1);
    const cutAt = (line: number): number => {
      const end = literalRunLength(input, stops ?? [], line);
      return input.peek(end) === NEWLINE || input.peek(end) === -1 ? Number.POSITIVE_INFINITY : end;
    };
    return accept(dataCells.get(dataCellStyle(table)) ?? dataCell, dataCellEnd(input, table, stops === undefined ? undefined : cutAt));
  }

  /**
   * The closing term that ends the innermost construct at the stack: the innermost compound block's
   * closing fence when the parser can take it, else the fence of the verbatim block (listing, table…)
   * the position sits in. Only consulted at a line that repeats an outer block's fence, to close what
   * is still open inside that block.
   */
  function closeInnermost(stack: Stack): number | null {
    const innermost = openFences(stack.context).at(-1);
    const closer = innermost === undefined ? undefined : compoundCloser.get(innermost[0]);
    if (closer !== undefined && stack.canShift(closer)) return closer;
    // A verbatim fence closes only from inside its body, where no block can open; anywhere else the
    // same token would OPEN a block, and a zero-length opening fence repeats without end.
    if (stack.canShift(exampleDelim)) return null;
    return verbatimClosers.find((term) => stack.canShift(term)) ?? null;
  }

  /**
   * Read a line that the block above or the line below decides, whatever inline markup opens it: a
   * paragraph a verbatim or comment style makes raw, or a two-line section title. Asciidoctor settles
   * both before it reads any inline markup, so this runs before the inline branches too.
   */
  function acceptStyledBodyOrTitle(input: InputStream, stack: Stack): boolean {
    if (isBlankLine(input, 0)) return false; // a line of spaces under a style is no body yet
    const style = pendingStyle(stack.context) ?? '';
    const sectionsAllowed = titleMayStand(input, stack);
    // A verbatim style above (`[source,bash]`, `[literal]`, `[comment]`) makes the paragraph or the
    // `--` open block below verbatim. Checked before any marker, which such a body does not have.
    const styled = styledBodyTokens.get(style);
    // An item ends at a fence no `+` joins to it, and leaves the style above the fence behind.
    const isStyleLost = isOpenFenceLine(input, 0) && standsInList(stack.context) &&
      (listState(stack.context) === LIST_METADATA || isGluedToItem(stack));
    if (styled !== undefined && stack.canShift(styled) && !startsOpenListItem(input, stack, 0) && !isStyleLost &&
        startsStyledBody(input, LIST_VERBATIM_STYLES.has(style), sectionsAllowed)) {
      // An item's lines end at a fence no `+` joins to it.
      const inList = standsInList(stack.context);
      const endsItem = (line: number): boolean => startsOpenListItem(input, stack, line) || (inList && startsDelimitedBlock(input, line));
      const length = LIST_VERBATIM_STYLES.has(style)
        ? verbatimBodyLength(input, openFences(stack.context), cellStopsAt(stack), endsItem)
        : paragraphLength(input, 0, cellStopsAt(stack), endsItem);
      input.advance(isOpenFenceLine(input, 0) ? openBlockLength(input, 0) : length);
      input.acceptToken(styled);
      return true;
    }

    // A two-line section title, which Asciidoctor looks for before any block: its underline is never a
    // fence. A title with its own marker comes first (`== Hi` over `----`).
    if (sectionsAllowed && !startsSectionTitle(input) && markdownTitleMarkerLength(input) === 0 &&
        !stack.canShift(continuationLineToken)) {
      const level = setextTitleLevel(input);
      if (level !== null && acceptBlockToken(input, stack, setextTitleTokens[level])) return true;
    }
    return false;
  }

  /**
   * Whether the line at the cursor is a paragraph's text whatever construct it looks like: the
   * definition of a term with no text on its own line, or the body a style above makes a paragraph.
   */
  function readsAsParagraph(input: InputStream, stack: Stack): boolean {
    if (listState(stack.context) === LIST_BARE_TERM && !stack.canShift(continuationLineToken)) {
      return !endsItemText(input) && !(input.peek(0) === SLASH && input.peek(1) === SLASH);
    }
    const style = pendingStyle(stack.context) ?? '';
    // Such a line is no break, section title or admonition, but a macro, another item or a fence is one.
    if (isGluedToItem(stack) && !endsItemText(input) && !(input.peek(0) === SLASH && input.peek(1) === SLASH)) {
      return !DISCRETE_STYLES.has(style) || !(startsSectionTitle(input) || markdownTitleMarkerLength(input) > 0);
    }
    if (!PARAGRAPH_STYLES.has(style) || startsOpenListItem(input, stack, 0)) return false;
    if (style === 'verse') return startsStyledBody(input, true, titleMayStand(input, stack)) && !isOpenFenceLine(input, 0);
    return ADMONITION_LABELS.some((label) => peekString(input, label));
  }

  /**
   * Recognise a block construct that starts the line at the cursor (a heading, a delimiter, a list
   * marker, an attribute entry…) and accept its token.
   *
   * Separate from the main read so the caller learns whether ANY construct was taken: a line that
   * starts none is, inside a list item or description entry, that block's continuation. Several
   * branches bail out on a near-miss (`_word_` is not a `____` fence, `.5 s` is not a title), and
   * when they simply returned, the continuation check below them never ran, so the parser closed the
   * list item and opened a paragraph that swallowed the rest of the list.
   *
   * @param input - The token position, at the start of a line.
   * @param stack - The parser stack every accepted token is gated on.
   * @returns Whether a block token was accepted.
   */
  function readBlockStart(input: InputStream, stack: Stack): boolean {
    if (acceptStyledBodyOrTitle(input, stack)) return true;

    // A Markdown thematic break (`---`, `* * *`), before the list marker it resembles.
    if (isMarkdownBreakLine(input) && stack.canShift(thematicBreakToken)) {
      consumeToEOL(input);
      input.acceptToken(thematicBreakToken);
      return true;
    }
    // Markdown fenced code, a listing.
    if (isFencedCodeLine(input) && stack.canShift(listingDelim)) {
      return acceptVerbatimFence(input, stack, listingDelim);
    }
    // A Markdown `#` title, which Asciidoctor reads as the `=` title of the same level.
    const hashes = markdownTitleMarkerLength(input);
    if (hashes > 0 && titleMayStand(input, stack)) {
      let count = 0;
      while (input.peek(count) === HASH) count++;
      if (stack.canShift(titleTokens[count - 1])) {
        input.advance(hashes);
        input.acceptToken(titleTokens[count - 1]);
        return true;
      }
    }
    // A Markdown quote line `> `.
    if (input.peek(0) === 62 && input.peek(1) === SPACE && stack.canShift(quoteMarkToken)) {
      input.advance(2);
      input.acceptToken(quoteMarkToken);
      return true;
    }

    // Asciidoctor allows list markers to be indented. Skip leading whitespace only when a real
    // list marker follows, so the accepted marker token still spans from the line start.
    let leadingWs = 0;
    while (input.peek(leadingWs) === SPACE || input.peek(leadingWs) === TAB) leadingWs++;
    if (leadingWs > 0 && startsListMarker(input, leadingWs)) {
      for (let index = 0; index < leadingWs; index++) input.advance();
    }

    const ch = input.next;
    if (ch === -1) return false;

    // ── '=' : docTitle, headings, exampleDelim ────────────────────────────────
    if (ch === EQUALS) {
      let count = 0;
      while (input.peek(count) === EQUALS) count++;
      const afterEquals = input.peek(count);

      // Asciidoctor allows no section inside a delimited block: `== Inside` there is a paragraph.
      if ((afterEquals === SPACE || afterEquals === TAB) && titleMayStand(input, stack)) {
        const afterSpace = input.peek(count + 1);
        // The marker is separated from the title by a space OR a tab (Asciidoctor `[ \t]+`). A section
        // title must have actual title text: skip the run of spaces/tabs after the marker and require a
        // non-whitespace char before the line ends. `== ` (empty) / `==   ` (whitespace only) is a
        // paragraph, matching Asciidoctor and the outline's `HEADING_RE` (`^(={1,6})\s+\S`), so the
        // editor highlight and the Outline panel can never disagree on what is a heading.
        let titlePos = count + 1;
        while (input.peek(titlePos) === SPACE || input.peek(titlePos) === TAB) titlePos++;
        const titleChar = input.peek(titlePos);
        const hasTitle = titleChar !== NEWLINE && titleChar !== -1;
        // The token is the marker and the whitespace after it; the title is read as inline text.
        const titleToken = hasTitle && (count === 6 || afterSpace !== EQUALS) ? titleTokens[count - 1] : undefined;
        if (titleToken !== undefined) {
          input.advance(titlePos);
          return acceptBlockToken(input, stack, titleToken);
        }
      }
      if (count >= 4 && endsLine(input, count)) return acceptCompoundFence(input, stack, String.fromCodePoint(ch).repeat(count), exampleDelim, exampleEndDelim, closeInnermost);
      return acceptDescTerm(input, stack);
    }

    // ── '-' : listingDelim, openDelim, unorderedMarker "- " ───────────────────
    if (ch === DASH) {
      let count = 0;
      while (input.peek(count) === DASH) count++;
      const afterDash = input.peek(count);
      if (count >= 4 && endsLine(input, count)) { return acceptVerbatimFence(input, stack, listingDelim); }
      if (count === 2 && endsLine(input, count)) return acceptCompoundFence(input, stack, String.fromCodePoint(ch).repeat(count), openDelim, openEndDelim, closeInnermost);
      if (count === 1 && afterDash === SPACE) {
        // Dash checklist `- [ ] ` — checked before the plain dash bullet (Asciidoctor allows
        // checkboxes on `-` as well as `*`); produces the existing ChecklistItem node.
        if (input.peek(count + 1) === LBRACK) {
          const boxChar = input.peek(count + 2);
          // Checked box: `x`, `X`, or `*`; unchecked: a space. (Asciidoctor accepts all three.)
          if ((boxChar === SPACE || boxChar === 120 || boxChar === 88 || boxChar === STAR) &&
              input.peek(count + 3) === 93 && input.peek(count + 4) === SPACE) {
            for (let index = 0; index < count + 5; index++) input.advance();
            const isDone = boxChar === 120 || boxChar === 88 || boxChar === STAR;
            return acceptBlockToken(input, stack, isDone ? checkDoneMarker : checkTodoMarker);
          }
        }
        input.advance(); input.advance(); return acceptBlockToken(input, stack, unorderedMarker);
      }
      return acceptDescTerm(input, stack);
    }

    // ── '*' : sidebarDelim, checkDoneMarker/checkTodoMarker, unorderedMarker ──
    if (ch === STAR) {
      let count = 0;
      while (input.peek(count) === STAR) count++;
      const afterStar = input.peek(count);
      if (count >= 4 && endsLine(input, count)) return acceptCompoundFence(input, stack, String.fromCodePoint(ch).repeat(count), sidebarDelim, sidebarEndDelim, closeInnermost);
      if (afterStar === SPACE && input.peek(count + 1) === LBRACK) {
        const boxChar = input.peek(count + 2);
        if ((boxChar === SPACE || boxChar === 120 || boxChar === 88 || boxChar === STAR) &&
            input.peek(count + 3) === 93 && input.peek(count + 4) === SPACE) {
          for (let index = 0; index < count + 5; index++) input.advance();
          const isDone = boxChar === 120 || boxChar === 88 || boxChar === STAR;
          return acceptBlockToken(input, stack, isDone ? checkDoneMarker : checkTodoMarker);
        }
      }
      if (afterStar === SPACE) {
        for (let index = 0; index <= count; index++) input.advance();
        return acceptBlockToken(input, stack, unorderedMarker);
      }
      return acceptDescTerm(input, stack);
    }

    // ── '_' : quoteDelim ───────────────────────────────────────────────────────
    if (ch === UNDERSCORE) {
      let count = 0;
      while (input.peek(count) === UNDERSCORE) count++;
      if (count >= 4 && endsLine(input, count)) return acceptCompoundFence(input, stack, String.fromCodePoint(ch).repeat(count), quoteDelim, quoteEndDelim, closeInnermost);
      return acceptDescTerm(input, stack);
    }

    // ── '+' : passthroughDelim ────────────────────────────────────────────────
    if (ch === PLUS) {
      let count = 0;
      while (input.peek(count) === PLUS) count++;
      if (count >= 4 && endsLine(input, count)) { return acceptVerbatimFence(input, stack, passthroughDelim); }
      return acceptDescTerm(input, stack);
    }

    // ── "'" : thematicBreak (`'''`) ───────────────────────────────────────────
    if (ch === APOSTROPHE) {
      if (isBreakLine(input, APOSTROPHE, 3)) { consumeToEOL(input); return acceptBlockToken(input, stack, thematicBreakToken); }
      return acceptDescTerm(input, stack);
    }

    // ── '<' : pageBreak (`<<<`) ────────────────────────────────────────────────
    if (ch === LANGLE) {
      if (isBreakLine(input, LANGLE, 3)) { consumeToEOL(input); return acceptBlockToken(input, stack, pageBreakToken); }
      // A callout list item `<1> ` / `<.> `.
      let close = 1;
      while (input.peek(close) >= 48 && input.peek(close) <= 57) close++;
      if (close === 1 && input.peek(1) === DOT) close = 2;
      if (close > 1 && input.peek(close) === 62 && (input.peek(close + 1) === SPACE || input.peek(close + 1) === TAB)) {
        input.advance(close + 2);
        return acceptBlockToken(input, stack, calloutListMarker);
      }
      return acceptDescTerm(input, stack);
    }

    // ── '/' : commentBlockDelim, commentLineToken ─────────────────────────────
    if (ch === SLASH) {
      if (input.peek(1) !== SLASH) return acceptDescTerm(input, stack);
      let count = 0;
      while (input.peek(count) === SLASH) count++;
      if (count >= 4 && endsLine(input, count)) { return acceptVerbatimFence(input, stack, commentBlockDelim); }
      consumeToEOL(input); return acceptBlockToken(input, stack, commentLineToken);
    }

    // ── ',' : csvTableDelim (`,===`) ──────────────────────────────────────────
    if (ch === COMMA) {
      if (startsDelimitedBlock(input)) {
        return acceptVerbatimFence(input, stack, dataFence(stack, readDataFence(input)) ?? csvTableDelim);
      }
      return acceptDescTerm(input, stack);
    }

    // ── ':' : dsvTableDelim (`:===`), attrEntryToken ──────────────────────────
    if (ch === COLON) {
      if (startsDelimitedBlock(input)) {
        return acceptVerbatimFence(input, stack, dataFence(stack, readDataFence(input)) ?? dsvTableDelim);
      }
      let offset = 1;
      // UNSET entries count too, in both of Asciidoctor's spellings — `:!name:` (bang before the name)
      // and `:name!:` (bang after). Only the set form was recognised, so an unset entry emitted no
      // token, fell through to paragraph text, and reached the spell checker as prose; the shared
      // `ATTR_ENTRY_LINE_RE` has always accepted all three, so this closes a drift between the
      // tokenizer and the engine every other layer resolves attributes with.
      if (input.peek(offset) === BANG) offset++;
      const firstChar = input.peek(offset);
      if (!isAlphaNumber(firstChar)) return acceptDescTerm(input, stack);
      offset++;
      while (offset < 200 && isAlphaNumberOrDash(input.peek(offset))) offset++;
      if (input.peek(offset) === BANG) offset++;
      if (input.peek(offset) === COLON) { consumeAttributeEntry(input); return acceptBlockToken(input, stack, attributeEntryToken); }
      return acceptDescTerm(input, stack);
    }

    // ── '|', '!' : tableDelim (`!===` nests a table in a cell) ──────────────────
    if (ch === PIPE || ch === BANG) {
      let equals = 0;
      while (input.peek(1 + equals) === EQUALS) equals++;
      if (equals >= 3 && endsLine(input, 1 + equals)) {
        // A table whose format is comma-, tab- or delimiter-separated holds data rows, as `,===` does:
        // the same fence closes it from inside its body.
        const fence = `${String.fromCodePoint(ch)}${'='.repeat(equals)}`;
        const data = dataFence(stack, fence);
        if (data !== undefined) return acceptVerbatimFence(input, stack, data);
        return acceptCompoundFence(input, stack, fence, tableDelim, tableEndDelim, closeInnermost);
      }
      return acceptDescTerm(input, stack);
    }

    // ── '.' : blockTitleToken, orderedMarker ─────────────────────────────────
    if (ch === DOT) {
      let count = 0;
      while (input.peek(count) === DOT) count++;
      const afterDots = input.peek(count);
      // Literal block delimiter: 4+ dots alone on a line (`....`). Checked before the ordered
      // marker so `.... ` (4 dots + space) still tokenizes as an ordered depth-4 item.
      if (count >= 4 && endsLine(input, count)) {
        return acceptVerbatimFence(input, stack, literalDelim);
      }
      if (afterDots === SPACE) {
        for (let index = 0; index <= count; index++) input.advance();
        return acceptBlockToken(input, stack, orderedMarker);
      }
      // Block title: single '.' followed by non-whitespace, non-'.', non-'['
      if (count === 1) {
        const afterDot = input.peek(1);
        if (afterDot !== SPACE && afterDot !== 9 /* TAB */ && afterDot !== DOT &&
            afterDot !== LBRACK && afterDot !== NEWLINE && afterDot !== -1) {
          // Only the `.`: Asciidoctor substitutes a title's inline markup, so the grammar parses the rest.
          input.advance(); return acceptBlockToken(input, stack, blockTitleToken);
        }
      }
      return acceptDescTerm(input, stack);
    }

    // ── '[' : stemAttributeToken, admonitionAttributeToken, generic block-attr ─
    if (ch === LBRACK) {
      // A display formula: `[stem]`, or a notation named outright (`[latexmath]`, `[asciimath]`), over a
      // `++++` fence. Over anything else the line is an ordinary block attribute line.
      if ((peekString(input, '[stem]') || peekString(input, '[latexmath]') || peekString(input, '[asciimath]')) &&
          nextLineIsPassthroughFence(input)) {
        consumeToEOL(input); return acceptBlockToken(input, stack, stemAttributeToken);
      }
      const style = admonitionStyles.find(([label]) => peekString(input, label))?.[1];
      if (style !== undefined) {
        const styled = admonitionFenceFollows(input, openFences(stack.context));
        consumeToEOL(input);
        return acceptBlockToken(input, stack, styled ? style : blockAttributeToken);
      }
      // Table column-format specifier line `[cols="1,>2"]` / `[cols=2*]` — emitted as a
      // distinct token (before the generic block-attribute branch) so the cols spec highlights
      // distinctly. Matched only when it is a well-formed block-attribute line beginning `[cols`.
      if ((peekString(input, '[cols=') || peekString(input, '[cols ')) && isBlockAttributeLine(input)) {
        consumeToEOL(input); return acceptBlockToken(input, stack, blockColsToken);
      }
      // Diagram block declaration `[mermaid]` / `[graphviz]` / `[vega]` / `[vegalite]` sitting
      // immediately above a delimited-block delimiter — emitted as its own token (before the generic
      // block-attribute branch) so a diagram declaration highlights distinctly from `[source,ruby]`.
      if (diagramDeclNotation(input) !== null) { consumeToEOL(input); return acceptBlockToken(input, stack, diagramDeclToken); }
      // Block anchor `[[id]]` alone on its line — metadata for the block below, like `[#id]`.
      if (isBlockAnchorLine(input)) { consumeToEOL(input); return acceptBlockToken(input, stack, blockAnchorToken); }
      // Generic block-attribute line `[source,ruby]`, `[.lead]`, and similar.
      if (isBlockAttributeLine(input)) { consumeToEOL(input); return acceptBlockToken(input, stack, blockAttributeToken); }
      return acceptDescTerm(input, stack);
    }

    // ── Letters ───────────────────────────────────────────────────────────────
    if ((ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122)) {
      // A letter or roman-numeral list marker (`a. `, `B. `, `iv) `).
      const marker = lettersMarkerLength(input, 0);
      if (marker !== null) {
        input.advance(marker);
        return acceptBlockToken(input, stack, orderedMarker);
      }

      // Conditional preprocessor directives — distinct from generic block macros. A table cell that
      // holds no blocks took the directives alone on their line before (see `droppedLineToken`): an `ifdef::x[text]`
      // there leaves its text to the cells, and a block macro is text.
      const isCellText = cellStopsAt(stack) !== undefined && !stack.canShift(commentBlockDelim);
      for (const directive of CONDITIONAL_DIRECTIVES) {
        if (!isCellText && peekString(input, directive)) { consumeToEOL(input); return acceptBlockToken(input, stack, conditionalToken); }
      }

      // A term comes before what else the line might open (`NOTE: x:: y` is a term), as Asciidoctor
      // matches a description list before an admonition paragraph or a macro.
      if (acceptDescTerm(input, stack)) return true;

      // A footnote or inline macro opening a line is INLINE content, not a block start. On a line the
      // open list item or description entry can absorb, it is that item's text: declining here lets
      // the zero-width continuation marker come first, and the macro is then read as its first inline.
      // Accepted here, the parser could shift it only by closing the item and opening a paragraph.
      const continuesItem = stack.canShift(continuationLineToken);

      // A footnote opening the line, its text possibly closing on a later line.
      if (!continuesItem && peekString(input, 'footnote:')) {
        const macro = inlineMacroAt(input, cellStopsAt(stack), scanMemo(input));
        if (macro !== null) {
          input.advance(macro.length);
          return acceptBlockToken(input, stack, footnoteToken);
        }
      }

      // Per-severity admonition paragraph tokens (NOTE: , TIP: , etc.). The trailing space is REQUIRED
      // to recognise the label (so `NOTE:foo` is not an admonition) but is NOT consumed into the token:
      // the prefix spans only `NOTE:` so the label chip hugs the label and the separating space reads as
      // plain body — `inlineContent? nl` then parses ` <body>`. Lengths are the label without the space.
      if (peekString(input, 'NOTE: '))      { advanceBy(input, 5);  return acceptBlockToken(input, stack, admonNoteLineToken); }
      if (peekString(input, 'TIP: '))       { advanceBy(input, 4);  return acceptBlockToken(input, stack, admonTipLineToken); }
      if (peekString(input, 'WARNING: '))   { advanceBy(input, 8);  return acceptBlockToken(input, stack, admonWarningLineToken); }
      if (peekString(input, 'IMPORTANT: ')) { advanceBy(input, 10); return acceptBlockToken(input, stack, admonImportantLineToken); }
      if (peekString(input, 'CAUTION: '))   { advanceBy(input, 8);  return acceptBlockToken(input, stack, admonCautionLineToken); }

      // Author/revision line detection is not implemented in the tokenizer: the grammar
      // includes AuthorLine/RevisionLine as grammar-level stubs (for tag mapping purposes),
      // but they require document-header context that cannot be enforced via canShift alone.
      // The tokens remain in the grammar and highlight-tags but are never emitted.

      // Read identifier name
      let nameLength = 0;
      while (nameLength < 200 && isAlphaNumberOrDash(input.peek(nameLength))) nameLength++;

      // An inline macro opening the line (`link:…[…]`, `stem:[…]`), its text possibly closing on a later line.
      if (!continuesItem && nameLength > 0 && input.peek(nameLength) === COLON && input.peek(nameLength + 1) !== COLON) {
        const macro = inlineMacroAt(input, cellStopsAt(stack), scanMemo(input));
        if (macro !== null) {
          input.advance(macro.length);
          return acceptBlockToken(input, stack, macroTokens[macro.kind]);
        }
      }

      // blockMacroToken or descListToken
      if (nameLength > 0 && input.peek(nameLength) === COLON && input.peek(nameLength + 1) === COLON) {
        let offset = nameLength + 2;
        let lastClosePosition = -1;
        while (true) {
          const code = input.peek(offset);
          if (code === NEWLINE || code === -1) break;
          if (code === 93) lastClosePosition = offset;
          offset++;
        }
        if (lastClosePosition === offset - 1 && !isCellText) {
          consumeToEOL(input); return acceptBlockToken(input, stack, blockMacroToken);
        }
      }
    }

    // ── Digit-starting: explicit-number ordered list, then description lists ────
    if (ch >= 48 && ch <= 57) {
      // Explicit-number ordered marker `\d+. ` (digits + dot + space) — emits the existing
      // OrderedListItem node so `1.` is highlighted like implicit `.` (research D3).
      let digits = 0;
      while (digits < 200 && input.peek(digits) >= 48 && input.peek(digits) <= 57) digits++;
      if (input.peek(digits) === DOT && input.peek(digits + 1) === SPACE) {
        for (let index = 0; index <= digits + 1; index++) input.advance();
        return acceptBlockToken(input, stack, orderedMarker);
      }
    }

    // A description-list entry: any text, then its separator.
    return acceptDescTerm(input, stack);
  }

  return (input, stack) => {
    // The end of a paragraph, continuation or title line that is the last line of the file, which has no
    // newline to end it.
    if (input.next === -1) {
      if (stack.canShift(endOfInputToken)) input.acceptToken(endOfInputToken);
      return;
    }

    // The separator that ends a description-list term (the term itself is inline text).
    if ((input.next === COLON || input.next === SEMICOLON) && stack.canShift(descTermSeparator)) {
      const length = descTermSeparatorLength(input);
      if (length > 0) {
        input.advance(length);
        input.acceptToken(descTermSeparator);
        return;
      }
    }

    // ── Table cells ────────────────────────────────────────────────────────────────────────────
    // Asciidoctor reads a table's text cell by cell before it parses any of them: every unescaped
    // separator starts a cell, mid-line too, with the specifier written just before it (`2+|`, `a|`).
    // The cell's style, from that specifier or else from its column in `cols`, decides how its text
    // parses, so the mark token names the style. Inside an AsciiDoc cell a separator also ends what
    // is open there: an unclosed block inside the cell closes first, and a paragraph line ends.
    const tableAt = openTable(stack.context);
    const cellStops = cellStopsAt(stack);
    // A `!===` line is a fence only where a table may open, or in the nested table it closes; in any
    // other cell it is the cell's text.
    const atFence = isLineStart(input) && isTableFenceLine(input) &&
      (input.next === PIPE || stack.canShift(tableDelim) || openFences(stack.context).at(-1)?.startsWith('!') === true);
    // A cell of a table outside the innermost one: Asciidoctor split that table's text first, so what
    // is open inside its cell closes here, a nested table included.
    if (tableAt !== null && !atFence && outerCellSeparators(stack.context).some((separator) =>
      cellMarkLength(input, separator.codePointAt(0) ?? PIPE) > 0)) {
      const inner = closeInnermost(stack);
      if (inner !== null) {
        input.acceptToken(inner);
        return;
      }
    }
    const isVerbatim = openVerbatimFence(stack.context) !== null;
    if (cellStops !== undefined && isVerbatim && !atFence && acceptCellEndInBlock(input, stack, cellStops)) return;
    const data = openDataTable(stack.context);
    if (data !== null && acceptDataTableToken(input, stack, { ...data, outerFences: openFences(stack.context) }, cellStops)) return;
    // A comment line is dropped before the table is split into cells, a separator in it and all, and a
    // preprocessor directive is resolved.
    if (tableAt !== null && !isVerbatim && isLineStart(input) && !stack.canShift(commentBlockDelim)) {
      const dropped = droppedLineToken(input);
      if (dropped !== null && stack.canShift(dropped)) {
        input.acceptToken(dropped, nextLineOffset(input, 0));
        return;
      }
    }
    if (tableAt !== null && !atFence) {
      const { table, innermost } = tableAt;
      const separator = table.separator.codePointAt(0) ?? PIPE;
      const markLength = cellMarkLength(input, separator);
      if (markLength > 0 && innermost) {
        const spec = parseCellSpec(readText(input, markLength - 1)) ?? { factor: 1, colspan: 1, rowspan: 1, style: null };
        const term = cellMarks.get(cellStyle(table, spec)) ?? cellMark;
        if (stack.canShift(term)) {
          // An AsciiDoc cell's text is a document of its own, stripped like any cell's, so the
          // whitespace after its mark belongs to the mark and its first line starts a block there.
          let length = markLength;
          if (term === asciidocCellMark) while (input.peek(length) === SPACE || input.peek(length) === TAB) length++;
          advanceBy(input, length);
          input.acceptToken(term);
          return;
        }
        if (stack.canShift(endOfInputToken)) {
          input.acceptToken(endOfInputToken);
          return;
        }
      } else if (markLength > 0) {
        const inner = closeInnermost(stack);
        if (inner !== null) {
          input.acceptToken(inner);
          return;
        }
      }
      if (markLength === 0 && stack.canShift(literalCellText)) {
        const length = literalRunLength(input, cellStops ?? [separator]);
        if (length > 0) {
          advanceBy(input, length);
          input.acceptToken(literalCellText);
          return;
        }
      }
    }

    // Hard line break: a `+` preceded by whitespace and immediately followed by a line end.
    // Checked before the line-start gate so it is recognised mid-document; consumes only the
    // `+` (the newline stays a separate token). `peek(-1)` sees the already-consumed space.
    //
    // `canShift` for the same reason the block branches consult it (see {@link acceptBlockToken}), and
    // it matters MORE here: this branch and the emphasis branch below run BEFORE the `isLineStart`
    // gate, so they fire on a delimited block's body lines too — where `HardBreak`/`Bold` are inline
    // nodes `blockBody` cannot shift.
    if (input.next === PLUS && (input.peek(-1) === SPACE || input.peek(-1) === TAB) &&
        (input.peek(1) === NEWLINE || input.peek(1) === -1) && stack.canShift(hardBreakToken)) {
      input.advance();
      input.acceptToken(hardBreakToken);
      return;
    }

    // A line that is raw text or a title is read as that before the inline markup it opens with.
    if (isLineStart(input) && input.next !== NEWLINE && input.next !== -1 && !startsOwnLineAt(input, stack) &&
        acceptStyledBodyOrTitle(input, stack)) return;

    // A bare URL. In a description-list term it ends at the term's separator, as Asciidoctor finds the
    // term on the raw line before it links anything.
    // Read after what owns the line, like the marks below.
    if (URL_SCHEME_STARTS.has(input.next) && stack.canShift(bareUrlToken) && !startsOwnLineAt(input, stack)) {
      const inTerm = stack.canShift(descTermSeparator);
      const length = bareUrlLength(input, cellStops,
        (offset) => inTerm && descTermSeparatorLength({ peek: (at: number): number => input.peek(offset + at) }) > 0);
      if (length !== null) {
        input.advance(length);
        input.acceptToken(bareUrlToken);
        return;
      }
    }

    // Inline emphasis marks (`*bold*` / `_italic_` / `` `mono` ``) — emitted as a SINGLE
    // boundary-checked span token so AsciiDoc's constrained/unconstrained word-boundary rule is
    // enforced with the lookbehind the `@tokens` DFA cannot express. Checked before
    // the line-start gate so it is recognised mid-line; `scanInlineMark` (which sees the preceding
    // char via `peek(-1)`) returns null for an in-word mark (`a*b*c`, `2*3*4`), leaving the lone mark
    // to fall through to the grammar's plain-text `markFallback`.
    //
    // The `canShift` test is FIRST, before `scanInlineMark` advances anything: a verbatim body line
    // that merely BEGINS with a constrained mark (a shell snippet's `` `npm install` ``, a Markdown
    // `* bullet`) would otherwise emit an inline token inside `blockBody`, which the parser cannot
    // shift — it closed the block at its opening fence and read the CLOSING fence as a new block that
    // ran to EOF, swallowing the rest of the document out of the checker. Declining leaves the line to
    // `rawBodyLine`. Mid-line and in real prose the parser can shift these, so nothing else changes.
    //
    // At a line start inside an open paragraph, list item or description entry the line belongs to
    // that block first: its zero-width continuation marker is emitted below, and only then is the
    // emphasis read as the line's first inline. Taken here instead, the parser could shift the span
    // only by closing the block and opening a new paragraph, which then absorbed every following line
    // (a list item's `_Title_.` line swallowed the rest of the list).
    // A role in front of a formatting mark (`[.role]*bold*`) belongs to the span; the boundary before
    // the mark is the one before the `[`. `[.role]#x#` stays the role span the grammar reads.
    const rolePrefix = input.next === LBRACK && !startsOwnLineAt(input, stack) ? roleAttributeLength(input) : 0;
    if (rolePrefix > 0) {
      const mark = input.peek(rolePrefix);
      // Before `#…#`, any attribute list (`[.role]`, `[#id]`, `[x y]`) makes a span, not a highlight.
      const token = mark === PLUS ? passthroughMarkToken : (mark === HASH ? roleSpanToken : emphasisTokens.get(mark));
      const view = { peek: (offset: number): number => input.peek(rolePrefix + offset) };
      const span = token !== undefined && stack.canShift(token)
        ? scanInlineMark(view, mark, input.peek(-1), cellStops, { memo: scanMemo(input).memo, position: input.pos + rolePrefix }, edgeAt(stack, mark))
        : null;
      if (token !== undefined && span !== null) {
        input.advance(rolePrefix + span.length);
        input.acceptToken(token);
        return;
      }
    }

    // An inline macro, `name:target[text]`, whose text may close on a later line of the paragraph; first
    // the word it may be glued to (or the word a custom cell separator ends), so the macro starts a token of its own.
    if (!startsOwnLineAt(input, stack)) {
      const word = stack.canShift(wordBeforeMacroToken)
        ? wordBeforeSeparator(input, cellStops) ?? wordBeforeMacro(input, cellStops, scanMemo(input))
        : null;
      if (word !== null) {
        input.advance(word);
        input.acceptToken(wordBeforeMacroToken);
        return;
      }
      const macro = inlineMacroAt(input, cellStops, scanMemo(input));
      const token = macro === null ? undefined : macroTokens[macro.kind];
      if (macro !== null && token !== undefined && stack.canShift(token)) {
        input.advance(macro.length);
        input.acceptToken(token);
        return;
      }
    }

    // An index term, `((term))` or `(((hidden)))`.
    if (input.next === 40 && input.peek(1) === 40 && !startsOwnLineAt(input, stack) && stack.canShift(indexTermToken)) {
      const term = indexTermAt(input, cellStops, scanMemo(input));
      if (term !== null) {
        input.advance(term.length);
        input.acceptToken(term.concealed ? concealedIndexTermToken : indexTermToken);
        return;
      }
    }

    // An inline passthrough: `+++raw+++`, `++raw++`, or `+raw+` at word boundaries.
    if (input.next === PLUS && !startsOwnLineAt(input, stack) && stack.canShift(passthroughMarkToken) &&
        !(isLineStart(input) && startsDelimitedBlock(input))) {
      const length = passthroughLength(input, cellStops, scanMemo(input), edgeAt(stack, PLUS));
      if (length !== null) {
        input.advance(length);
        input.acceptToken(passthroughMarkToken);
        return;
      }
    }

    const emphasis = emphasisTokens.get(input.next);
    // A line that belongs to the open block, or that starts a description-list term (`` `code`:: ``),
    // is read by the line-start branches first.
    const startsOwnLine = startsOwnLineAt(input, stack);
    // A fence, a thematic break or a `#` title opening a line is read as that, not as marks.
    const opensBlock = isLineStart(input) &&
      (startsDelimitedBlock(input) || isMarkdownBreakLine(input) || markdownTitleMarkerLength(input) > 0);
    if (emphasis !== undefined && !startsOwnLine && !opensBlock) {
      const token = emphasis;
      if (stack.canShift(token)) {
        const span = scanInlineMark(input, input.next, input.peek(-1), cellStops, scanMemo(input), edgeAt(stack, input.next));
        if (span !== null) {
          for (let index = 0; index < span.length; index++) input.advance();
          input.acceptToken(token);
          return;
        }
      }
    }

    // A sub- or superscript: a spaceless run between two of its marks.
    const script = input.next === TILDE ? subscriptMarkToken : (input.next === CARET ? superscriptMarkToken : undefined);
    if (script !== undefined && !startsOwnLine && stack.canShift(script)) {
      const length = scanScriptMark(input, input.next, cellStops);
      if (length !== null) {
        input.advance(length);
        input.acceptToken(script);
        return;
      }
    }

    // A cross-reference, once its `>>` is known to follow in the same paragraph.
    if (input.next === LANGLE && stack.canShift(xrefOpen) &&
        !startsOwnLine && opensCrossReference(input, cellStops, scanMemo(input))) {
      input.advance(3);
      input.acceptToken(xrefOpen);
      return;
    }

    // The start of an AsciiDoc cell's text is a line start for its first block (`a|* item` is a list).
    const startsAsciidocCell = tableAt?.innermost === true && stack.canShift(unorderedMarker) &&
      !stack.canShift(paragraphLineToken) && (input.peek(-1) === tableAt.table.separator.codePointAt(0) ||
        input.peek(-1) === SPACE || input.peek(-1) === TAB);
    if (!isLineStart(input) && !startsAsciidocCell) return;
    if (input.next === -1) return;

    // The underline of a two-line section title, read with its title line.
    if (stack.canShift(setextUnderlineToken)) {
      consumeToEOL(input);
      input.acceptToken(setextUnderlineToken);
      return;
    }

    // A WHITESPACE-ONLY line (spaces/tabs then a newline or EOF) is a BLANK line in AsciiDoc — it
    // ends the current paragraph/list and separates blocks, exactly like a truly empty line. Detected
    // before the paragraph-absorption branch below so the trailing whitespace is NOT swallowed as
    // paragraph text; otherwise a following admonition / stem / list / delimited block would not start
    // a new block (it would be absorbed). A truly empty line keeps its existing `nl`→blankLine path,
    // EXCEPT above the document title — see the next branch for why.
    if (input.next === SPACE || input.next === TAB) {
      let ws = 1;
      while (input.peek(ws) === SPACE || input.peek(ws) === TAB) ws++;
      const after = input.peek(ws);
      if ((after === NEWLINE || after === -1) && stack.canShift(blankLineToken)) {
        for (let index = 0; index < ws; index++) input.advance();
        // `after` is the char that followed the whitespace run; consume it too when it is the newline
        // (using the captured value, not `input.next`, which the narrowing above no longer tracks).
        if (after === NEWLINE) input.advance();
        input.acceptToken(blankLineToken);
        return;
      }
    }

    // A truly EMPTY line above the document title, claimed for `blankLineToken` so the context tracker
    // can see it. Everywhere else an empty line is the grammar's `nl` token, which reduces to the same
    // anonymous `blankLine` — but `nl` is declared in `@tokens`, and lezer-generator exports term ids
    // only for external tokens and named nodes, so `asciidoc-parser.terms.js` has no id for it and the
    // tracker cannot recognise it. Left as `nl`, a leading empty line reached
    // `blockContext.shift` as an unknown term and dropped `HEADER_START` straight to `BODY`: a file
    // beginning with a stray newline lost its whole header, so its byline highlighted as prose and its
    // name, version and every `:name: value` under it were spell/grammar checked. Asciidoctor skips
    // those lines before it looks for the title (`parse_document_header` opens with
    // `reader.skip_blank_lines`), and a whitespace-only line already took the branch above — so this
    // closes the gap between the two spellings of "blank".
    //
    // Deliberately scoped to `HEADER_START`: that state exists only until the first real block, and it
    // is absorbing thereafter, so this fires at most on the leading blank lines of a file and every
    // other empty line in the document keeps the `nl` path untouched.
    if (input.next === NEWLINE && headerState(stack.context) === HEADER_START && stack.canShift(blankLineToken)) {
      input.advance();
      input.acceptToken(blankLineToken);
      return;
    }

    // ── Document-header byline: the implicit author line and the revision line under it ──────────
    // These two lines are ONLY metadata in the document header — an author line is the line directly
    // under the document title, and a revision line only the line directly under an author line.
    // Anywhere else the identical text is ordinary prose, so recognising them by shape alone would
    // paint arbitrary sentences as header metadata.
    //
    // The header position is enforced by the parse CONTEXT rather than by lookbehind:
    // `asciidoc-block-context-logic.ts` tracks where in Asciidoctor's header walk the parser is, so
    // `HEADER_AFTER_TITLE` is exactly "an author line may be recognised here" and
    // `HEADER_AFTER_AUTHOR` exactly "a revision line may be". That is the guard here and not merely
    // the accept gate: an unrecognised line must fall THROUGH to the paragraph/block branches below,
    // so these branches may only `return` once the position has already been confirmed. (Outside the
    // header the context test fails, so the scanning predicates never even run.) `canShift` stays as
    // the ordinary block-boundary gate every other branch applies — inside a verbatim body these are
    // raw lines like any other.
    //
    // The context replaced a grammar sequence that keyed the byline off the preceding `DocumentTitle`
    // node. Two shapes it could not express: attribute entries or comment lines BETWEEN the title and
    // the byline (legal AsciiDoc — Asciidoctor consumes entries at every step of the header), which
    // made the byline an ordinary paragraph again; and a level-0 title MID-DOCUMENT, whose following
    // short sentence became "header" metadata that highlighted wrong and went unchecked.
    //
    // Without this, the author line opened a Paragraph and — since an AsciiDoc paragraph absorbs
    // every following non-blank line — swallowed the revision line AND the whole run of `:name: value`
    // attribute entries below it as ParagraphContinuation, so a header with a byline showed no
    // highlighting at all from line 2 down (a header without one highlighted fine).
    // The author line is whatever line comes under the title, as Asciidoctor reads it, even a fence
    // (`____` is then the author, and the next `____` opens the quote block). A preprocessor directive
    // is resolved before the header is read, so it is never the author line. A revision line must
    // match its pattern, and a fence or a directive never does.
    const startsBlockFence = (): boolean => startsDelimitedBlock(input) || startsConditionalDirective(input);
    if (headerState(stack.context) === HEADER_AFTER_TITLE && stack.canShift(authorLineToken) &&
        !startsConditionalDirective(input) && !peekString(input, 'include::') && isAuthorLine(input)) {
      consumeToEOL(input);
      acceptBlockToken(input, stack, authorLineToken);
      return;
    }
    if (headerState(stack.context) === HEADER_AFTER_AUTHOR && stack.canShift(revisionLineToken) &&
        !startsBlockFence() && isRevisionLine(input)) {
      consumeToEOL(input);
      acceptBlockToken(input, stack, revisionLineToken);
      return;
    }

    // Mid-paragraph: Asciidoctor consumes every non-blank line into the paragraph until a blank
    // line, so a line that looks like a heading or list marker here is plain text, not a new block.
    // Checked first so it wins over the block branches; `canShift` is true only inside a paragraph.
    // EXCEPTION (Asciidoctor `block_terminates_paragraph`): a delimited-block delimiter still ends the
    // paragraph with no blank line between them, so `startsDelimitedBlock` lines fall through to the
    // block branches below instead of being absorbed (e.g. `prose` directly above `****`). A
    // conditional preprocessor directive (`endif::[]` closing a region under its content, and the
    // opening forms) is likewise resolved before block parsing, so it too must not be absorbed —
    // otherwise `endif::[]` right under a paragraph goes unhighlighted (see startsConditionalDirective).
    // The token is a ZERO-WIDTH marker: the line's text is parsed as inline content after it, so the
    // markup on a continuation line is recognised exactly as on the paragraph's first line.
    // A verse runs on over fences and attribute lines too, but for the fence that closes the block around it.
    if (input.next !== NEWLINE && stack.canShift(paragraphLineToken) && goesOnWithVerse(input, stack)) {
      input.acceptToken(paragraphLineToken);
      return;
    }
    // Asciidoctor drops a comment line from a paragraph, which goes on below it.
    if (stack.canShift(paragraphLineToken) && isCommentLine(input, 0) && stack.canShift(itemCommentToken)) {
      consumeToEOL(input);
      input.acceptToken(itemCommentToken);
      return;
    }
    if (input.next !== NEWLINE && stack.canShift(paragraphLineToken) && !startsDelimitedBlock(input) &&
        !startsConditionalDirective(input) && !startsBlockAttributesAt(input, 0) && !isPlusLine(input, 0) &&
        !startsNextItem(input, stack, 0)) {
      input.acceptToken(paragraphLineToken);
      return;
    }

    const lineStart = input.pos;
    const firstChar = input.next;
    if (firstChar !== NEWLINE && readsAsParagraph(input, stack)) return;

    // ── List / description continuation ─────────────────────────────────────────
    // The line began no block construct above. If it is non-blank and the parser is currently
    // inside a list item or description entry (i.e. it can shift a continuation line), mark the line
    // as the principal-text continuation. `Stack.canShift` keeps ordinary paragraphs — where no
    // continuation is expected — untouched. The marker is ZERO-WIDTH, ending where the line starts
    // even if a declined branch above advanced: the line's text is parsed as inline content after it.
    // A list item's or a description's text runs on over a line that would open a block elsewhere
    // (a title, an admonition, an attribute entry…), as Asciidoctor reads the text; a comment line in it
    // is dropped.
    if (firstChar !== NEWLINE && firstChar !== -1 && stack.canShift(continuationLineToken)) {
      if (isCommentLine(input, 0) && stack.canShift(itemCommentToken)) {
        consumeToEOL(input);
        input.acceptToken(itemCommentToken);
        return;
      }
      // Right under a `+`, or under a definition written on its term's line, Asciidoctor still looks for
      // an attribute entry (dropped), a title or an admonition.
      const isAttached = listState(stack.context) === LIST_ATTACHING || listState(stack.context) === LIST_ATTACHING_LED;
      const looksForBlock = isAttached || isUnderTermText(input, 0);
      if (looksForBlock && stack.canShift(itemAttributeToken) && isAttributeEntryLine(input, 0)) {
        consumeAttributeEntry(input);
        input.acceptToken(itemAttributeToken);
        return;
      }
      // An indented line right under a `+` is a literal paragraph.
      if (isAttached && (firstChar === SPACE || firstChar === TAB) &&
          listMarkerKey(input, 0) === null && stack.canShift(verbatimParagraphToken)) {
        input.acceptTokenTo(verbatimParagraphToken, lineStart + paragraphLength(input, 0, cellStopsAt(stack), (line) => endsLiteral(input, stack, line)));
        return;
      }
      // Text a `+` attached runs on over the marker of a list that is not open.
      const marker = listState(stack.context) === LIST_ATTACHED ? listMarkerKey(input, 0) : null;
      const isWrapped = listState(stack.context) === LIST_WRAPPED || listState(stack.context) === LIST_ATTACHED;
      const runsOnOverMarker = marker !== null && !markerEndsParagraph(stack.context, marker);
      // A second `+` in a row is the text the first one attached.
      const isSecondPlus = listState(stack.context) === LIST_ATTACHING && isPlusLine(input, 0);
      if (isSecondPlus || runsOnOverMarker || (!endsItemText(input, isWrapped) && !(looksForBlock && endsTermLineText(input, 0)))) {
        input.acceptToken(continuationLineToken);
        return;
      }
    }
    if (readBlockStart(input, stack)) return;
    // A `+` alone on its line joins the next block to the list item or entry above.
    if (firstChar === PLUS && isPlusLine(input, lineStart - input.pos) && stack.canShift(listContinuationToken)) {
      input.acceptTokenTo(listContinuationToken, lineStart + nextLineOffset(input, lineStart - input.pos));
      return;
    }
    // One the list item no longer holds (after a blank line, or after a block its `+` attached) joins
    // the next block to the same item.
    if (firstChar === PLUS && isPlusLine(input, lineStart - input.pos) && stack.canShift(attachedContinuationToken) &&
        standsInList(stack.context) && listState(stack.context) !== LIST_ATTACHING) {
      input.acceptTokenTo(attachedContinuationToken, lineStart + nextLineOffset(input, lineStart - input.pos));
      return;
    }
    if (firstChar !== NEWLINE && firstChar !== -1 && stack.canShift(continuationLineToken)) {
      input.acceptTokenTo(continuationLineToken, lineStart);
      return;
    }
    // An indented line that starts a block is a literal paragraph (an indented line inside a paragraph
    // or a list item's text was absorbed above); under a style it is a paragraph of that style. One under an
    // attribute line with no blank line between it and an item's text is that text too.
    if (!isGluedToItem(stack) && (firstChar === SPACE || firstChar === TAB) && pendingStyle(stack.context) === null && stack.canShift(verbatimParagraphToken)) {
      input.acceptTokenTo(verbatimParagraphToken, lineStart + paragraphLength(input, lineStart - input.pos, cellStopsAt(stack),
        (line) => endsLiteral(input, stack, line)));
    }
  };
}
