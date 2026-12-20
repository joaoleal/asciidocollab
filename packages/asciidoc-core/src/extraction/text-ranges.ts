/**
 * Character-range utilities shared across the extraction engine: the match→range helper, the
 * verbatim/comment region scanner, and the point-in-ranges test. Extraction skips matches that start
 * inside a verbatim range so code samples documenting AsciiDoc do not produce false references,
 * anchors, or attribute definitions. The single copy shared by the server (@asciidocollab/domain) and the editor (apps/web).
 */
import { VERBATIM_FENCE_RE } from './grammar';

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

/**
 * Character ranges of the document that are verbatim or comment regions — delimited listing/
 * literal/passthrough/comment blocks (their fences included) plus `//` line comments. Tokens
 * inside these are literal text, not real references/anchors, so extraction skips matches that
 * start within them (avoids false `unknown-xref` / `undefined-attribute` diagnostics on code
 * samples). An unterminated block extends to end of document, mirroring Asciidoctor.
 */
export function verbatimRanges(content: string): TextSpan[] {
  const ranges: TextSpan[] = [];
  let cursor = 0;
  let open: { delimiter: string; from: number } | null = null;
  for (const line of content.split('\n')) {
    const start = cursor;
    const lineEnd = cursor + line.length;
    cursor += line.length + 1; // account for the consumed newline
    // Match the RAW line (not trimmed): fences and `//` comments are only recognized at column 0.
    const fence = VERBATIM_FENCE_RE.exec(line);
    if (open !== null) {
      // A verbatim block ends only on a fence whose delimiter token equals the one that opened it.
      if (fence && fence[1] === open.delimiter) {
        ranges.push({ from: open.from, to: lineEnd });
        open = null;
      }
      continue;
    }
    if (fence) {
      open = { delimiter: fence[1], from: start };
      continue;
    }
    // `//` line comment at column 0 (a 4+ `////` fence was already handled as a block delimiter).
    if (line.startsWith('//')) ranges.push({ from: start, to: lineEnd });
  }
  if (open !== null) ranges.push({ from: open.from, to: content.length });
  return ranges;
}

/** The inline macros whose content Asciidoctor leaves unsubstituted: formulas and the bare `pass:[]`. */
const LITERAL_MACRO_OPENERS = ['stem:[', 'latexmath:[', 'asciimath:[', 'pass:['];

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
 * formula or literal text: `stem:[…]`, `latexmath:[…]`, `asciimath:[…]`, the bare `pass:[…]`, and the
 * plus passthroughs `+++…+++`, `++…++` and constrained `+…+` (which also covers the literal monospace
 * idiom `` `+{date}+` ``). Treating such a brace group as a reference reported `{t}` in
 * `stem:[\bar{t}]` as an undefined attribute.
 *
 * Mirrors Asciidoctor's matching: a macro ends at its first unescaped `]` (so a formula may contain
 * `[`), a plus passthrough at the first closer of its kind (so it may contain `+`), each may wrap onto
 * the next line, and none reaches across a blank line or into an excluded span. An escaped opener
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
 * @returns The literal spans, ascending and non-overlapping.
 */
export function literalInlineRanges(content: string, excluded: readonly TextSpan[]): TextSpan[] {
  const ranges: TextSpan[] = [];
  const blanks = [...content.matchAll(BLANK_LINE_RE)].map((blank) => ({ from: blank.index, to: blank.index + blank[0].length }));
  const barriers = [...excluded, ...blanks].toSorted((left, right) => left.from - right.from);
  let blockStart = 0;
  for (const barrier of barriers) {
    if (barrier.from > blockStart) scanBlock(content, blockStart, barrier.from, ranges);
    blockStart = Math.max(blockStart, barrier.to);
  }
  if (blockStart < content.length) scanBlock(content, blockStart, content.length, ranges);
  return ranges;
}

/** Collect the literal spans of `content[from, to)`, one block of text, into `ranges`. */
function scanBlock(content: string, from: number, to: number, ranges: TextSpan[]): void {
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
   * The end of the plus passthrough with delimiter `mark` opening at `index`, or -1. Like Asciidoctor,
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
    const opener = escaped ? undefined : LITERAL_MACRO_OPENERS.find((name) => content.startsWith(name, index));
    if (opener !== undefined) {
      // A formula needs at least one character; Asciidoctor closes an empty `pass:[]` at once.
      const close = closerAfter(nextBracket, index + opener.length + (opener === 'pass:[' ? 0 : 1));
      if (close !== -1) {
        ranges.push({ from: index, to: close + 1 });
        index = close + 1;
        continue;
      }
    }
    if (content[index] === '+' && !escaped) {
      const mark = content.startsWith('+++', index) ? '+++' : (content.startsWith('++', index) ? '++' : '+');
      const end = mark === '+' ? constrainedPlusEnd(index) : plusCloser(mark, index);
      if (end !== -1) {
        ranges.push({ from: index, to: end });
        index = end;
        continue;
      }
      index += mark.length;
      continue;
    }
    index++;
  }
}
