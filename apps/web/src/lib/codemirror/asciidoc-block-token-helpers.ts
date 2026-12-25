/**
 * Reusable scanning primitives for the AsciiDoc block-level external tokenizer — the pure
 * char-code constants and stateless helper predicates extracted from
 * `asciidoc-block-token-logic.ts`. These are the low-level building blocks the hot-path
 * tokenizer switch composes; isolating them here keeps the factory focused on token dispatch.
 *
 * Nothing here depends on the generated `asciidoc-parser` or on any term-id map, so it stays
 * trivially shared between the production tokenizer and the grammar test harness.
 */
import { setextTitleLevel as coreSetextTitleLevel } from '@asciidocollab/asciidoc-core';

export const NEWLINE = 10, SPACE = 32, TAB = 9, EQUALS = 61, DASH = 45, STAR = 42, UNDERSCORE = 95;
export const PLUS = 43, SLASH = 47, COLON = 58, PIPE = 124, DOT = 46, LBRACK = 91, RBRACK = 93, SEMICOLON = 59, COMMA = 44;
export const APOSTROPHE = 39, LANGLE = 60, BACKSLASH = 92, BACKTICK = 96, BANG = 33, HASH = 35, TILDE = 126, CARET = 94;

/**
 * A look-ahead view over the input being tokenized, exposing the char code `offset`
 * positions from the current scan position.
 */
interface PeekInput {
  /**
   * Returns the char code `offset` positions ahead of the cursor, or `-1` past the end.
   *
   * @param offset - How many positions ahead of the cursor to read.
   * @returns The char code at that position, or `-1` when out of range.
   */
  peek: (offset: number) => number;
}

/**
 * A look-ahead view that also knows the absolute cursor position, used to detect line starts.
 */
interface PeekInputWithPos extends PeekInput {
  /**
   * The absolute cursor position within the input.
   */
  pos: number;
}

/**
 * A consuming view over the input, exposing the current char code and a cursor advance.
 */
interface ConsumingInput {
  /**
   * The char code at the cursor, or `-1` at the end of input.
   */
  next: number;
  /**
   * Advances the cursor one position forward.
   */
  advance: () => void;
}

/**
 * Reports whether the current line consists solely of `min`+ repetitions of `code`
 * (optionally trailed by whitespace) — for example `'''` thematic break, `<<<` page break.
 *
 * @param input - The look-ahead view over the input.
 * @param code - The char code the line must repeat.
 * @param min - The minimum number of repetitions required.
 * @returns `true` when the line is such a break line.
 */
export function isBreakLine(input: PeekInput, code: number, min: number): boolean {
  let count = 0;
  while (input.peek(count) === code) count++;
  return count >= min && endsLine(input, count);
}

/**
 * Whether only spaces and tabs stand between `offset` and the end of its line. Asciidoctor strips
 * trailing whitespace from every line before it reads it, so a fence followed by them is still a fence.
 *
 * @param input - The look-ahead view over the input.
 * @param offset - Where the rest of the line starts, relative to the cursor.
 * @returns `true` when the line ends at `offset` but for trailing whitespace.
 */
export function endsLine(input: PeekInput, offset: number): boolean {
  let next = input.peek(offset);
  while (next === SPACE || next === TAB) next = input.peek(++offset);
  return next === NEWLINE || next === -1;
}

/** A char that may open a block attribute list after its `[`, as Asciidoctor's `BlockAttributeListRx` allows. */
function opensAttributeList(code: number): boolean {
  return code === RBRACK || code === DOT || code === HASH || code === 37 || code === 123 || code === COMMA ||
    code === 34 || code === APOSTROPHE || (code >= 0 && /[\p{L}\p{N}_]/u.test(String.fromCodePoint(code)));
}

/**
 * Reports whether the current line is a generic block-attribute line `[..]` whose last
 * non-whitespace character is a closing bracket (for example `[source,ruby]`,
 * `[cols="1,1"]`, `[.lead]`). Excludes block anchors `[[id]]` (start `[[`). As in Asciidoctor, the
 * list opens with a word char, one of `.#%{,"'`, or is empty: `[ x]` is text.
 *
 * @param input - The look-ahead view over the input.
 * @returns `true` when the line is a generic block-attribute line.
 */
export function isBlockAttributeLine(input: PeekInput): boolean {
  if (!opensAttributeList(input.peek(1))) return false; // `[[` is a block anchor, `[ x]` is text
  let offset = 1;
  let lastClose = -1;
  while (offset < 2000) {
    const code = input.peek(offset);
    if (code === NEWLINE || code === -1) break;
    if (code === RBRACK) lastClose = offset;
    offset++;
  }
  if (lastClose < 1) return false;
  for (let position = lastClose + 1; position < offset; position++) {
    const code = input.peek(position);
    if (code !== SPACE && code !== TAB) return false;
  }
  return true;
}

/**
 * Reports whether the current line is a block anchor `[[id]]` or `[[id, reftext]]` and nothing else,
 * mirroring Asciidoctor's `BlockAnchorRx`: the id starts with a letter of any script, `_` or `:` and
 * continues with letters, digits, `_`, `-`, `:` and `.`; reference text after a comma runs to the `]]`
 * that ends the line and may hold brackets. A bibliography anchor (`[[[ref]]]`) is excluded, and so is an
 * anchor with text after it on the line, which is an inline anchor opening a paragraph.
 *
 * @param input - The look-ahead view over the input, at the line's opening `[`.
 * @returns `true` when the whole line is a block anchor.
 */
export function isBlockAnchorLine(input: PeekInput): boolean {
  if (input.peek(1) !== LBRACK) return false;
  const first = input.peek(2);
  if (!isLetter(first) && first !== UNDERSCORE && first !== COLON) return false;
  let offset = 3;
  while (offset < 2000 && (isLetter(input.peek(offset)) || isAlphaNumberOrDash(input.peek(offset)) ||
      input.peek(offset) === COLON || input.peek(offset) === DOT)) offset++;
  let end = offset; // just past the id, or past the reference text: where `]]` must stand
  if (input.peek(offset) === COMMA) {
    // Reference text runs to the last `]]` on the line.
    for (offset++; offset < 2000 && input.peek(offset) !== NEWLINE && input.peek(offset) !== -1; offset++) {
      if (input.peek(offset) === RBRACK && input.peek(offset + 1) === RBRACK) end = offset;
    }
  }
  if (input.peek(end) !== RBRACK || input.peek(end + 1) !== RBRACK) return false;
  end += 2;
  while (input.peek(end) === SPACE || input.peek(end) === TAB) end++;
  return input.peek(end) === NEWLINE || input.peek(end) === -1;
}

/** True for a letter of any script (a UTF-16 code unit outside the surrogate range). */
function isLetter(code: number): boolean {
  return code >= 0 && /\p{L}/u.test(String.fromCodePoint(code));
}

/**
 * Reports whether a list marker begins at `offset` (used to allow leading whitespace before a
 * marker, which Asciidoctor permits). Each pattern requires a trailing space, so it never matches
 * a bare block delimiter line (`****`, `----`, `....`) — those have no space and are column-0 only.
 *
 * @param input - The look-ahead view over the input.
 * @param offset - The position at which to test for a marker.
 * @returns `true` when a list marker starts at that position.
 */
export function startsListMarker(input: PeekInput, offset: number): boolean {
  const code = input.peek(offset);
  if (code === STAR) {
    let n = 0;
    while (input.peek(offset + n) === STAR) n++;
    return input.peek(offset + n) === SPACE; // `* `, `** ` … (checklist is `* [x] `, also a space)
  }
  if (code === DASH) {
    return input.peek(offset + 1) === SPACE; // single `- ` only; `--`/`----` are delimiters
  }
  if (code === DOT) {
    let n = 0;
    while (input.peek(offset + n) === DOT) n++;
    return input.peek(offset + n) === SPACE; // `. `, `.. ` …
  }
  if (code >= 48 && code <= 57) {
    let n = 0;
    while (input.peek(offset + n) >= 48 && input.peek(offset + n) <= 57) n++;
    return input.peek(offset + n) === DOT && input.peek(offset + n + 1) === SPACE; // `1. `
  }
  return lettersMarkerLength(input, offset) !== null;
}

/** Whether a char is a space or a tab. */
function isSpaceOrTab(code: number): boolean {
  return code === SPACE || code === TAB;
}

/** The roman numeral letters Asciidoctor's `i)` list marker takes. */
const ROMAN_LETTERS = new Set([...'ivxIVX'].map((letter) => letter.codePointAt(0)));

/**
 * The length of a letter or roman-numeral list marker at `offset` (`a. `, `B. `, `iv) `), its space
 * included: Asciidoctor numbers a list with them as with `1. `.
 *
 * @param input - The look-ahead view over the input.
 * @param offset - Where the marker would start.
 * @returns The marker's length, or `null` when none starts there.
 */
export function lettersMarkerLength(input: PeekInput, offset: number): number | null {
  const first = input.peek(offset);
  if (!((first >= 65 && first <= 90) || (first >= 97 && first <= 122))) return null;
  if (input.peek(offset + 1) === DOT && isSpaceOrTab(input.peek(offset + 2))) return 3;
  let length = 0;
  while (ROMAN_LETTERS.has(input.peek(offset + length))) length++;
  return length > 0 && input.peek(offset + length) === 41 && isSpaceOrTab(input.peek(offset + length + 1)) ? length + 2 : null;
}

/**
 * Reports whether the cursor sits at the start of a line: just after a newline, or at the start of the
 * text, also when it is a piece of a document parsed on its own.
 *
 * @param input - The look-ahead view that also tracks the cursor position.
 * @returns `true` when the cursor is at a line start.
 */
export function isLineStart(input: PeekInputWithPos): boolean {
  return input.pos === 0 || input.peek(-1) === NEWLINE || input.peek(-1) === -1;
}

/**
 * Reports whether the current line (cursor at column 0) is a DELIMITED-BLOCK delimiter — a fenced
 * boundary that, per Asciidoctor's `block_terminates_paragraph` compliance, ends an open paragraph
 * even with no blank line before it (e.g. `prose` immediately followed by `****` opens a sidebar
 * block). It mirrors EXACTLY the delimiter forms {@link createBlockTokenLogic} accepts: a run of 4+
 * `= * _ + . / -` alone on the line (example / sidebar / quote / passthrough / literal / comment /
 * listing blocks), the two-dash open block `--`, and the table fences `|=== , === :===`. Section
 * titles (`== `) and list markers — which a paragraph instead ABSORBS — are deliberately excluded,
 * so this only stops the absorption for true block boundaries.
 *
 * @param input - The look-ahead view over the input (cursor on the first char of the line).
 * @param base - Offset of the first char of the line to test (0 = the cursor's own line). Lets a
 *   caller test the line that FOLLOWS the current one without moving the cursor.
 * @returns `true` when the line starts a delimited block.
 */
export function startsDelimitedBlock(input: PeekInput, base = 0): boolean {
  const ch = input.peek(base);
  if (ch === BACKTICK) return isFencedCodeLine(input, base);
  // Fenced delimiters: a run of one repeated char alone on the line.
  if (ch === EQUALS || ch === STAR || ch === UNDERSCORE || ch === PLUS ||
      ch === SLASH || ch === DOT || ch === DASH) {
    let count = 0;
    while (input.peek(base + count) === ch) count++;
    if (!endsLine(input, base + count)) return false; // text after the run ⇒ not a bare delimiter
    if (count >= 4) return true;                          // ==== ---- **** ____ ++++ .... ////
    return ch === DASH && count === 2;                    // -- open block
  }
  // Table fences `|=== ,=== :=== !===` (the column-0 forms the tokenizer recognises).
  if (ch === PIPE || ch === COMMA || ch === COLON || ch === BANG) {
    let equals = 0;
    while (input.peek(base + 1 + equals) === EQUALS) equals++;
    return equals >= 3 && endsLine(input, base + 1 + equals); // a fence is the whole line
  }
  return false;
}

/**
 * Whether the line at `base` opens or closes Markdown fenced code: three backticks, then an optional
 * language with no backtick in it, such as `js`. Four backticks are no fence.
 *
 * @param input - The look-ahead view over the input.
 * @param base - The offset of the line's first char.
 * @returns `true` when the line is a code fence.
 */
export function isFencedCodeLine(input: PeekInput, base = 0): boolean {
  if (input.peek(base) !== BACKTICK || input.peek(base + 1) !== BACKTICK || input.peek(base + 2) !== BACKTICK) return false;
  for (let offset = base + 3; offset < base + 500; offset++) {
    const code = input.peek(offset);
    if (code === NEWLINE || code === -1) return true;
    if (code === BACKTICK) return false;
  }
  return false;
}

/**
 * Whether the line at the cursor is a Markdown thematic break: three of `-`, `*` or `_`, the same
 * spaces (maybe none) between each (`---`, `* * *`), and nothing else.
 *
 * @param input - The look-ahead view, at the start of the line.
 * @returns `true` when the line is a thematic break.
 */
export function isMarkdownBreakLine(input: PeekInput): boolean {
  const mark = input.peek(0);
  if (mark !== DASH && mark !== STAR && mark !== UNDERSCORE) return false;
  let gap = 0;
  while (input.peek(1 + gap) === SPACE) gap++;
  if (input.peek(1 + gap) !== mark) return false;
  for (let index = 0; index < gap; index++) if (input.peek(2 + gap + index) !== SPACE) return false;
  return input.peek(2 + 2 * gap) === mark && endsLine(input, 3 + 2 * gap);
}

/**
 * The length of a Markdown section marker at the cursor (`## ` up to the title text), or `0`: one to six
 * `#`, then spaces or tabs, then text.
 *
 * @param input - The look-ahead view, at the start of the line.
 * @returns The marker's length with its whitespace, or `0` when the line is no `#` title.
 */
export function markdownTitleMarkerLength(input: PeekInput): number {
  let count = 0;
  while (input.peek(count) === HASH) count++;
  if (count === 0 || count > 6 || (input.peek(count) !== SPACE && input.peek(count) !== TAB)) return 0;
  let length = count;
  while (input.peek(length) === SPACE || input.peek(length) === TAB) length++;
  return input.peek(length) === NEWLINE || input.peek(length) === -1 ? 0 : length;
}

/**
 * Advances the cursor to the end of the current line, consuming the trailing newline if present.
 *
 * @param input - The consuming view over the input.
 */
export function consumeToEOL(input: ConsumingInput): void {
  while (input.next !== NEWLINE && input.next !== -1) input.advance();
  if (input.next === NEWLINE) input.advance();
}

/**
 * Advances the cursor forward by exactly `count` characters, used to skip a fixed-length label prefix.
 *
 * @param input - The consuming view over the input.
 * @param count - The number of characters to advance.
 */
export function advanceBy(input: ConsumingInput, count: number): void {
  for (let index = 0; index < count; index++) input.advance();
}

/**
 * Find a description-list term at the start of the line, by Asciidoctor's rule: any text (after optional
 * indent) up to the first `::`, `:::`, `::::` or `;;` that the line end or a space follows. `CPU::not`
 * is no term, and `a::b c:: d` has the term `a::b c`.
 *
 * @param input - The look-ahead view, at the start of the line.
 * @returns Where the separator starts and its char, or `null` when the line holds no term.
 */
export function findDescriptionTerm(input: PeekInput): { termLength: number; separator: number } | null {
  let start = 0;
  while (input.peek(start) === SPACE || input.peek(start) === TAB) start++;
  const first = input.peek(start);
  if (first === NEWLINE || first === -1 || (first === SLASH && input.peek(start + 1) === SLASH)) return null;
  const endsAt = (offset: number): boolean => {
    const code = input.peek(offset);
    return code === NEWLINE || code === -1 || code === SPACE || code === TAB;
  };
  for (let offset = start + 1; offset - start < 500; offset++) {
    const code = input.peek(offset);
    if (code === NEWLINE || code === -1) return null;
    if (code === SEMICOLON && input.peek(offset + 1) === SEMICOLON && endsAt(offset + 2)) {
      return { termLength: offset, separator: SEMICOLON };
    }
    if (code === COLON) {
      let colons = 0;
      while (input.peek(offset + colons) === COLON) colons++;
      // The shortest term wins: from this colon, the separator is the rest of the run when that is two
      // to four colons; a longer run starts its separator further in.
      if (colons >= 2 && colons <= 4 && endsAt(offset + colons)) return { termLength: offset, separator: COLON };
    }
  }
  return null;
}

/** The longest title line read when judging a two-line section title. */
const MAX_SETEXT_TITLE = 4096;

/**
 * The level of the two-line (setext) section title starting at the cursor, by the rule the extraction
 * engine applies ({@link coreSetextTitleLevel}): a title line, then an underline of one repeated `=`,
 * `-`, `~`, `^` or `+` (levels 0 to 4) within one char of its length.
 *
 * Position is NOT checked here: a section title stands only at a block boundary outside every
 * delimited block, which the caller enforces.
 *
 * @param input - The look-ahead view, at the start of the title line.
 * @returns The level, or `null` when no two-line title starts here.
 */
export function setextTitleLevel(input: PeekInput): number | null {
  const title = peekLine(input, MAX_SETEXT_TITLE);
  if (title === null || input.peek(title.length) !== NEWLINE) return null;
  const underline = peekLine({ peek: (offset: number): number => input.peek(title.length + 1 + offset) }, title.length + 64);
  return underline === null ? null : coreSetextTitleLevel(title, underline);
}

/** The schemes Asciidoctor links bare. */
const URL_SCHEMES = ['https://', 'http://', 'ftp://', 'irc://', 'file://'];

/** The chars a bare URL may follow, besides a line start and whitespace. */
const URL_BOUNDARIES = new Set([...'<>()[];"\''].map((char) => char.codePointAt(0)));

/** The chars a bare URL never ends with: sentence punctuation and a closing parenthesis stay prose. */
const URL_TRAILING = new Set([...',.?!)'].map((char) => char.codePointAt(0)));

/** The char codes that end the table cell a span sits in: the separator of every table open there. */
export type CellStops = readonly number[];

/** Whether the cell a span sits in ends at `offset`: an unescaped separator of any open table. */
function endsCellAt(input: PeekInput, offset: number, stops: CellStops | undefined): boolean {
  return stops !== undefined && stops.includes(input.peek(offset)) && input.peek(offset - 1) !== BACKSLASH;
}

/**
 * The length of a bare URL at the cursor (`https://example.org/a`), by Asciidoctor's rule: a scheme
 * after a line start, whitespace or one of `<>()[];"'`, then any run without whitespace, `[`, `]` or
 * `<`, never ending in `,.?!)`. One followed by `[` is a link macro with a label, read elsewhere.
 *
 * @param input - The look-ahead view, at the URL's first char (`peek(-1)` is the char before it).
 * @param stops - The open tables' cell separators, when the cursor sits in a table cell.
 * @param endsAt - Whether the URL must end at an offset (a description-list term's separator).
 * @returns The URL's length, or `null` when none starts here.
 */
export function bareUrlLength(input: PeekInput, stops: CellStops | undefined, endsAt: (offset: number) => boolean): number | null {
  const before = input.peek(-1);
  if (!(before === -1 || before === NEWLINE || before === SPACE || before === TAB || stops?.includes(before) === true ||
      URL_BOUNDARIES.has(before))) return null;
  const scheme = URL_SCHEMES.find((candidate) => [...candidate].every((char, index) => input.peek(index) === char.codePointAt(0)));
  if (scheme === undefined) return null;
  let end = scheme.length;
  for (;;) {
    const code = input.peek(end);
    if (code === -1 || code === NEWLINE || code === SPACE || code === TAB || code === LBRACK || code === RBRACK ||
        code === LANGLE || stops?.includes(code) === true || (before === LANGLE && code === 62) || endsAt(end)) break;
    end++;
  }
  if (input.peek(end) === LBRACK) return null;
  while (end > scheme.length && URL_TRAILING.has(input.peek(end - 1))) end--;
  return end > scheme.length ? end : null;
}

/**
 * The length of a description-list separator starting at the cursor (`::`, `:::`, `::::` or `;;` that a
 * space or the line end follows), or `0`. Read from the term's start, the first one is the separator, as
 * {@link findDescriptionTerm} finds it; a run of five or more colons starts its separator further in.
 *
 * @param input - The look-ahead view, on a `:` or `;` inside a term.
 * @returns The separator's length, or `0` when none starts here.
 */
export function descTermSeparatorLength(input: PeekInput): number {
  const endsAt = (offset: number): boolean => {
    const code = input.peek(offset);
    return code === NEWLINE || code === -1 || code === SPACE || code === TAB;
  };
  if (input.peek(0) === SEMICOLON) return input.peek(1) === SEMICOLON && endsAt(2) ? 2 : 0;
  let colons = 0;
  while (input.peek(colons) === COLON) colons++;
  return colons >= 2 && colons <= 4 && endsAt(colons) ? colons : 0;
}

/**
 * Advances the cursor over a complete attribute entry, following `\`-continued value lines. A
 * trailing `\` past a space at the end of a physical line continues the value onto
 * the next line, so every continued line is consumed into the same attribute-entry token — the whole
 * wrapped entry highlights as one definition. Stops at the first line that does not
 * end with a continuation marker (consuming its trailing newline, like {@link consumeToEOL}).
 *
 * @param input - The consuming view over the input.
 */
export function consumeAttributeEntry(input: ConsumingInput): void {
  for (;;) {
    // Tracks whether the last word of the line is a lone `\`, without buffering the whole line. One that ends
    // a word, as in a Windows path, is part of the value.
    let continues = false;
    let isAfterSpace = true;
    while (input.next !== NEWLINE && input.next !== -1) {
      if (input.next !== SPACE && input.next !== TAB) continues = isAfterSpace && input.next === BACKSLASH;
      isAfterSpace = input.next === SPACE;
      input.advance();
    }
    if (input.next === NEWLINE) input.advance();
    if (!continues || input.next === -1) return;
  }
}

/**
 * Longest document-header byline the tokenizer will consider. An author or revision line is a short
 * metadata line; a longer line is prose (or a wrapped construct) and is left to the paragraph path,
 * which also caps the work these predicates do on every header-position line.
 */
const MAX_BYLINE_LENGTH = 500;

/**
 * Read the current line as a string WITHOUT moving the cursor, excluding the trailing newline.
 *
 * @param input - The look-ahead view over the input (cursor on the first char of the line).
 * @param maxLength - Give up (returning `null`) once the line exceeds this many characters.
 * @returns The line text, or `null` when it is longer than `maxLength`.
 */
function peekLine(input: PeekInput, maxLength: number): string | null {
  let line = '';
  for (let offset = 0; offset < maxLength; offset++) {
    const code = input.peek(offset);
    if (code === NEWLINE || code === -1) return line;
    line += String.fromCodePoint(code);
  }
  return null;
}

// A revision line: a version (`v1.0`, `1.0`, or a bare date like `2026-07-18` — an optional `v`
// then a DIGIT then version chars), optionally followed by `, <date>` and/or `: <remark>`.
// Requiring the version to start with a digit is what keeps ordinary prose out (`Version 2`,
// `2 apples a day` and `1. Step one` all fail), and requiring the remark separator to be a single
// `:` followed by whitespace keeps a numeric description-list term (`1:: definition`) out.
const REVISION_LINE_RE = /^[vV]?\d[\w.-]*[ \t]*(?:,[^:]*)?(?::(?:[ \t].*)?)?$/;

/**
 * Reports whether a LINE of text qualifies as an AsciiDoc REVISION line (`v1.0`, `v1.0, 2026-07-18`,
 * `1.0, Jan 01, 2013: Ring in the new year release`). The header position (directly under the author
 * line) is the caller's responsibility; this only judges the text.
 *
 * Shared rather than private because the prose extractor walks the document header too — Asciidoctor
 * takes the revision line only if it MATCHES (the author line above it is read unconditionally), so
 * the extractor needs this exact predicate to find where the header ends, and a second copy of the
 * pattern would be free to drift from the one the tokenizer applies.
 *
 * @param line - The line's text, without its trailing newline.
 * @returns `true` when the text is a well-formed revision line.
 */
export function isRevisionLineText(line: string): boolean {
  return REVISION_LINE_RE.test(line);
}

/** An attribute entry line (`:name: value`, `:name!:`, `:!name:`), which the header consumes before the byline. */
const ATTRIBUTE_ENTRY_LINE_RE = /^:!?[\p{L}\p{N}_][\p{L}\p{N}_-]*!?:(?:[ \t]|$)/u;

/** The longest line read when judging an author line; an author line has no length limit of its own. */
const MAX_AUTHOR_LINE_SCAN = 100_000;

/**
 * Reports whether the current line is the document's implicit AUTHOR line, by Asciidoctor's rule: the
 * line under the title is the author line whatever it says (a sentence, `* item`, a fence), unless it
 * is blank, an attribute entry or a comment line, which the header consumes first. Asciidoctor splits
 * it into names and never renders it as text.
 *
 * Position is NOT checked here: an author line is only special immediately under the document title,
 * and that context is enforced by the caller. A preprocessor directive is the caller's to exclude.
 *
 * @param input - The look-ahead view over the input (cursor on the first char of the line).
 * @returns `true` when the line is the author line.
 */
export function isAuthorLine(input: PeekInput): boolean {
  const line = peekLine(input, MAX_AUTHOR_LINE_SCAN);
  if (line === null || line.trim() === '') return false;
  if (line.startsWith('//')) return false;
  return !ATTRIBUTE_ENTRY_LINE_RE.test(line);
}

/**
 * Reports whether the current line qualifies as an AsciiDoc REVISION line.
 *
 * As with {@link isAuthorLine}, the header position (immediately under an author line) is the
 * caller's responsibility; this only judges the text, via {@link isRevisionLineText}.
 *
 * @param input - The look-ahead view over the input (cursor on the first char of the line).
 * @returns `true` when the line's text is a well-formed revision line.
 */
export function isRevisionLine(input: PeekInput): boolean {
  const line = peekLine(input, MAX_BYLINE_LENGTH);
  return line !== null && isRevisionLineText(line);
}

/**
 * Reports whether `string_` appears in the input starting `offset` positions ahead of the cursor.
 *
 * @param input - The look-ahead view over the input.
 * @param string_ - The literal text to match.
 * @param offset - The position at which matching begins.
 * @returns `true` when the literal matches at that position.
 */
export function peekString(input: PeekInput, string_: string, offset = 0): boolean {
  for (let index = 0; index < string_.length; index++) {
    if (input.peek(offset + index) !== string_.codePointAt(index)) return false;
  }
  return true;
}

/**
 * Reports whether `code` is an ASCII letter or digit.
 *
 * @param code - The char code to classify.
 * @returns `true` for `A`-`Z`, `a`-`z`, and `0`-`9`.
 */
export function isAlphaNumber(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || (code >= 48 && code <= 57);
}

/**
 * Reports whether `code` is whitespace, a line end, or out-of-range (`-1`). Used by the
 * constrained inline-mark boundary rules: a constrained mark must abut such a boundary on the
 * "outer" side (start/end of line or whitespace).
 *
 * @param code - The char code to classify.
 * @returns `true` for space, tab, newline, or end-of-input.
 */
export function isSpaceOrEdge(code: number): boolean {
  return code === SPACE || code === TAB || code === NEWLINE || code === -1;
}

/**
 * The chars no constrained mark opens after: `;`, `:`, `}`, and `<`, `>`, `&`, which Asciidoctor
 * escapes to entities ending in `;` before it reads the marks.
 */
const CLOSED_BEFORE = new Set([...';:}<>&'].map((char) => char.codePointAt(0)));

/** The chars a constrained code span neither opens after nor closes before, besides those. */
const CLOSED_BEFORE_CODE = new Set([...'"\'`'].map((char) => char.codePointAt(0)));

/**
 * Reports whether the char `before` an opening constrained inline mark satisfies Asciidoctor's
 * pre-boundary: a line start, or any char but a word char (a letter of any script, a digit, `_`),
 * `;`, `:`, `}`, `<`, `>`, `&` or the same mark. A code span does not open after `"`, `'` or a
 * backtick either. So an in-word mark like the `*` in `a*b*c` is rejected, while `x)*b*` opens.
 *
 * @param before - The char code immediately before the opening mark (`-1` at line start).
 * @param mark - The mark's char code, when known.
 * @returns `true` when the position may open a constrained mark.
 */
export function isConstrainedOpenBoundary(before: number, mark?: number): boolean {
  if (before === -1 || before === NEWLINE) return true;
  if (before === mark || CLOSED_BEFORE.has(before)) return false;
  if (mark === BACKTICK && CLOSED_BEFORE_CODE.has(before)) return false;
  return !/[\p{L}\p{N}\p{M}_]/u.test(String.fromCodePoint(before));
}

/**
 * Reports whether `code` is alphanumeric, a dash, or an underscore (the identifier char set).
 *
 * @param code - The char code to classify.
 * @returns `true` for alphanumerics plus `-` and `_`.
 */
export function isAlphaNumberOrDash(code: number): boolean {
  return isAlphaNumber(code) || code === 45 || code === 95;
}

/** The outcome of scanning an inline mark: how many chars the span spans, and which form it is. */
export interface InlineMarkSpan {
  /** Total characters to consume for the span (open mark + body + close mark). */
  length: number;
  /** True for the unconstrained `**`/`__`/double-backtick form (matches anywhere). */
  unconstrained: boolean;
}

/**
 * Where earlier scans of the same parse found (or failed to find) a closer, so a line of unclosed marks
 * is scanned once rather than once per mark. A closer's validity depends only on the text around it,
 * never on which opener the scan began at, so a later opener inside a scanned range has the same answer.
 */
export class SpanScanMemo {
  private readonly ranges = new Map<string, { from: number; end: number; found: boolean }>();

  /**
   * The remembered outcome of scanning for `key` from absolute position `from`.
   *
   * @param key - The kind of closer scanned for.
   * @param from - The absolute position the scan starts at.
   * @returns The closer's absolute position, `null` for none, or `undefined` when not yet known.
   */
  lookup(key: string, from: number): number | null | undefined {
    const range = this.ranges.get(key);
    if (range === undefined || from < range.from || from > range.end) return undefined;
    return range.found ? range.end : null;
  }

  /**
   * Remembers a scan's outcome.
   *
   * @param key - The kind of closer scanned for.
   * @param from - The absolute position the scan started at.
   * @param end - The closer's absolute position, or where the scan stopped without one.
   * @param found - Whether a closer was found at `end`.
   */
  remember(key: string, from: number, end: number, found: boolean): void {
    this.ranges.set(key, { from, end, found });
  }
}

/** The labels that open an admonition paragraph. */

/** Read the line starting at `offset`, without its newline. */
function lineAt(input: PeekInput, offset: number): string {
  let text = '';
  for (let at = offset; input.peek(at) !== NEWLINE && input.peek(at) !== -1; at++) text += String.fromCodePoint(input.peek(at));
  return text;
}

/** Whether a line holds a description-list separator (`::`, `:::`, `::::` or `;;` before a space or its end). */
function holdsDescriptionSeparator(line: string): boolean {
  for (const separator of ['::', ';;']) {
    let at = line.indexOf(separator);
    while (at > 0) {
      let after = at + separator.length;
      while (separator === '::' && line[after] === ':') after++;
      if (after === line.length || line[after] === ' ' || line[after] === '\t') return true;
      at = line.indexOf(separator, after);
    }
  }
  return false;
}

/**
 * Whether the line at `offset` is a block attribute line or a block anchor: metadata for the block below,
 * which ends a paragraph above it with no blank line between, as Asciidoctor reads a paragraph.
 *
 * @param input - The look-ahead view over the input.
 * @param offset - The first char of the line.
 * @returns `true` when the line holds the next block's attributes.
 */
export function startsBlockAttributesAt(input: PeekInput, offset: number): boolean {
  if (input.peek(offset) !== LBRACK) return false;
  const line = { peek: (at: number): number => input.peek(offset + at) };
  return isBlockAnchorLine(line) || isBlockAttributeLine(line);
}

/**
 * Whether inline markup may continue from the end of one line onto the line at `offset`.
 *
 * Asciidoctor substitutes a paragraph's lines as one text, so a span opened on one line closes on a
 * later one, until a blank line or a line that ends the paragraph (a delimiter, a block attribute line,
 * the next list item). Lines that might start a block in some context are refused too: a span that
 * wrongly stops renders as plain text, one that wrongly continues swallows a block.
 *
 * @param input - The look-ahead view over the input.
 * @param offset - The first char of the next line.
 * @returns `true` when the next line continues the same text.
 */
export function continuesInline(input: PeekInput, offset: number): boolean {
  const first = input.peek(offset);
  if (first === NEWLINE || first === -1 || first === SPACE || first === TAB) return false;
  if (startsDelimitedBlock(input, offset) || startsListMarker(input, offset)) return false;
  // Block attributes, callouts, comments and continuations. A title, an attribute entry, an admonition label
  // or a `|` under a paragraph's or a list item's line is its text, so a span runs on over it; in a table
  // the cell separator ends the span instead.
  if (startsBlockAttributesAt(input, offset) || startsCalloutMarker(input, offset)) return false;
  if (first === SLASH && input.peek(offset + 1) === SLASH) return false;
  if (first === PLUS && endsLine(input, offset + 1)) return false;
  const line = lineAt(input, offset);
  if (/^[a-z]+::\S*\[/.test(line)) return false; // a block macro or a preprocessor directive
  return !holdsDescriptionSeparator(line);
}

/**
 * Whether the line holding the cursor may continue onto the next one: a section, a block title and an
 * attribute entry are a line each, so a span on them ends with the line.
 *
 * @param input - The look-ahead view over the input.
 * @param position - The cursor's absolute position, when known.
 * @returns `true` when the cursor's line belongs to wrappable text.
 */
function lineWraps(input: PeekInput, position = 0): boolean {
  let back = 0;
  while (input.peek(back - 1) !== NEWLINE && input.peek(back - 1) !== -1) back--;
  // The input starts past the document's start: it is the text of a span, which wraps wherever it does.
  if (input.peek(back - 1) === -1 && position + back > 0) return true;
  const first = input.peek(back);
  if (first === EQUALS || first === COLON || first === LBRACK) return false;
  // A two-line section title is one line: its underline follows.
  if (setextTitleLevel({ peek: (offset: number): number => input.peek(back + offset) }) !== null) return false;
  return !(first === DOT && input.peek(back + 1) !== SPACE && input.peek(back + 1) !== DOT);
}

/** An attribute entry, `:name: value` or either way to unset one. */
const ATTRIBUTE_ENTRY_RE = /^:!?[\p{L}\p{N}_][\p{L}\p{N}_-]*!?:(?:\s|$)/u;

/**
 * Whether the line at `offset` is an attribute entry.
 *
 * @param input - The look-ahead view over the input.
 * @param offset - The first char of the line.
 * @returns `true` for `:name: value`, `:name!:` or `:!name:`.
 */
export function isAttributeEntryLine(input: PeekInput, offset: number): boolean {
  return input.peek(offset) === COLON && ATTRIBUTE_ENTRY_RE.test(lineAt(input, offset));
}

/** A block title, an attribute entry, an admonition label, a Markdown quote, or a thematic or page break. */
const ENDS_TERM_LINE_TEXT_RE = /^(?:> |'{3,}[ \t]*$|<{3,}[ \t]*$|([-*_])( *)\1\2\1[ \t]*$|\.[^\s.[]|:!?[\p{L}\p{N}_][\p{L}\p{N}_-]*!?:(?:\s|$)|(?:NOTE|TIP|WARNING|IMPORTANT|CAUTION): )/u;

/**
 * Whether the line at `offset` ends a definition written on its term's line, when it comes right below:
 * there Asciidoctor still looks for a title, an attribute entry, an admonition, a quote or a break.
 *
 * @param input - The look-ahead view over the input.
 * @param offset - The first char of the line.
 * @returns `true` for such a line.
 */
export function endsTermLineText(input: PeekInput, offset: number): boolean {
  return ENDS_TERM_LINE_TEXT_RE.test(lineAt(input, offset));
}

/**
 * The kind of list the item starting on the line at `offset` belongs to: items of one list share it, as
 * Asciidoctor resolves their markers (`**`, `-`, `..`, `1.` for any number, `a.`, `I)`, `<1>`, `::`…).
 *
 * @param input - The look-ahead view over the input.
 * @param offset - The first char of the line; the marker may be indented.
 * @returns The kind, or `null` when the line starts no list item.
 */
export function listMarkerKey(input: PeekInput, offset: number): string | null {
  if (startsCalloutMarker(input, offset)) return '<1>';
  let at = offset;
  while (isSpaceOrTab(input.peek(at))) at++;
  const code = input.peek(at);
  if (startsListMarker(input, at)) {
    if (code >= 48 && code <= 57) return '1.';
    if (code === STAR || code === DOT || code === DASH) {
      let end = at;
      while (input.peek(end) === code) end++;
      return String.fromCodePoint(code).repeat(end - at);
    }
    const isUpper = code <= 90;
    if (input.peek(at + 1) === DOT) return isUpper ? 'A.' : 'a.';
    return isUpper ? 'I)' : 'i)';
  }
  const line: PeekInput = { peek: (ahead) => input.peek(offset + ahead) };
  const term = findDescriptionTerm(line);
  if (term === null) return null;
  let end = term.termLength;
  while (line.peek(end) === term.separator) end++;
  return String.fromCodePoint(term.separator).repeat(end - term.termLength);
}

/**
 * Whether the line at `offset` starts a callout list item: `<1> text` or `<.> text`.
 *
 * @param input - The look-ahead view over the input.
 * @param offset - The first char of the line.
 * @returns `true` for a callout marker.
 */
export function startsCalloutMarker(input: PeekInput, offset: number): boolean {
  if (input.peek(offset) !== LANGLE) return false;
  let close = offset + 1;
  while (input.peek(close) >= 48 && input.peek(close) <= 57) close++;
  if (close === offset + 1 && input.peek(close) === DOT) close++;
  return close > offset + 1 && input.peek(close) === 62 && (input.peek(close + 1) === SPACE || input.peek(close + 1) === TAB);
}

/**
 * Whether the line above the one at `offset` holds a description-list term and text after it.
 *
 * @param input - The look-ahead view over the input.
 * @param offset - The first char of a line.
 * @returns `true` right below a definition written on its term's line.
 */
export function isUnderTermText(input: PeekInput, offset: number): boolean {
  let start = offset;
  // Attribute entries and comment lines between are dropped, so the line below them is still right under the definition.
  do {
    if (input.peek(start - 1) !== NEWLINE) return false;
    start--;
    while (input.peek(start - 1) !== NEWLINE && input.peek(start - 1) !== -1) start--;
  } while (isAttributeEntryLine(input, start) || /^\/\/(?!\/)/.test(lineAt(input, start)));
  const term = findDescriptionTerm({ peek: (at: number): number => input.peek(start + at) });
  let marker = start;
  while (input.peek(marker) === SPACE || input.peek(marker) === TAB) marker++;
  if (term === null || startsListMarker(input, marker) || startsCalloutMarker(input, start)) return false;
  return lineAt(input, start + term.termLength).replace(/^[:;]+/, '').trim() !== '';
}

/**
 * Scan forward for a closer, crossing line ends only into the same paragraph's next line.
 *
 * @param input - The look-ahead view (cursor on the opener).
 * @param from - The offset the closer may start at.
 * @param closesAt - Whether a closer starts at an offset.
 * @param ends - Whether the text ends at an offset (a cell separator), with no closer.
 * @param position - The cursor's absolute position, when known.
 * @returns The closer's offset, or `null` when the text ends first.
 */
function findCloser(input: PeekInput, from: number, closesAt: (offset: number) => boolean,
  ends: (offset: number) => boolean, position?: number): { closer: number | null; end: number } {
  let wraps: boolean | undefined;
  for (let offset = from; ; offset++) {
    const code = input.peek(offset);
    if (code === -1 || ends(offset)) return { closer: null, end: offset };
    if (code === NEWLINE) {
      const isFirstLine = wraps === undefined;
      wraps ??= lineWraps(input, position);
      if (!wraps || !continuesInline(input, offset + 1) ||
          (isFirstLine && endsTermLineText(input, offset + 1) && isUnderTermText(input, offset + 1))) return { closer: null, end: offset };
      continue;
    }
    if (closesAt(offset)) return { closer: offset, end: offset };
  }
}

/**
 * {@link findCloser}, remembered in `memo` (when given) by absolute position.
 *
 * @param input - The look-ahead view (cursor on the opener).
 * @param from - The offset the closer may start at.
 * @param key - What is scanned for, naming the memo entry.
 * @param memo - The parse's memo and the cursor's absolute position, or `undefined` to scan afresh.
 * @param closesAt - Whether a closer starts at an offset.
 * @param ends - Whether the text ends at an offset.
 * @returns The closer's offset, or `null`.
 */
function rememberedCloser(input: PeekInput, from: number, key: string,
  memo: { memo: SpanScanMemo; position: number } | undefined,
  closesAt: (offset: number) => boolean, ends: (offset: number) => boolean): number | null {
  if (memo !== undefined) {
    const known = memo.memo.lookup(key, memo.position + from);
    if (known !== undefined) return known === null ? null : known - memo.position;
  }
  const { closer, end } = findCloser(input, from, closesAt, ends, memo?.position);
  memo?.memo.remember(key, memo.position + from, memo.position + end, closer !== null);
  return closer;
}

/**
 * An index term at the cursor, as Asciidoctor matches one: `((term))`, shown as its text, or
 * `(((primary, secondary)))`, hidden. The closing `))` is the first one no third `)` follows, and may
 * sit on a later line of the same paragraph.
 *
 * @param input - The look-ahead view (cursor on the first `(`).
 * @param stops - The open tables' cell separators, when the cursor sits in a table cell.
 * @param memo - The parse's scan memo and the cursor's absolute position.
 * @returns The term's length and whether it is hidden, or `null` when none starts here.
 */
export function indexTermAt(input: PeekInput, stops?: CellStops, memo?: { memo: SpanScanMemo; position: number }):
  { length: number; concealed: boolean } | null {
  if (input.peek(0) !== 40 || input.peek(1) !== 40) return null;
  const closer = rememberedCloser(input, 2, `((${stops ?? ''}`, memo,
    (offset) => input.peek(offset) === 41 && input.peek(offset + 1) === 41 && input.peek(offset + 2) !== 41,
    (offset) => endsCellAt(input, offset, stops));
  if (closer === null || closer <= 2) return null;
  return { length: closer + 2, concealed: input.peek(2) === 40 && input.peek(closer - 1) === 41 };
}

/** Inline macros whose target may be empty: `footnote:[…]`, `pass:[…]`, `stem:[…]` and the rest. */
const TARGETLESS_MACROS = new Set(['footnote', 'footnoteref', 'pass', 'stem', 'latexmath', 'asciimath', 'indexterm', 'indexterm2']);

/**
 * The macros Asciidoctor knows (URL schemes among them), whose text may close on a later line. An
 * extension's macro is matched on its own line only, and any other name is text.
 */
const MULTILINE_MACROS = new Set(['link', 'mailto', 'xref', 'image', 'icon', 'footnote', 'footnoteref', 'pass', 'stem',
  'latexmath', 'asciimath', 'indexterm', 'indexterm2', 'http', 'https', 'ftp', 'irc', 'file']);

/** The macros whose target may hold spaces (`image:my photo.png[]`, `menu:My File[Save]`). */
const SPACED_TARGET_MACROS = new Set(['image', 'icon', 'menu', 'xref']);

/** The math macros: their brackets hold a formula, read by the stem rules. */
const STEM_MACROS = new Set(['stem', 'latexmath', 'asciimath']);

/** A macro Asciidoctor matches with no boundary before its name, at the end of a run of letters. */
const GLUED_MACRO_RE = /(?:link|mailto|xref|image|icon|footnote|pass|stem|latexmath|asciimath|indexterm2?|kbd|btn)$/;

/** Longer than any macro name. */
const MAX_MACRO_NAME = 16;

/** The characters that end a word, as the grammar's `inlineWord` reads one. */
const ENDS_WORD = new Set([...'\n *\t_`#~^{<\\+[(&"\'.,;:!?)|'].map((char) => char.codePointAt(0)));

/**
 * The length of the word at the cursor that a cell separator ends, as in `Name¦Default`: a separator needs
 * no space before it, and the grammar's own word stops only at `|`.
 *
 * @param input - The look-ahead view (cursor on the word's first letter).
 * @param stops - The open tables' cell separators, when the cursor sits in a table cell.
 * @returns The length of the word before the separator, or `null` when none ends it.
 */
export function wordBeforeSeparator(input: PeekInput, stops: CellStops | undefined): number | null {
  if (stops === undefined) return null;
  let end = 0;
  while (input.peek(end) !== -1 && !ENDS_WORD.has(input.peek(end)) && !stops.includes(input.peek(end))) end++;
  return end > 0 && stops.includes(input.peek(end)) ? end : null;
}

/**
 * The length of the word at the cursor that a macro follows with nothing between them, as in
 * `claimfootnote:[Source]` or `詳細はlink:a[ここ]`: Asciidoctor matches these names anywhere in a word.
 *
 * @param input - The look-ahead view (cursor on the word's first letter).
 * @param stops - The open tables' cell separators, when the cursor sits in a table cell.
 * @param memo - The parse's scan memo and the cursor's absolute position.
 * @returns The length of the word before the macro's name, or `null` when none is glued to it.
 */
export function wordBeforeMacro(input: PeekInput, stops: CellStops | undefined,
  memo?: { memo: SpanScanMemo; position: number }): number | null {
  let end = 0;
  while (input.peek(end) !== -1 && !ENDS_WORD.has(input.peek(end))) end++;
  if (input.peek(end) !== COLON) return null;
  let tail = '';
  for (let offset = Math.max(0, end - MAX_MACRO_NAME); offset < end; offset++) tail += String.fromCodePoint(input.peek(offset));
  const name = GLUED_MACRO_RE.exec(tail)?.[0] ?? '';
  const length = end - name.length;
  if (name === '' || length === 0) return null;
  if (name === 'kbd' || name === 'btn') {
    return /^:\[[^\]]+\]/.test(lineAt(input, end)) ? length : null;
  }
  const view: PeekInput = { peek: (offset) => input.peek(length + offset) };
  const macro = inlineMacroAt(view, stops, memo === undefined ? undefined : { memo: memo.memo, position: memo.position + length });
  return macro === null ? null : length;
}

/** What kind of inline macro opens at the cursor, which picks its token. */
export type InlineMacroKind = 'footnote' | 'stem' | 'macro';

/** The passthroughs a link's target may be wrapped in, each with what closes it. */
const TARGET_PASSTHROUGHS: readonly (readonly [string, string])[] = [['+++', '+++'], ['++', '++'], ['$$', '$$'], ['pass:[', ']']];

/**
 * The length of the passthrough a link's target opens with (`link:++https://a.b/my file.pdf++[…]`): it holds
 * any text of its line, spaces and brackets included.
 *
 * @param input - The look-ahead view.
 * @param start - The offset the target starts at.
 * @param stops - The open tables' cell separators, when the cursor sits in a table cell.
 * @returns The length with its marks, or `0` when the target opens with none.
 */
function passedTargetLength(input: PeekInput, start: number, stops: CellStops | undefined): number {
  const startsAt = (offset: number, text: string): boolean =>
    [...text].every((char, index) => input.peek(offset + index) === char.codePointAt(0));
  const marks = TARGET_PASSTHROUGHS.find(([open]) => startsAt(start, open));
  if (marks === undefined) return 0;
  const [open, close] = marks;
  for (let offset = start + open.length; offset < start + 4000; offset++) {
    if (input.peek(offset) === NEWLINE || input.peek(offset) === -1 || endsCellAt(input, offset, stops)) return 0;
    if (offset > start + open.length && startsAt(offset, close)) return offset + close.length - start;
  }
  return 0;
}

/** The macros Asciidoctor renders before it looks for footnotes, so their brackets close none. */
const MACROS_IN_FOOTNOTES = [...MULTILINE_MACROS].filter((name) => !name.startsWith('footnote')).map((name) => `${name}:`);

/** Whether the text at `offset` is `text`. */
function startsWithAt(input: PeekInput, offset: number, text: string): boolean {
  for (let index = 0; index < text.length; index++) {
    if (input.peek(offset + index) !== text.codePointAt(index)) return false;
  }
  return true;
}

/**
 * The length of an inline passthrough at the cursor: `+++raw+++` (anything up to the closing triple),
 * else `++raw++` or `+raw+` by the bold rules, as Asciidoctor matches them.
 *
 * @param input - The look-ahead view, on the first `+`.
 * @param stops - The open tables' cell separators, when the cursor sits in a table cell.
 * @param memo - The parse's scan memo and the cursor's absolute position.
 * @param edge - The char outside the input, when it is text nested in a span.
 * @returns The passthrough's length, marks included, or `null`.
 */
export function passthroughLength(input: PeekInput, stops: CellStops | undefined, memo: { memo: SpanScanMemo; position: number },
  edge: number): number | null {
  if (input.peek(1) === PLUS && input.peek(2) === PLUS) {
    const length = triplePassthroughLength(input, stops, memo);
    if (length !== null) return length;
  }
  return scanInlineMark(input, PLUS, input.peek(-1), stops, memo, edge)?.length ?? null;
}

/**
 * The length of a cross-reference (`<<id,text [b]>>`) or an anchor (`[[id]]`) at the cursor, whose text may
 * hold brackets of its own.
 *
 * @param input - The look-ahead view (cursor on the first mark).
 * @param stops - The open tables' cell separators, when the cursor sits in a table cell.
 * @param memo - The parse's scan memo and the cursor's absolute position.
 * @returns The length, or 0 when the cursor is on neither.
 */
function bracketedLength(input: PeekInput, stops: CellStops | undefined, memo?: { memo: SpanScanMemo; position: number }): number {
  const mark = input.peek(0);
  if (input.peek(1) !== mark) return 0;
  const isReference = mark === LANGLE;
  const first = input.peek(2);
  if (first === -1 || !(isReference ? /[\p{L}\p{N}_#/.:{]/u : /[\p{L}_:]/u).test(String.fromCodePoint(first))) return 0;
  if (!isReference) {
    // An anchor's id ends at its `]]` or at the comma before its text.
    let end = 3;
    while (input.peek(end) !== -1 && /[\p{L}\p{N}_\-:.]/u.test(String.fromCodePoint(input.peek(end)))) end++;
    if (input.peek(end) !== COMMA) return input.peek(end) === RBRACK && input.peek(end + 1) === RBRACK ? end + 2 : 0;
  }
  const close = isReference ? 62 : RBRACK;
  const closer = rememberedCloser(input, 3, `${close}:pair${stops ?? ''}`, memo,
    (offset) => input.peek(offset) === close && input.peek(offset + 1) === close, (offset) => endsCellAt(input, offset, stops));
  return closer === null ? 0 : closer + 2;
}

/**
 * Tells the `]` that closes a footnote: the first no backslash escapes and no link, cross-reference, anchor,
 * passthrough or other macro in the footnote's text holds.
 *
 * @param input - The look-ahead view (cursor on the footnote's name).
 * @param stops - The open tables' cell separators, when the cursor sits in a table cell.
 * @param memo - The parse's scan memo and the cursor's absolute position.
 * @returns The test, called for each offset of the text in turn.
 */
function footnoteCloser(input: PeekInput, stops: CellStops | undefined,
  memo?: { memo: SpanScanMemo; position: number }): (at: number) => boolean {
  let macroEnd = 0;
  return (at) => {
    if (at < macroEnd) return false;
    const code = input.peek(at);
    if (code === RBRACK) return input.peek(at - 1) !== BACKSLASH;
    const ahead: PeekInput = { peek: (offset) => input.peek(at + offset) };
    if (code === PLUS && memo !== undefined) {
      macroEnd = at + (passthroughLength(ahead, stops, { memo: memo.memo, position: memo.position + at }, -1) ?? 0);
      return false;
    }
    if (code === LANGLE || code === LBRACK) {
      macroEnd = at + bracketedLength(ahead, stops, memo === undefined ? undefined : { memo: memo.memo, position: memo.position + at });
      return false;
    }
    if (MACROS_IN_FOOTNOTES.some((name) => startsWithAt(input, at, name))) {
      const macro = inlineMacroAt(ahead, stops,
        memo === undefined ? undefined : { memo: memo.memo, position: memo.position + at });
      if (macro !== null) macroEnd = at + macro.length;
    }
    return false;
  };
}

/**
 * An inline macro at the cursor, `name:target[text]`, as Asciidoctor matches one: its text runs to the
 * first `]` no backslash escapes, which may sit on a later line of the same paragraph. The keyboard and
 * button macros stay on their line, as Asciidoctor reads them, and are left to the grammar.
 *
 * @param input - The look-ahead view (cursor on the macro name's first letter).
 * @param stops - The open tables' cell separators, when the cursor sits in a table cell.
 * @param memo - The parse's scan memo and the cursor's absolute position.
 * @returns The macro's length and kind, or `null` when none opens here.
 */
export function inlineMacroAt(input: PeekInput, stops: CellStops | undefined,
  memo?: { memo: SpanScanMemo; position: number }): { length: number; kind: InlineMacroKind } | null {
  const first = input.peek(0) | 32; // lower-cased
  if (first < 97 || first > 122 || input.peek(-1) === BACKSLASH) return null;
  let name = '';
  let offset = 0;
  while (offset < 64 && (isAlphaNumberOrDash(input.peek(offset)) || input.peek(offset) === UNDERSCORE)) {
    name += String.fromCodePoint(input.peek(offset));
    offset++;
  }
  if (input.peek(offset) !== COLON || input.peek(offset + 1) === COLON) return null;
  offset++;
  const targetStart = offset;
  if (input.peek(offset) !== LBRACK) {
    // A target: never opening with a colon or a space, running up to the `[`, with no space in it but
    // for the macros that name a file or a title, where one may not stand before the `[`.
    if (input.peek(offset) === COLON || isSpaceOrEdge(input.peek(offset))) return null;
    const allowsSpaces = SPACED_TARGET_MACROS.has(name);
    if (name === 'link') offset += passedTargetLength(input, offset, stops);
    while (offset < 4000 && input.peek(offset) !== LBRACK && !endsCellAt(input, offset, stops) &&
        (!isSpaceOrEdge(input.peek(offset)) || (allowsSpaces && isSpaceOrTab(input.peek(offset))))) offset++;
    if (input.peek(offset) !== LBRACK || (name !== 'xref' && isSpaceOrTab(input.peek(offset - 1)))) return null;
  }
  const targetless = offset === targetStart;
  const kind: InlineMacroKind = name === 'footnote' || name === 'footnoteref'
    ? 'footnote'
    : (STEM_MACROS.has(name) ? 'stem' : 'macro');
  // A footnote's target is its id; a math macro's names its substitutions.
  if (targetless ? !TARGETLESS_MACROS.has(name) : name === 'pass' || name === 'indexterm' || name === 'indexterm2') return null;
  const open = offset + 1;
  if (!MULTILINE_MACROS.has(name)) {
    let at = open;
    while (!(input.peek(at) === RBRACK && input.peek(at - 1) !== BACKSLASH)) {
      if (input.peek(at) === NEWLINE || input.peek(at) === -1 || endsCellAt(input, at, stops)) return null;
      at++;
    }
    return { length: at + 1, kind };
  }
  const closer = rememberedCloser(input, open, `${kind === 'footnote' ? 'footnote' : 'macro'}]${stops ?? ''}`, memo,
    kind === 'footnote' ? footnoteCloser(input, stops, memo)
      : (at): boolean => input.peek(at) === RBRACK && input.peek(at - 1) !== BACKSLASH,
    (at) => endsCellAt(input, at, stops));
  if (closer === null || (kind === 'stem' && closer === open)) return null;
  return { length: closer + 1, kind };
}

/**
 * The length of a `+++raw+++` passthrough at the cursor, its marks included: anything up to the next
 * `+++`, which may sit on a later line of the same paragraph, as for the other spans.
 *
 * @param input - The look-ahead view (cursor on the first `+`).
 * @param stops - The open tables' cell separators, when the cursor sits in a table cell.
 * @param memo - The parse's scan memo and the cursor's absolute position.
 * @returns The length, or `null` when no `+++` closes it or nothing is inside.
 */
export function triplePassthroughLength(input: PeekInput, stops: CellStops | undefined,
  memo?: { memo: SpanScanMemo; position: number }): number | null {
  const closer = rememberedCloser(input, 3, `+++${stops ?? ''}`, memo,
    (offset) => input.peek(offset) === PLUS && input.peek(offset + 1) === PLUS && input.peek(offset + 2) === PLUS,
    (offset) => endsCellAt(input, offset, stops));
  return closer !== null && closer > 3 ? closer + 3 : null;
}

/** Whether the text of a doubled-mark span, up to `end`, opens a single mark it does not close. */
function opensInnerMark(input: PeekInput, mark: number, end: number): boolean {
  let isOpen = false;
  for (let offset = 2; offset < end; offset++) {
    if (input.peek(offset) !== mark || input.peek(offset - 1) === mark || input.peek(offset + 1) === mark) continue;
    isOpen = !isOpen && isConstrainedOpenBoundary(input.peek(offset - 1), mark) && !isSpaceOrEdge(input.peek(offset + 1));
  }
  return isOpen;
}

/**
 * Scan an inline emphasis span (`*bold*`/`_italic_`/`` `mono` ``) starting at the current cursor,
 * applying AsciiDoc's constrained/unconstrained boundary rules so an in-word mark (`a*b*c`,
 * `2*3*4`) never forms a span. `mark` is the delimiter char code (`*`, `_`, or backtick). The
 * cursor is assumed to sit ON the first mark char; `before` is the char immediately preceding it.
 *
 * Unconstrained form: a doubled mark (`**…**`) — matches even mid-word; the body is any non-empty
 * run that ends at the next doubled mark.
 *
 * Constrained form: a single mark — only forms when (a) the opener abuts a pre-boundary
 * (start/whitespace/punctuation, see {@link isConstrainedOpenBoundary}), (b) the char after the
 * opener is not whitespace/newline, (c) a closing single mark follows whose preceding char is not
 * whitespace, and (d) the char after the closer is a boundary (whitespace/line-end or non-word
 * punctuation). Erring toward NO false highlights, anything that does not satisfy every clause
 * returns `null` so the lone mark falls through to plain text.
 *
 * Either closer may sit on a later line of the same paragraph (see {@link continuesInline}).
 *
 * @param input - The look-ahead view over the input (cursor on the first mark char).
 * @param mark - The delimiter char code.
 * @param before - The char code immediately before the cursor (`-1` at line start).
 * @param stops - The open tables' cell separators, when the mark sits in a table cell: an unescaped one ends the
 *   cell, so no span crosses it.
 * @param memo - The parse's scan memo and the cursor's absolute position, so a run of unclosed marks
 *   costs one scan, not one per mark.
 * @param edge - The char standing outside the input, when it is text nested in another span.
 * @returns The {@link InlineMarkSpan} to consume, or `null` when no valid span forms here.
 */
export function scanInlineMark(input: PeekInput, mark: number, before: number, stops?: CellStops,
  memo?: { memo: SpanScanMemo; position: number }, edge = -1): InlineMarkSpan | null {
  const endsCell = (offset: number): boolean => endsCellAt(input, offset, stops);
  // ── Unconstrained `XX…XX` (doubled mark) — matches anywhere, including mid-word. ──
  if (input.peek(1) === mark) {
    const closer = rememberedCloser(input, 2, `${mark}:2${stops ?? ''}`, memo,
      (offset) => input.peek(offset) === mark && input.peek(offset + 1) === mark, endsCell);
    if (closer === null || closer <= 2) return null;
    // Of three marks in a row the first closes a single mark opened inside (`**see *that***`).
    const closesInner = input.peek(closer + 2) === mark && input.peek(closer + 3) !== mark && opensInnerMark(input, mark, closer);
    return { length: closer + (closesInner ? 3 : 2), unconstrained: true };
  }

  // ── Constrained single mark — strict boundary rules. ──
  if (!isConstrainedOpenBoundary(before === -1 ? edge : before, mark)) return null;
  const afterOpen = input.peek(1);
  if (isSpaceOrEdge(afterOpen) || afterOpen === mark) return null; // no space/empty after opener
  // The closer must not abut whitespace on its inner side and must be followed by a boundary
  // (whitespace, line-end, or non-word punctuation — never a word char, which would make it an
  // in-word mark). A run of marks is read in pairs, which are no closer: only the last mark of an
  // odd-length run can close.
  const closer = rememberedCloser(input, 1, `${mark}:1${stops ?? ''}`, memo, (offset) => {
    if (input.peek(offset) !== mark || input.peek(offset + 1) === mark) return false;
    let run = 1;
    while (input.peek(offset - run) === mark) run++;
    if (run % 2 === 0) return false;
    const beforeClose = input.peek(offset - 1);
    const next = input.peek(offset + 1);
    const afterClose = next === -1 ? edge : next;
    return beforeClose !== SPACE && beforeClose !== TAB && beforeClose !== NEWLINE &&
      (isSpaceOrEdge(afterClose) || isConstrainedCloseBoundary(afterClose, mark));
  }, endsCell);
  return closer === null ? null : { length: closer + 1, unconstrained: false };
}

/**
 * Scan a subscript `~text~` or superscript `^text^` at the cursor: Asciidoctor's `\S+?` between the
 * marks, so the run may sit inside a word (`H~2~O`) but holds no space and stays on its line.
 *
 * @param input - The look-ahead view (cursor on the opening mark).
 * @param mark - The mark's char code.
 * @param stops - The open tables' cell separators, when the cursor sits in a table cell.
 * @returns The span's length, marks included, or `null` when no closing mark follows.
 */
export function scanScriptMark(input: PeekInput, mark: number, stops?: CellStops): number | null {
  for (let offset = 1; ; offset++) {
    const code = input.peek(offset);
    if (code === mark) return offset > 1 ? offset + 1 : null;
    if (code === -1 || code === NEWLINE || code === SPACE || code === TAB || endsCellAt(input, offset, stops)) return null;
  }
}

/**
 * Scan a cross-reference `<<target>>` / `<<target,label>>` at the cursor: it forms only when its `>>`
 * follows within the same paragraph, so a stray `<<` (a shift, `1<<4`) is plain text instead of an xref
 * running on through the following blocks.
 *
 * @param input - The look-ahead view (cursor on the first `<`).
 * @param stops - The open tables' cell separators, when the cursor sits in a table cell.
 * @param memo - The parse's scan memo and the cursor's absolute position.
 * @returns Whether a cross-reference opens here.
 */
export function opensCrossReference(input: PeekInput, stops?: CellStops, memo?: { memo: SpanScanMemo; position: number }): boolean {
  if (input.peek(0) !== LANGLE || input.peek(1) !== LANGLE) return false;
  const first = input.peek(2);
  if (first === SPACE || first === TAB || first === NEWLINE || first === -1 || first === LANGLE || first === 62) return false;
  const endsCell = (offset: number): boolean => endsCellAt(input, offset, stops);
  return rememberedCloser(input, 3, `xref${stops ?? ''}`, memo,
    (offset) => input.peek(offset) === 62 && input.peek(offset + 1) === 62, endsCell) !== null;
}

/**
 * Reports whether the char AFTER a constrained closing mark is a valid post-boundary — any char but a
 * word char (a letter of any script, a digit, `_`), so a mark embedded in a word (`a*b*c`, `*b*é`) never
 * closes a span. A code span does not close before `"`, `'` or a backtick either, as in Asciidoctor.
 *
 * @param after - The char code after the closing mark.
 * @param mark - The mark's char code.
 * @returns `true` when the mark may close there.
 */
function isConstrainedCloseBoundary(after: number, mark: number): boolean {
  if (mark === BACKTICK && CLOSED_BEFORE_CODE.has(after)) return false;
  return after < 0 || !/[\p{L}\p{N}\p{M}_]/u.test(String.fromCodePoint(after));
}
