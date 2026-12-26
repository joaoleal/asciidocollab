import type { ListedAttributes } from './attribute-list';
import { joinParts, partOf, type SourceLine } from './source-line';

/** How the text of a cell is read: as a document of its own, as it stands, as any text, or as any text from a list of values. */
export type CellContent = 'asciidoc' | 'literal' | 'text' | 'value';

/** A cell of a table. */
export interface TableCell {
  /** Its text, without the separator. */
  readonly lines: readonly SourceLine[];
  /** How they are to be read. */
  readonly content: CellContent;
  /** How often the render shows it, which is never when its row is not complete or has too many. */
  readonly shown: number;
  /** How many copies of it the render reads and drops. */
  readonly dropped: number;
}

/** What a table is read by. */
export interface TableFormat {
  /** What the lists above the table set. */
  readonly attributes: ListedAttributes;
  /** The line that opens the table, whose first character can say how its cells are written. */
  readonly fence: string;
  /** Whether it stands in a cell of another table, where cells begin with `!`. */
  readonly isNested: boolean;
  /** How many copies of cells the document has had so far, which is limited. */
  readonly spent: { copiedCells: number };
}

/** A longer span, a higher repeat or more columns than anybody writes would only take time and memory. */
const MAX_COUNT = 1000;

/** How many copies of cells one document can ask for. Behind that a cell stands once. */
const MAX_COPIED_CELLS = 100_000;

const SEPARATORS: ReadonlyMap<string, string> = new Map([['psv', '|'], ['csv', ','], ['dsv', ':'], ['tsv', '\t']]);

const FACTOR = String.raw`(?:(\d+(?:\.\d*)?|\.\d+)([*+]))?`;
const ALIGNMENT = String.raw`(?:[<^>](?:\.[<^>]?)?|\.[<^>])?`;
const CELL_SPEC = new RegExp(`^${FACTOR}${ALIGNMENT}([a-z])?$`);
const COLUMN_SPEC = new RegExp(String.raw`^(?:(\d+)\*)?${ALIGNMENT}(?:\d+%?|~)?([a-z])?$`);

/** What stands in front of a separator: over how many columns and rows the cell reaches, or how often it is repeated. */
interface CellSpec {
  readonly columns: number;
  readonly rows: number;
  readonly repeat: number;
  readonly style: CellContent | null;
}

const PLAIN_SPEC: CellSpec = { columns: 1, rows: 1, repeat: 1, style: null };

/** What a style letter makes of the text; null for a letter that is no style. */
function contentOf(letter: string | undefined): CellContent | null {
  if (letter === 'a') return 'asciidoc';
  if (letter === 'l') return 'literal';
  return letter !== undefined && 'dsemh'.includes(letter) ? 'text' : null;
}

const countOf = (digits: string | undefined): number => (digits ? Math.min(MAX_COUNT, Number.parseInt(digits, 10)) : 1);

function specOf(text: string): CellSpec | null {
  const match = CELL_SPEC.exec(text);
  if (match === null) return null;
  const [first, second] = (match[1] ?? '').split('.');
  const isSpan = match[2] === '+';
  return { columns: isSpan ? Math.max(1, countOf(first)) : 1, rows: isSpan ? Math.max(1, countOf(second)) : 1, repeat: isSpan ? 1 : countOf(first), style: contentOf(match[3]) };
}

/** The content of each column as `cols` says it (`Parser.parseColspecs`). */
function columnsOf(cols: string): Array<CellContent | null> {
  const written = cols.replaceAll(' ', '');
  // No column is none that is said, so that the first row says how many there are.
  if (/^(?:0|[1-9]\d*)$/.test(written)) return Array.from({ length: countOf(written) }, () => null);
  const columns: Array<CellContent | null> = [];
  for (const record of written === '' ? [] : written.split(written.includes(',') ? ',' : ';')) {
    const match = COLUMN_SPEC.exec(record);
    for (let count = match === null ? 0 : countOf(match[1]); count > 0 && columns.length < MAX_COUNT; count--) columns.push(contentOf(match?.[2]));
  }
  return columns;
}

/** Where a value of comma separated data stands: before it, inside its quotes, right behind a quote, or none of these. */
type QuoteState = 'start' | 'inside' | 'behind-quote' | 'outside';

function quoteStateAfter(before: QuoteState, text: string): QuoteState {
  let state = before;
  for (let at = 0; at < text.length && state !== 'outside'; at++) {
    const isQuote = text[at] === '"';
    if (state === 'inside') state = isQuote ? 'behind-quote' : 'inside';
    else if (isQuote) state = 'inside';
    else if (state === 'behind-quote' || (text[at] ?? '').trim() !== '') state = 'outside';
  }
  return state;
}

/** The text of a cell while it is put together from parts of lines. */
class CellText {
  private lines: SourceLine[] = [];
  /** The parts of the line that goes on. */
  private open: SourceLine[] = [];
  private quoteState: QuoteState = 'start';

  get isEmpty(): boolean {
    return this.lines.length === 0 && this.open.every((part) => part.text === '');
  }

  add(part: SourceLine): void {
    const last = this.open.at(-1);
    this.quoteState = quoteStateAfter(this.quoteState, part.text);
    if (last !== undefined && (last.file !== part.file || last.number !== part.number)) this.joinOpenLine();
    this.open.push(part);
  }

  endLine(): void {
    this.joinOpenLine();
    this.quoteState = quoteStateAfter(this.quoteState, '\n');
  }

  private joinOpenLine(): void {
    const line = joinParts(this.open);
    if (line !== undefined) this.lines.push(line);
    this.open = [];
  }

  /** Whether the text, with some more behind it, starts with a quote that is not closed yet. */
  hasOpenQuote(more = ''): boolean {
    return quoteStateAfter(this.quoteState, more) === 'inside';
  }

  take(): readonly SourceLine[] {
    this.joinOpenLine();
    const { lines } = this;
    this.lines = [];
    this.quoteState = 'start';
    return lines;
  }
}

/** A cell with the place it has in its row. */
interface ReadCell {
  /** The same array for all copies of a cell. */
  readonly lines: readonly SourceLine[];
  readonly column: number;
  readonly style: CellContent | null;
  isShown: boolean;
}

const isBlankText = (line: SourceLine | undefined): boolean => line !== undefined && line.text.trim() === '';

/**
 * The lines of a value without its quotes, of which two in a row stand for one. A value whose quotes are not closed, or
 * go on behind them, is empty.
 */
function withoutQuotes(lines: readonly SourceLine[]): readonly SourceLine[] {
  const text = lines.map((line) => line.text).join('\n').trim();
  if (!text.startsWith('"')) return lines;
  if (text.length < 2 || !text.endsWith('"')) return [];
  return lines.map((line, index) => {
    const start = index === 0 ? line.text.indexOf('"') + 1 : 0;
    const end = index === lines.length - 1 ? line.text.lastIndexOf('"') : line.text.length;
    const parts = [partOf(line, start, start)];
    for (let at = start; at < end; ) {
      const pair = line.text.indexOf('""', at);
      const next = pair === -1 || pair + 1 >= end ? end : pair + 1;
      parts.push(partOf(line, at, next));
      at = next === end ? end : next + 1;
    }
    return joinParts(parts) ?? line;
  });
}

/**
 * The lines of the document in an AsciiDoc cell, without blank ones around them. The first one keeps its indent only
 * where it stands below the separator of a cell, and not in comma separated data.
 */
function documentLines(cell: readonly SourceLine[], isBelowSeparator: boolean): SourceLine[] {
  const lines = [...cell];
  while (isBlankText(lines.at(-1))) lines.pop();
  const last = lines.at(-1);
  if (last !== undefined) lines[lines.length - 1] = partOf(last, 0, last.text.trimEnd().length);
  const [first] = lines;
  if (first === undefined) return lines;
  if (first.text === '' && isBelowSeparator) return lines.slice(lines.findIndex((line) => line.text !== ''));
  while (isBlankText(lines[0])) lines.shift();
  const [inked] = lines;
  if (inked !== undefined) lines[0] = partOf(inked, inked.text.length - inked.text.trimStart().length);
  return lines;
}

/** Goes through the lines of a table (`Parser.parseTable` and `Table.ParserContext`). */
class TableScanner {
  private readonly format: string;
  private readonly separator: string;
  private readonly columns: ReadonlyArray<CellContent | null>;
  private readonly rows: ReadCell[][] = [];
  private header: 'none' | 'implicit' | 'sure' = 'none';
  /** The number of columns, or -1 until the first row has said it. */
  private width: number;
  private readonly text = new CellText();
  private readonly specs: CellSpec[] = [];
  private isOpen = false;
  private row: ReadCell[] = [];
  /** The columns the current row has filled. */
  private filled = 0;
  /** The columns cells of rows above reach down into, for this row and those below. */
  private spans: number[] = [0];
  /** The lines that began with a cell, less one. */
  private cellLine = -1;
  private at = 0;

  constructor(private readonly lines: readonly SourceLine[], private readonly table: TableFormat) {
    const { attributes, fence, isNested } = table;
    const byFence = fence.startsWith(',') ? 'csv' : (fence.startsWith(':') ? 'dsv' : 'psv');
    const written = attributes.get('format')?.text ?? byFence;
    const known = SEPARATORS.has(written) ? written : 'psv';
    const separator = attributes.get('separator')?.text;
    this.format = known === 'tsv' ? 'csv' : known;
    this.separator = separator ? separator.replace(/^\\t$/, '\t') : (known === 'psv' && isNested ? '!' : (SEPARATORS.get(known) ?? '|'));
    this.columns = columnsOf(attributes.get('cols')?.text ?? '');
    this.width = this.columns.length === 0 ? -1 : this.columns.length;
    const isFilledAtOnce = this.skipBlankLines() === 0;
    if (attributes.has('header-option')) this.header = 'sure';
    else if (isFilledAtOnce && !attributes.has('noheader-option')) this.header = 'implicit';
  }

  read(): TableCell[] {
    // The line that, when it is no cell, shows that the first row goes on and is no header.
    let boundary: number | null = null;
    for (let count = 0; this.at < this.lines.length; count++) {
      const line = this.lines[this.at++];
      if (line === undefined) break;
      let rest: SourceLine | null = line;
      if (count > 0 && line.text === '') {
        rest = null;
        if (boundary !== null) boundary++;
      } else if (this.format === 'psv') {
        const start = this.startOfCell(line);
        if (start !== null) {
          rest = start;
          boundary = null;
        } else if (boundary !== null && boundary === count) {
          this.refuseHeader();
          boundary = null;
        }
      }
      if (count === 0 && this.header === 'implicit') {
        if (this.lines[this.at]?.text === '') boundary = 1;
        else this.refuseHeader();
      }
      this.readLine(line, rest);
      if (count === 0 && this.format === 'csv' && this.isOpen && boundary !== null && this.text.hasOpenQuote()) {
        this.refuseHeader();
        boundary = null;
      }
      if (!this.isOpen) this.skipBlankLines();
      else if (this.at >= this.lines.length) this.closeCell(true);
    }
    this.closeRow(false);
    return this.finish();
  }

  /** The cells as they are shown. A row of titles has no styles, and copies of a cell that are read the same way are one. */
  private finish(): TableCell[] {
    const finished: TableCell[] = [];
    const copies = new Map<readonly SourceLine[], Array<{ -readonly [Key in keyof TableCell]: TableCell[Key] }>>();
    // The titles are the first row that is shown. What is dropped above them is read as they are.
    let isTitle = this.header !== 'none';
    for (const row of this.rows) {
      for (const cell of row) {
        const content = this.contentOf(cell, isTitle);
        const before = copies.get(cell.lines) ?? [];
        const same = before.find((copy) => copy.content === content);
        if (same !== undefined) {
          same[cell.isShown ? 'shown' : 'dropped']++;
          continue;
        }
        const value = this.format === 'csv' ? withoutQuotes(cell.lines) : cell.lines;
        const lines = content === 'asciidoc' ? documentLines(value, this.format === 'psv') : value;
        const copy = { lines, content, shown: cell.isShown ? 1 : 0, dropped: cell.isShown ? 0 : 1 };
        copies.set(cell.lines, [...before, copy]);
        finished.push(copy);
      }
      if (row.some((cell) => cell.isShown)) isTitle = false;
    }
    return finished;
  }

  private contentOf(cell: ReadCell, isTitle: boolean): CellContent {
    const content = isTitle ? 'text' : (cell.style ?? this.columns[cell.column] ?? 'text');
    return content !== 'asciidoc' && this.format !== 'psv' ? 'value' : content;
  }

  private refuseHeader(): void {
    if (this.header === 'implicit') this.header = 'none';
  }

  private skipBlankLines(): number {
    const start = this.at;
    while (this.lines[this.at]?.text === '') this.at++;
    return this.at - start;
  }

  /** Starts a cell where the line begins with a separator or with what stands in front of one. */
  private startOfCell(line: SourceLine): SourceLine | null {
    const at = line.text.indexOf(this.separator);
    if (at === -1) return null;
    const before = line.text.slice(0, at);
    const spec = at === 0 ? PLAIN_SPEC : (before.trim() === '' ? null : specOf(before.replace(/^[ \t]+/, '')));
    if (spec === null) return null;
    this.specs.push(spec);
    if (this.isOpen) this.closeCell(true);
    this.cellLine++;
    // Asciidoctor leaves out one character, however long the separator is, where the line begins with it.
    return partOf(line, at === 0 ? 1 : at + this.separator.length);
  }

  /** Reads the cells of a line; `start` is what is left of it after its start, or null for a blank line in a cell. */
  private readLine(line: SourceLine, start: SourceLine | null): void {
    if (start === null) {
      if (this.format === 'psv' ? this.text.isEmpty : !(this.format === 'csv' && this.isOpen)) return;
      this.text.add(partOf(line, 0));
      this.text.endLine();
      this.isOpen ||= this.format === 'psv';
      return;
    }
    const { text } = start;
    let from = 0;
    for (let at = text.indexOf(this.separator); at !== -1; at = text.indexOf(this.separator, from)) {
      const before = partOf(start, from, at);
      from = at + this.separator.length;
      const isAtEnd = from === text.length;
      if (this.format === 'csv' && this.text.hasOpenQuote(before.text)) {
        this.text.add(before);
        this.text.add(partOf(start, at, from));
        if (isAtEnd) return;
      } else if (this.format !== 'csv' && before.text.endsWith('\\')) {
        this.text.add(partOf(before, 0, before.text.length - 1));
        this.text.add(partOf(start, at, from));
        if (!isAtEnd) continue;
        this.text.endLine();
        this.isOpen = true;
        return;
      } else {
        this.addLastPart(before);
        this.closeCell(false);
        if (!isAtEnd) continue;
        if (this.format === 'psv') this.isOpen = true;
        else this.closeCell(true);
        return;
      }
    }
    this.endLine(partOf(start, from));
  }

  /** Adds the text in front of a separator, without what belongs to the next cell. */
  private addLastPart(before: SourceLine): void {
    if (this.format !== 'psv') return this.text.add(before);
    const start = Math.max(before.text.lastIndexOf(' '), before.text.lastIndexOf('\t')) + 1;
    const spec = start === 0 ? null : specOf(before.text.slice(start));
    this.specs.push(spec ?? PLAIN_SPEC);
    this.text.add(spec === null ? before : partOf(before, 0, before.text.slice(0, start).trimEnd().length));
  }

  private endLine(rest: SourceLine): void {
    this.text.add(rest);
    this.text.endLine();
    if (this.format === 'psv' || (this.format === 'csv' && this.text.hasOpenQuote())) this.isOpen = true;
    else this.closeCell(true);
  }

  private closeCell(isAtLineEnd: boolean): void {
    const lines = this.text.take();
    const spec = this.format === 'psv' ? (this.specs.shift() ?? PLAIN_SPEC) : PLAIN_SPEC;
    const { spent } = this.table;
    const repeat = spent.copiedCells < MAX_COPIED_CELLS ? spec.repeat : 1;
    spent.copiedCells += repeat - 1;
    for (let count = 1; count <= repeat; count++) {
      const cell: ReadCell = { lines, column: this.row.length, style: spec.style, isShown: true };
      this.row.push(cell);
      for (let below = 1; below < spec.rows; below++) this.spans[below] = (this.spans[below] ?? 0) + spec.columns;
      this.filled += spec.columns;
      const missing = this.width === -1 ? 0 : this.width - this.filled - (this.spans[0] ?? 0);
      if (missing <= 0 && (this.width !== -1 || this.cellLine > 0 || (isAtLineEnd && count === repeat))) this.closeRow(missing === 0);
    }
    this.isOpen = false;
  }

  private closeRow(isShown: boolean): void {
    if (!isShown) for (const cell of this.row) cell.isShown = false;
    if (this.width === -1) this.width = this.filled;
    this.rows.push(this.row);
    this.row = [];
    this.filled = 0;
    this.spans.shift();
    this.spans[0] ??= 0;
  }
}

/**
 * Splits the lines between the fences of a table into its cells.
 *
 * @param lines - The lines, without line comments.
 * @param table - What says how they are written.
 * @returns The cells, in order.
 */
export function readTableCells(lines: readonly SourceLine[], table: TableFormat): TableCell[] {
  return new TableScanner(lines, table).read();
}
