/**
 * Character-range utilities shared across the extraction engine: the match→range helper, the
 * verbatim/comment region scanner, and the point-in-ranges test. Extraction skips matches that start
 * inside a verbatim range so code samples documenting AsciiDoc do not produce false references,
 * anchors, or attribute definitions. The single copy shared by the server (@asciidocollab/domain) and the editor (apps/web).
 */
import { VERBATIM_FENCE_RE, BOUNDARY_CONSTRUCT_RE, BLOCK_ATTRIBUTES_RE, FENCED_CODE_RE, isListItemLine } from './grammar';
import { setextTitleLevel } from './headings';
import { keepsBlockAttributes, PARAGRAPH_STYLES, STYLE_RE } from './list-scope';

/** The fence of a block that holds other blocks, or of a table. */
const COMPOUND_FENCE_RE = /^(={4,}|\*{4,}|_{4,}|--|[|,:!]===)[ \t]*$/;

/** A section title written with its own marker, which no underline turns into another. */
const MARKED_TITLE_RE = /^(?:={1,6}|#{1,6})[ \t]+\S/;

/** The title of a document, which a header may follow. */
const DOCUMENT_TITLE_RE = /^[=#][ \t]+\S/;

/** The title of a section, under which another block starts. */
const SECTION_TITLE_RE = /^(?:={2,6}|#{2,6})[ \t]+\S/;

/** A half-open character span `[from, to)` within a document. */
export interface TextSpan {
  /** Start offset, inclusive. */
  from: number;
  /** End offset, exclusive. */
  to: number;
}

/** The character range a regex match occupies (`from` inclusive, `to` exclusive). */
export function rangeOf(match: RegExpMatchArray): TextSpan {
  const from = match.index ?? 0;
  return { from, to: from + match[0].length };
}

/** Whether `pos` falls inside any of the (ascending, non-overlapping) ranges. */
export function isInRanges(pos: number, ranges: readonly TextSpan[]): boolean {
  return ranges.some((range) => pos >= range.from && pos < range.to);
}

/** The style that makes an open block a comment. */
const COMMENT_STYLE = 'comment';

/** Whether a line is an attribute line that styles the block below it as a comment. */
export function isCommentStyle(line: string): boolean {
  return BLOCK_ATTRIBUTES_RE.test(line) && STYLE_RE.exec(line)?.[1] === COMMENT_STYLE;
}

/** The fence of an open block. */
const OPEN_BLOCK_FENCE = '--';

/**
 * Follows a document line by line and tells the lines in a listing, literal, passthrough or comment block.
 */
export class VerbatimScope {
  /** The line that closes the block the next line stands in, or `null` outside every one. */
  private closing: string | null = null;
  /** The line before, when it stood where a block may start (so it may be a two-line title's text). */
  private blockStartLine: string | null = null;
  private atBlockStart = true;
  /** The fences of the open compound blocks and tables. No section stands in one, so no two-line title. */
  private enclosing: readonly string[] = [];
  /** A list goes on past blank lines, so its next item is no title either. */
  private inList = false;
  /** The style an attribute line above gives the next block. */
  private style: string | undefined;
  /** Under a document title, up to a blank line, where an attribute line may be the author. */
  private inHeader = false;
  /** In a paragraph its style shows as it is, up to a blank line: an attribute line there is text. */
  private isShown = false;

  /**
   * A follower of its own that starts where this one is.
   *
   * @returns A follower whose reading leaves this one where it is.
   */
  copy(): VerbatimScope {
    return Object.assign(new VerbatimScope(), this);
  }

  /**
   * Whether the next line stands in a block.
   *
   * @returns `true` between the fences of a listing, literal, passthrough or comment block.
   */
  isOpen(): boolean {
    return this.closing !== null;
  }

  /**
   * Whether the next line stands in a comment block, where the preprocessor reads no directive.
   *
   * @returns `true` between the fences of one.
   */
  isInComment(): boolean {
    return this.closing === OPEN_BLOCK_FENCE || this.closing?.startsWith('/') === true;
  }

  /**
   * The blocks open at the next line, to compare two followers by.
   *
   * @returns A text that is the same where the fences below open and close the same blocks.
   */
  openBlocks(): string {
    return [this.closing, this.style === COMMENT_STYLE, ...this.enclosing].join(' ');
  }

  /**
   * Everything the lines below are read by, to compare two followers by.
   *
   * @returns A text that is the same where every line below stands the same.
   */
  standing(): string {
    return JSON.stringify([this.openBlocks(), this.blockStartLine, this.atBlockStart, this.inList, this.style, this.inHeader, this.isShown]);
  }

  /**
   * Takes in the closing fence of a block around the open one, which ends that one too.
   *
   * @param around - The fence.
   */
  endBlock(around: string): void {
    this.closing = null;
    this.enclosing = this.enclosing.slice(0, Math.max(0, this.enclosing.lastIndexOf(around)));
  }

  /**
   * Takes the next line in.
   *
   * @param line - The line, without its newline.
   * @returns Whether it is in a block, the fences included, or is a comment line.
   */
  read(line: string): boolean {
    if (this.closing !== null) {
      // A verbatim block ends only on a fence equal to the one that opened it.
      if (line.trimEnd() === this.closing) this.closing = null;
      return true;
    }
    const titleLine = this.blockStartLine;
    const blank = line.trim() === '';
    const isItem = isListItemLine(line);
    const mayBeTitle = this.enclosing.length === 0 && !(this.inList && isItem) && !MARKED_TITLE_RE.test(line);
    this.blockStartLine = this.atBlockStart && !blank && mayBeTitle ? line : null;
    if (!blank && (isItem || this.atBlockStart)) this.inList = isItem;
    this.inHeader = !blank && (this.inHeader || DOCUMENT_TITLE_RE.test(line));
    this.atBlockStart = blank ||
      (this.atBlockStart && (BOUNDARY_CONSTRUCT_RE.test(line.trim()) || SECTION_TITLE_RE.test(line))) || (!this.inList && BLOCK_ATTRIBUTES_RE.test(line));
    const { style } = this;
    // Right under a list item, an attribute line is text of the item.
    if (BLOCK_ATTRIBUTES_RE.test(line)) this.style = this.atBlockStart && !this.inHeader && !this.isShown ? STYLE_RE.exec(line)?.[1] ?? style : undefined;
    else if (!blank && !keepsBlockAttributes(line)) this.style = undefined;
    const isStyledText = style !== undefined && PARAGRAPH_STYLES.has(style) && !keepsBlockAttributes(line);
    this.isShown = !blank && (this.isShown || isStyledText);
    // Match the RAW line (not trimmed): fences and `//` comments are only recognized at column 0.
    // The underline of a two-line section title is no fence.
    const titleLevel = titleLine === null ? null : setextTitleLevel(titleLine, line);
    if (titleLevel !== null) {
      this.inHeader = titleLevel === 0;
      this.blockStartLine = null;
      this.atBlockStart = true;
      return false;
    }
    // Markdown fenced code opens on ``` with a language or none, and closes on a bare ```.
    const fence = VERBATIM_FENCE_RE.exec(line)?.[1] ?? (FENCED_CODE_RE.test(line) ? '```' : null);
    const compound = COMPOUND_FENCE_RE.exec(line)?.[1];
    // In another block, whose lines Asciidoctor reads first, the directives in a comment count, so there an open
    // block is followed as any other.
    const isCommentBlock = compound === OPEN_BLOCK_FENCE && style === COMMENT_STYLE && this.enclosing.length === 0;
    if (fence !== null || isCommentBlock) {
      this.closing = fence ?? OPEN_BLOCK_FENCE;
      this.isShown = false;
      // The line below the block starts another, and the fence is no title for it to underline.
      this.blockStartLine = null;
      this.atBlockStart = true;
      return true;
    }
    if (compound !== undefined) {
      this.isShown = false;
      const opened = this.enclosing.lastIndexOf(compound);
      this.enclosing = opened === -1 ? [...this.enclosing, compound] : this.enclosing.slice(0, opened);
      this.atBlockStart = true;
      return false;
    }
    // `//` line comment at column 0 (a 4+ `////` fence was already handled as a block delimiter).
    return line.startsWith('//');
  }
}

/**
 * Character ranges of the document that are verbatim or comment regions — delimited listing/
 * literal/passthrough/comment blocks (their fences included) plus `//` line comments. Tokens
 * inside these are literal text, not real references/anchors, so extraction skips matches that
 * start within them (avoids false `unknown-xref` / `undefined-attribute` diagnostics on code
 * samples). An unterminated block extends to end of document, mirroring Asciidoctor. Every conditional
 * region counts, as nothing here says which the render reads.
 */
export function verbatimRanges(content: string): TextSpan[] {
  const ranges: TextSpan[] = [];
  const scope = new VerbatimScope();
  let cursor = 0;
  let open: number | null = null;
  for (const line of content.split('\n')) {
    const start = cursor;
    cursor += line.length + 1; // account for the consumed newline
    const isLiteral = scope.read(line);
    if (scope.isOpen()) {
      open ??= start;
    } else if (isLiteral) {
      ranges.push({ from: open ?? start, to: start + line.length });
      open = null;
    }
  }
  if (open !== null) ranges.push({ from: open, to: content.length });
  return ranges;
}

/**
 * The ranges of `content` where Asciidoctor's preprocessor reads no conditional directive: its comment
 * blocks (`////`, or an open block styled `[comment]`), which the reader skips whole. It still reads one inside a listing, literal or
 * passthrough block, before any block is parsed, though an attribute entry there is text.
 *
 * @param content - The file's full text.
 * @param verbatim - Its {@link verbatimRanges}, when the caller has them.
 * @returns The comment-block ranges, in document order.
 */
export function directivelessRanges(content: string, verbatim: readonly TextSpan[] = verbatimRanges(content)): TextSpan[] {
  return verbatim.filter((range) => {
    const lineEnd = content.indexOf('\n', range.from);
    return COMMENT_FENCE_RE.test(content.slice(range.from, lineEnd === -1 ? range.to : lineEnd));
  });
}

/** The first line of a comment block among the verbatim ranges: four or more slashes, or the fence of an open block. */
const COMMENT_FENCE_RE = /^(?:\/{4,}|--)[ \t]*$/;

/**
 * The inline macros whose content Asciidoctor may leave unsubstituted: the formulas and `pass:`, each
 * with an optional subs list (`pass:q[`). Group 1 = the macro name, group 2 = the subs.
 */
const LITERAL_MACRO_RE = /(stem|latexmath|asciimath|pass):([a-z]+(?:,[a-z]+)*)?\[/y;

/**
 * What a passthrough's subs leave live in it: attribute references, macros (`xref:`, `image:`) and `<<id>>`,
 * which Asciidoctor matches only once the special characters are escaped.
 */
type LiveMarkup = 'attributes' | 'macros' | 'shorthand';

/** An inline span no markup is read in, but for the kinds its `live` names. */
export interface LiteralSpan extends TextSpan {
  /** The kinds of markup the span's own subs still read. */
  live: readonly LiveMarkup[];
}

/** The markup a passthrough or formula with the subs list `list` reads. */
function liveUnder(list: string | undefined): LiveMarkup[] {
  const subs = new Set(list?.split(','));
  const has = (...names: string[]): boolean => names.some((name) => subs.has(name));
  const normal = has('n', 'normal');
  const macros = normal || has('m', 'macros');
  const live: LiveMarkup[] = [];
  if (normal || has('a', 'attributes')) live.push('attributes');
  if (macros) live.push('macros');
  if (normal || (macros && has('c', 'specialchars', 'specialcharacters'))) live.push('shorthand');
  return live;
}

/** The first letters of the macro names, so the pattern runs only where a macro can start. */
const MACRO_INITIALS = new Set(['s', 'l', 'a', 'p']);


// A heading, block title or bracketed line: a block of its own where a block may start (inside a paragraph,
// only a line Asciidoctor reads as block attributes is one).
const SINGLE_LINE_BLOCK_RE = /^(?:=+[ \t]+\S|\.[^\s.]|\[.*\][ \t]*$)/;

// A delimiter line, which ends a paragraph wherever it stands.
const DELIMITER_LINE_RE = /^(?:-{4,}|={4,}|\*{4,}|_{4,}|\+{4,}|\.{4,}|\/{4,}|--|[|,:!]===)[ \t]*$/;

/** The fence of a table, inside which every `|` starts a cell of its own. */
const TABLE_FENCE_RE = /^\|===[ \t]*$/;

/** A blank line: substitutions run per block, so no inline span reaches across one. */
const BLANK_LINE_RE = /\n[ \t]*\n/g;

/** Whether `char` is a word character in Asciidoctor's sense (letter, digit or `_`). */
function isWordChar(char: string | undefined): boolean {
  return char !== undefined && /[\p{L}\p{N}_]/u.test(char);
}

/** Whether `char` is whitespace (or absent, at the edge of the text). */
function isSpaceOrEdge(char: string | undefined): boolean {
  return char === undefined || /\s/.test(char);
}

/**
 * Inline spans whose content Asciidoctor substitutes nothing in, so a `{name}` or `<<id>>` inside is
 * formula or literal text: `stem:[…]`, `latexmath:[…]`, `asciimath:[…]` and `pass:[…]` (also with a subs
 * list that leaves out attributes, `pass:q[…]`), `$$…$$`, and the plus passthroughs `+++…+++`, `++…++`
 * and constrained `+…+` (which also covers the literal monospace idiom `` `+{date}+` ``). Treating such a brace group as a reference reported `{t}` in
 * `stem:[\bar{t}]` as an undefined attribute.
 *
 * Mirrors Asciidoctor's matching: a macro ends at its first unescaped `]` (so a formula may contain
 * `[`), a plus passthrough at the first closer of its kind (so it may contain `+`), each may wrap onto
 * the next line, and none reaches across a blank line, into the next list item, title, heading or table
 * cell, or into an excluded span. An escaped opener
 * (`\+…`) is plain text.
 *
 * A hand-written left-to-right scan rather than one regex: the bodies may contain their own opening
 * characters, which a regex can only allow with backtracking that is polynomial on a line of unclosed
 * openers. Each closer lookup here is precomputed, or is a forward search that only fails when no
 * later opener of its kind exists, so the scan stays linear.
 *
 * @param content - The document text.
 * @param excluded - Spans that are not inline text: verbatim blocks, whose `+` is code, and attribute
 *   entries, each a value of its own. Nothing opens or closes inside them.
 * @returns The literal spans, ascending and non-overlapping, each with the markup its subs still read.
 */
export function literalInlineSpans(content: string, excluded: readonly TextSpan[]): LiteralSpan[] {
  const ranges: LiteralSpan[] = [];
  const blanks = [...content.matchAll(BLANK_LINE_RE)].map((blank) => ({ from: blank.index, to: blank.index + blank[0].length }));
  const barriers = [...excluded, ...blanks, ...blockBoundaries(content, excluded)].toSorted((left, right) => left.from - right.from);
  let blockStart = 0;
  for (const barrier of barriers) {
    if (barrier.from > blockStart) scanBlock(content, blockStart, barrier.from, ranges);
    blockStart = Math.max(blockStart, barrier.to);
  }
  if (blockStart < content.length) scanBlock(content, blockStart, content.length, ranges);
  return ranges;
}

/**
 * The spans in which a `{name}` is literal text: {@link literalInlineSpans} without those that substitute
 * attributes.
 *
 * @param content - The document text.
 * @param excluded - Spans that are not inline text, as for {@link literalInlineSpans}.
 * @returns The spans, ascending and non-overlapping.
 */
export function literalInlineRanges(content: string, excluded: readonly TextSpan[]): TextSpan[] {
  return literalInlineSpans(content, excluded).filter((span) => !span.live.includes('attributes')).map(({ from, to }) => ({ from, to }));
}

/**
 * Zero-width boundaries between blocks that no blank line separates, following Asciidoctor: around a
 * delimiter line anywhere, and a block attribute line anywhere but in a list; around a heading or block
 * title, and before a list item, where a block may start; around the `+` that joins a block to an item; before each further item of a list; before each table cell. Lines inside
 * `excluded` (a listing showing `|===`, say) are code, not structure, and are passed over.
 */
function blockBoundaries(content: string, excluded: readonly TextSpan[]): TextSpan[] {
  const boundaries: TextSpan[] = [];
  const skipped = excluded.toSorted((left, right) => left.from - right.from);
  let skip = 0;
  let inTable = false;
  let blockStart = true; // a block may start on this line
  let inList = false; // the current block is a list, so a new item starts a block of its own
  let lineStart = 0;
  while (lineStart <= content.length) {
    const newline = content.indexOf('\n', lineStart);
    const lineEnd = newline === -1 ? content.length : newline;
    while (skip < skipped.length && skipped[skip].to <= lineStart) skip++;
    if (skip < skipped.length && skipped[skip].from <= lineStart) {
      blockStart = true; // a listing or an attribute entry ends where the next block may start
      inList = false;
      if (newline === -1) break;
      lineStart = newline + 1;
      continue;
    }
    const line = content.slice(lineStart, lineEnd);
    const around = (): void => {
      boundaries.push({ from: lineStart, to: lineStart }, { from: lineEnd, to: lineEnd });
    };
    if (line.trim() === '') {
      blockStart = true;
      inList = false;
    } else if (DELIMITER_LINE_RE.test(line)) {
      around();
      blockStart = true;
      inList = false;
    } else if (inList && line.trimEnd() === '+') {
      around(); // joins the next block to the item
      blockStart = true;
    } else if (isListItemLine(line) && (blockStart || inList)) {
      boundaries.push({ from: lineStart, to: lineStart });
      blockStart = false;
      inList = true;
    } else if ((blockStart && SINGLE_LINE_BLOCK_RE.test(line)) || (!inList && BLOCK_ATTRIBUTES_RE.test(line))) {
      around();
      blockStart = true;
      inList = false;
    } else {
      blockStart = false;
    }
    if (TABLE_FENCE_RE.test(line)) {
      inTable = !inTable;
    } else if (inTable) {
      for (let index = line.indexOf('|'); index !== -1; index = line.indexOf('|', index + 1)) {
        boundaries.push({ from: lineStart + index, to: lineStart + index });
      }
    }
    if (newline === -1) break;
    lineStart = newline + 1;
  }
  return boundaries;
}

/** Collect the literal spans of `content[from, to)`, one block of text, into `ranges`. */
function scanBlock(content: string, from: number, to: number, ranges: LiteralSpan[]): void {
  // nextBracket[i]: the first `]` at or after i not escaped by a backslash; nextPlus[i]: the first `+`
  // at or after i that can close a constrained `+…+` (not after whitespace, not before a word char).
  const length = to - from;
  const nextBracket = new Int32Array(length + 1).fill(-1);
  const nextPlus = new Int32Array(length + 1).fill(-1);
  for (let index = to - 1; index >= from; index--) {
    const at = index - from;
    nextBracket[at] = content[index] === ']' && content[index - 1] !== '\\' ? index : nextBracket[at + 1];
    const closesPlus = content[index] === '+' && !isSpaceOrEdge(content[index - 1]) &&
      !isWordChar(index + 1 < to ? content[index + 1] : undefined);
    nextPlus[at] = closesPlus ? index : nextPlus[at + 1];
  }
  const closerAfter = (table: Int32Array, position: number): number =>
    position >= to ? -1 : table[position - from];
  /**
   * The end of the plus (or `$$`) passthrough with delimiter `mark` opening at `index`, or -1. Like Asciidoctor,
   * it closes at the first later `mark`, even one followed by another `+`, which is left over as text.
   * A failed search means no later occurrence of `mark` exists in the block, so there is no later
   * opener to search again: the scan stays linear.
   */
  const plusCloser = (mark: string, index: number): number => {
    const close = content.indexOf(mark, index + mark.length);
    return close === -1 || close >= to ? -1 : close + mark.length;
  };

  /** The end of a constrained `+…+` opening at `index`, or -1 when it does not open or never closes. */
  const constrainedPlusEnd = (index: number): number => {
    const before = content[index - 1];
    const opens = (index === 0 || !(isWordChar(before) || before === ';' || before === ':')) &&
      !isSpaceOrEdge(index + 1 < to ? content[index + 1] : undefined);
    const close = opens ? closerAfter(nextPlus, index + 2) : -1;
    return close === -1 ? -1 : close + 1;
  };

  let index = from;
  while (index < to) {
    const escaped = content[index - 1] === '\\';
    LITERAL_MACRO_RE.lastIndex = index;
    const macro = escaped || !MACRO_INITIALS.has(content[index]) ? null : LITERAL_MACRO_RE.exec(content);
    if (macro !== null) {
      // A formula needs at least one character; Asciidoctor closes an empty `pass:[]` at once.
      const close = closerAfter(nextBracket, index + macro[0].length + (macro[1] === 'pass' ? 0 : 1));
      if (close !== -1) {
        ranges.push({ from: index, to: close + 1, live: liveUnder(macro[2]) });
        index = close + 1;
        continue;
      }
    }
    if (content.startsWith('$$', index) && !escaped) {
      const end = plusCloser('$$', index);
      if (end !== -1) {
        ranges.push({ from: index, to: end, live: [] });
        index = end;
        continue;
      }
      index += 2;
      continue;
    }
    if (content[index] === '+' && !escaped) {
      const mark = content.startsWith('+++', index) ? '+++' : (content.startsWith('++', index) ? '++' : '+');
      const end = mark === '+' ? constrainedPlusEnd(index) : plusCloser(mark, index);
      if (end !== -1) {
        ranges.push({ from: index, to: end, live: [] });
        index = end;
        continue;
      }
      index += mark.length;
      continue;
    }
    index++;
  }
}
