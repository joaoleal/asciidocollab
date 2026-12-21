/**
 * The rows of a delimited-data table (`,===`, `:===`, `[format=csv]`), split into cells as Asciidoctor
 * splits them. Pure text scanning, shared by the tokenizer, the parse context and the readers of a
 * cell's text (nested markup, prose, decorations).
 */

const TAB = 9;
const NEWLINE = 10;
const QUOTE = 34;
const SLASH = 47;
const BACKSLASH = 92;

/** Anything that can be read ahead of a position, one char code at a time (`-1` past the end). */
export interface LookAhead {
  /**
   * Read a character ahead.
   *
   * @param offset - How many places after the position it stands.
   * @returns Its char code.
   */
  peek(offset: number): number;
}

/** How a data table's text splits into cells. */
export interface DataTableFormat {
  /** The table's fence line, which ends the data wherever it stands. */
  readonly fence: string;
  /** The cell separator, one character. */
  readonly separator: string;
  /** Whether cells may be quoted, as comma- and tab-separated ones; else a backslash escapes the separator. */
  readonly quoted: boolean;
  /** The fence lines of the blocks around the table, which end the data too. */
  readonly outerFences?: readonly string[];
}

/**
 * Follows whether the cell read so far has an open quote: one that starts with a quote is open until a
 * quote of its own closes it, a doubled quote standing for one in the text.
 */
class QuoteState {
  private state: 'start' | 'open' | 'quote' | 'closed' = 'start';

  /** Take the next character of the cell in. */
  read(code: number): void {
    switch (this.state) {
      case 'start': {
        if (!isSpace(code)) this.state = code === QUOTE ? 'open' : 'closed';
        break;
      }
      case 'open': {
        if (code === QUOTE) this.state = 'quote';
        break;
      }
      case 'quote': {
        this.state = code === QUOTE ? 'open' : 'closed';
        break;
      }
    }
  }

  /** Whether a separator or line end met now lies inside the quotes. */
  isOpen(): boolean {
    return this.state === 'open';
  }
}

function isSpace(code: number): boolean {
  return code === 32 || (code >= 9 && code <= 13);
}

/**
 * Whether a line is the fence that closes a table, trailing whitespace aside.
 *
 * @param input - The text ahead.
 * @param offset - The first char of the line.
 * @param fence - The fence line that opened the table.
 * @returns `true` at the closing fence.
 */
export function isFenceAt(input: LookAhead, offset: number, fence: string): boolean {
  for (let index = 0; index < fence.length; index++) {
    if (input.peek(offset + index) !== fence.codePointAt(index)) return false;
  }
  return endsLineAt(input, offset + fence.length);
}

/**
 * Whether the line at `offset` ends a table's data: its own fence, or that of a block around it.
 *
 * @param input - The text ahead.
 * @param offset - The first char of the line.
 * @param format - The table's fence and those around it.
 * @returns `true` when no cell stands on the line.
 */
export function endsDataAt(input: LookAhead, offset: number, format: DataTableFormat): boolean {
  return isFenceAt(input, offset, format.fence) || (format.outerFences?.some((fence) => isFenceAt(input, offset, fence)) ?? false);
}

/**
 * Whether the line at `offset` is a comment, which Asciidoctor drops from a paragraph's text, and from a table before it splits the cells.
 *
 * @param input - The text ahead.
 * @param offset - The first char of the line.
 * @returns `true` for `//` followed by anything but a third slash.
 */
export function isCommentLine(input: LookAhead, offset: number): boolean {
  return input.peek(offset) === SLASH && input.peek(offset + 1) === SLASH && input.peek(offset + 2) !== SLASH;
}

/** A preprocessor directive alone on its line; the text of an `ifdef::x[text]` stands in the table when the condition holds. */
const DIRECTIVE_RE = /^(?:(ifn?def)::[^\s[]+\[\]|(ifeval)::\[.+\]|(endif)::[^\s[]*\[.*\]|(include)::(?!\s)[^[]+(?<!\s)\[.*\])$/;

/**
 * The preprocessor directive the line at `offset` holds, which Asciidoctor resolves before it reads any table.
 *
 * @param input - The text ahead.
 * @param offset - The first char of the line.
 * @returns The directive's name (`include`, `ifdef`…), or `null` for any other line.
 */
export function directiveAt(input: LookAhead, offset: number): string | null {
  const first = input.peek(offset);
  if (first !== 105 && first !== 101) return null;
  let line = '';
  for (let at = offset; input.peek(at) !== NEWLINE && input.peek(at) !== -1; at++) line += String.fromCodePoint(input.peek(at));
  return DIRECTIVE_RE.exec(line.trimEnd())?.slice(1).find((name) => name !== undefined) ?? null;
}

/** Whether nothing but whitespace follows an offset on its line, which Asciidoctor strips: a tab there separates nothing. */
function endsLineAt(input: LookAhead, offset: number): boolean {
  let at = offset;
  while (input.peek(at) === 32 || input.peek(at) === TAB) at++;
  return input.peek(at) === NEWLINE || input.peek(at) === -1;
}

/** The offset just past the line at `offset`, its newline included. */
function pastLine(input: LookAhead, offset: number): number {
  let at = offset;
  while (input.peek(at) !== NEWLINE && input.peek(at) !== -1) at++;
  return input.peek(at) === NEWLINE ? at + 1 : at;
}

/**
 * The length of the data cell at a position: up to the separator, the line's end or the closing fence
 * that ends it. A quoted cell runs on over separators and lines up to its closing quote.
 *
 * @param input - The text ahead, at the cell's first character.
 * @param format - How the table's text splits into cells.
 * @param lineLimit - Where a cell of a table around this one cuts the line at an offset short, if any does.
 * @param from - The offset the cell starts at.
 * @returns The offset the cell ends at.
 */
export function dataCellEnd(input: LookAhead, format: DataTableFormat, lineLimit?: (line: number) => number, from = 0): number {
  const separator = format.separator.codePointAt(0);
  const quotes = new QuoteState();
  let limit = lineLimit?.(from) ?? Number.POSITIVE_INFINITY;
  let escapedLast = false;
  for (let at = from; ; at++) {
    const code = input.peek(at);
    if (code === -1 || at >= limit) return at;
    if (code === separator && !(code === TAB && endsLineAt(input, at))) {
      escapedLast = !format.quoted && at > from && input.peek(at - 1) === BACKSLASH;
      if (!escapedLast && !(format.quoted && quotes.isOpen())) return at;
    } else if (code === NEWLINE) {
      // A line ends the cell, unless its quote is open or an escaped separator was the line's last character.
      if (!(format.quoted ? quotes.isOpen() : escapedLast)) return at;
      let next = at + 1;
      while (isCommentLine(input, next) || directiveAt(input, next) !== null) next = pastLine(input, next);
      if (endsDataAt(input, next, format)) return at;
      at = next - 1;
      limit = lineLimit?.(next) ?? Number.POSITIVE_INFINITY;
      quotes.read(NEWLINE);
      escapedLast = false;
      continue;
    } else {
      escapedLast = false;
    }
    quotes.read(code);
  }
}

/** The first row of a data table: how many cells it holds and where it ends. */
export interface DataRow {
  /** The number of cells. */
  readonly cells: number;
  /** The offset of the newline (or the end) after the row. */
  readonly end: number;
  /** Whether a quoted cell runs the row on over more than one line. */
  readonly isWrapped: boolean;
}

/**
 * Count the cells of the row that starts at an offset, over as many lines as its quotes hold together.
 *
 * @param input - The text ahead.
 * @param format - How the table's text splits into cells.
 * @param from - The offset of the row's first character.
 * @returns The cell count and where the last cell ends.
 */
export function readDataRow(input: LookAhead, format: DataTableFormat, from: number): DataRow {
  const separator = format.separator.codePointAt(0);
  const firstLineEnd = pastLine(input, from);
  let cells = 0;
  let at = from;
  for (;;) {
    at = dataCellEnd(input, format, undefined, at);
    cells++;
    if (input.peek(at) !== separator) return { cells, end: at, isWrapped: at > firstLineEnd };
    at++;
  }
}

/**
 * Where the text a data cell shows lies in it: without the whitespace around it and, in a table whose
 * cells may be quoted, without its quotes.
 *
 * @param source - The cell as written between its separators.
 * @param quoted - Whether the table's cells may be quoted.
 * @returns The text's range within the cell, or `null` for an empty one.
 */
export function dataCellTextRange(source: string, quoted: boolean): { from: number; to: number } | null {
  let from = source.length - source.trimStart().length;
  let to = source.trimEnd().length;
  if (quoted && source[from] === '"' && source[to - 1] === '"') {
    from++;
    to--;
    while (from < to && /\s/.test(source[from])) from++;
    while (to > from && /\s/.test(source[to - 1])) to--;
  }
  return from < to ? { from, to } : null;
}
