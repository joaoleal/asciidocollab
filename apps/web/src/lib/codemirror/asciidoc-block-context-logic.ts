import { directiveAt, isCommentLine, readDataRow, type DataTableFormat } from './asciidoc-data-table';
import { MAX_COLUMNS, columnEntries } from './table-columns';
import { ContextTracker, type InputStream } from '@lezer/lr';
import { isLineStart, listMarkerKey } from './asciidoc-block-token-helpers';

/**
 * Document-header position tracking for the block tokenizer — the parse context that decides where an
 * implicit author line and a revision line may be recognised.
 *
 * WHY A CONTEXT TRACKER AND NOT THE GRAMMAR. The byline is positional, and the obvious way to say so
 * is a sequence: `DocumentTitle (AuthorLine RevisionLine?)?`. That works only while the byline sits
 * DIRECTLY under the title, which is not AsciiDoc: Asciidoctor's `parse_header_metadata` consumes
 * attribute entries (discarding comment lines with them) before the author line, again between the
 * author and revision lines, and again after. Writing those runs into the sequence
 * (`DocumentTitle headerMeta* AuthorLine …`) makes the grammar ambiguous — after a title, an
 * `AttributeEntry` may equally be header metadata or the next block, and lezer rejects the shift/reduce
 * conflict. The same conflict blocks hoisting the header into its own top-level rule. A context
 * tracker states the position directly instead, and leaves the grammar's block alternatives flat.
 *
 * It also fixes what the grammar could never see: a sequence keyed on `DocumentTitle` admits a byline
 * under ANY level-0 title, so `= Another Title` in the middle of a document turned the short sentence
 * below it into header metadata — mis-highlighted, and silently excluded from spell/grammar checking.
 * The context knows a title is THE document title only when nothing but blank lines, comment lines and
 * attribute entries precede it.
 *
 * The states mirror Asciidoctor's header walk. Everything that is not part of the header moves the
 * context to {@link BODY}, which is absorbing — a document has one header, and it is over.
 */

/** Before the document title: only blank lines, comment lines and attribute entries may precede it. */
export const HEADER_START = 0;
/** In the header, title seen, no author line yet — an author line may be recognised here. */
export const HEADER_AFTER_TITLE = 1;
/** In the header, author line seen — a revision line may be recognised here. */
export const HEADER_AFTER_AUTHOR = 2;
/** Past the header (or never in one): no byline may be recognised. Absorbing. */
export const BODY = 3;
/** Inside a two-line document title, whose zero-width opening token leaves its text at the line start. */
export const HEADER_IN_SETEXT_TITLE = 4;

/*
 * Where the blocks at the current level stand to a list item's continuation chain. Asciidoctor attaches
 * the block after a `+` line to the list item above, and a `+` after that block (or after blank lines
 * under the item) attaches the next one too; anything else ends the chain. The tokenizer reads a `+`
 * line by this state, never by reading back: lezer reuses a cached node only where the context hash
 * matches, so an edit above the chain re-reads the `+` below it.
 */

/** No list item's chain is open here. */
export const LIST_NONE = 0;
/** In a list item, a block attached to it, or text glued under either: a `+` goes on with the item. */
export const LIST_OPEN = 1;
/** A `+` was just read: the next block, past its title and attribute lines, attaches to the item. */
export const LIST_ATTACHING = 2;
/** Blank lines followed the item or what it holds: only a `+` still goes on with it. */
export const LIST_AFTER_BLANK = 3;
/** One blank line followed a `+`: the next block still attaches, but after a second one the item is over. */
export const LIST_ATTACHING_AFTER_BLANK = 4;
/** In a paragraph a `+` attached, which only the marker of a list still open ends. */
export const LIST_ATTACHED = 5;
/** After a term with no text on its line: the next line of text, past any blank lines, is its definition. */
export const LIST_BARE_TERM = 6;
/** In an item's text past its first line, where a block macro is text; else as {@link LIST_OPEN}. */
export const LIST_WRAPPED = 7;
/** Below an attribute line or an anchor written straight under an item's text, past the text's first line. */
export const LIST_METADATA = 8;
/** The same under the first line of an item's text: Asciidoctor reads what follows as more of that text. */
export const LIST_TEXT_METADATA = 9;
/** As {@link LIST_ATTACHING}, past a title or an attribute line: another `+` attaches here too, where right under the first it is text. */
export const LIST_ATTACHING_LED = 10;

/**
 * A table open at a position: its fence, cell separator and column styles, and where its next cell
 * goes. Asciidoctor styles a cell by its column (`[cols="1,l"]` makes the second column literal) unless
 * the cell's own specifier names a style (`a|`), and the header row takes no column style, so the
 * tokenizer must know where the next cell lands. Asciidoctor picks the column style by how many cells
 * its row already holds, spans aside, while column and row spans (`2+|`, `.2+|`) decide where a row is
 * full; both are kept here as it keeps them.
 */
export interface TableFrame {
  /** The delimiter line that opened the table (`|===`); only the same line closes it. */
  readonly fence: string;
  /** The cell separator: `|`, or the table's `separator` attribute. */
  readonly separator: string;
  /** One style letter per column (`a`, `l`, `m`…), `d` for the default. */
  readonly styles: readonly string[];
  /** Whether the first row is the header row. */
  readonly header: boolean;
  /**
   * The row the last cell went into: `-1` before the first cell, `0` the first row, `1` any later one
   * (only the first row is special, and an exact count would make every row a distinct context).
   */
  readonly row: number;
  /** The column after the last cell. */
  readonly column: number;
  /** How many cells the current row holds: the index of the column style the next cell takes. */
  readonly cells: number;
  /** Per column, whether a row span from above covers it in the current row. */
  readonly covered: readonly boolean[];
  /** Per column, how many rows below the current one a row span still covers. */
  readonly below: readonly number[];
}

/** A table of delimited data (`,===`, `[format=csv]`) open at a position, and where its next cell goes. */
export interface DataTableFrame extends DataTableFormat {
  /** One style letter per column, `d` for the default. */
  readonly styles: readonly string[];
  /** Whether the first row is the header row. */
  readonly header: boolean;
  /** `0` in the first row, `1` in any later one, as only the first is special. */
  readonly row: number;
  /** The column the next cell goes in. */
  readonly column: number;
}

/** The lists open at a level and where the level stands to their items' continuation chain. */
export interface ListChain {
  /** The continuation state: {@link LIST_NONE} … {@link LIST_ATTACHING_LED}. */
  readonly state: number;
  /** The marker of each open list, outermost first, as {@link listMarkerKey} names it. */
  readonly markers: readonly string[];
}

/** A level with no list open. */
const NO_LIST: ListChain = { state: LIST_NONE, markers: [] };

/** An open block: a compound block's fence line, or a table. */
type Frame = string | TableFrame;

/** What the attribute lines above a block say about it: its style, and for a table its columns and header. */
interface PendingAttributes {
  /** The block style, the first positional attribute (`source` in `[source,bash]`). */
  readonly style: string | null;
  /** The table's `cols` value. */
  readonly cols: string | null;
  /** Whether the table's first row is a header, when an option says. */
  readonly header: boolean | null;
  /** The table's cell separator, when one is named. */
  readonly separator: string | null;
  /** The table's data format (`psv`, `csv`, `tsv`, `dsv`), when one is named. */
  readonly format: string | null;
}

/**
 * The parse context: the header state, the open blocks (innermost last) and pending block attributes,
 * with a hash computed once from all three.
 *
 * Example, sidebar, quote and open blocks hold ordinary blocks, and Asciidoctor closes one only at a
 * line that repeats its opening fence exactly: `======` inside a `====` block opens a nested example
 * block, it does not close the outer one. The tokenizer therefore needs the open fences.
 *
 * A context is an immutable value, never interned: lezer compares contexts only by their hash (to
 * decide whether a cached node may be reused), so a global table of states would only grow for as long
 * as the editor stays open.
 */
export interface BlockContext {
  /** The document-header state: {@link HEADER_START} … {@link BODY}. */
  readonly header: number;
  /** The open blocks, innermost last. */
  readonly frames: readonly Frame[];
  /** The block attributes of the attribute lines above, until the block they describe. */
  readonly pending: PendingAttributes | null;
  /**
   * The open verbatim block, `null` outside one: its fence line (`------`), which only the same line closes,
   * or the table of delimited data, which holds cells but no blocks.
   */
  readonly verbatim: string | DataTableFrame | null;
  /** The lists open at the current level. */
  readonly list: ListChain;
  /** The lists open at the level outside each open frame, saved when it opened. */
  readonly outerLists: readonly ListChain[];
  /** Whether the line is in a verse paragraph, which runs on over fences and attribute lines. */
  readonly inVerse: boolean;
  /** The char standing just outside a nested text, at both its ends; absent in a document. */
  readonly edge?: number;
  /** The context's hash; the five plain header states hash to their own number. */
  readonly hash: number;
}

const HEADER_CONTEXTS: readonly BlockContext[] = [0, 1, 2, 3, 4].map((header) => ({
  header, frames: [], pending: null, verbatim: null, list: NO_LIST, outerLists: [], inVerse: false, hash: header,
}));

/**
 * The context of a document-header state with no block open and nothing pending.
 *
 * @param header - One of {@link HEADER_START}, {@link HEADER_AFTER_TITLE}, {@link HEADER_AFTER_AUTHOR}, {@link BODY},
 *   {@link HEADER_IN_SETEXT_TITLE}.
 * @returns The shared context for that state.
 */
export function headerContext(header: number): BlockContext {
  return HEADER_CONTEXTS[header] ?? HEADER_CONTEXTS[BODY];
}

/** A context from its parts, hashed once (FNV-1a over its serialised form, kept clear of `0`–`4`). */
function contextOf(header: number, frames: readonly Frame[], pending: PendingAttributes | null,
  verbatim: string | DataTableFrame | null, list = NO_LIST, outerLists: readonly ListChain[] = [], inVerse = false): BlockContext {
  if (frames.length === 0 && pending === null && verbatim === null && list.state === LIST_NONE && !inVerse) return headerContext(header);
  const key = JSON.stringify([header, frames, pending, verbatim, list, outerLists, inVerse]);
  let hash = 0x81_1C_9D_C5;
  for (let index = 0; index < key.length; index++) {
    hash ^= key.codePointAt(index) ?? 0;
    hash = Math.imul(hash, 0x01_00_01_93);
  }
  hash >>>= 0;
  return { header, frames, pending, verbatim, list, outerLists, inVerse, hash: hash < 5 ? hash + 5 : hash };
}

/**
 * The style the attribute lines above the next block give it.
 *
 * @param context - The parse context.
 * @returns The style (`source`, `literal`, `comment`…), or `null` when none is pending.
 */
export function pendingStyle(context: BlockContext): string | null {
  return context.pending?.style ?? null;
}

/**
 * Where the current level stands to a list item's continuation chain.
 *
 * @param context - The parse context.
 * @returns One of {@link LIST_NONE} … {@link LIST_ATTACHING_LED}.
 */
export function listState(context: BlockContext): number {
  return context.list.state;
}

/**
 * Whether a list marker ends the paragraph it stands in. Asciidoctor cuts an item's lines at the marker
 * of any list still open, so that always ends a paragraph a `+` attached; one read straight after the
 * item's text or a block ends at every marker, and one outside a list at none.
 *
 * @param context - The parse context.
 * @param marker - The marker, as {@link listMarkerKey} names it.
 * @returns `true` when a list item starts at the marker.
 */
export function markerEndsParagraph(context: BlockContext, marker: string): boolean {
  const { state } = context.list;
  return state === LIST_OPEN || state === LIST_WRAPPED || continuesOpenList(context, marker);
}

/**
 * Whether a list marker belongs to a list open at the current level, so its line starts the next item
 * whatever stands above it.
 *
 * @param context - The parse context.
 * @param marker - The marker, as {@link listMarkerKey} names it.
 * @returns `true` when a list of that kind is open.
 */
export function continuesOpenList(context: BlockContext, marker: string): boolean {
  const { state, markers } = listBelowMetadata(context.list, pendingStyle(context));
  return state !== LIST_NONE && markers.includes(marker);
}

/**
 * Whether the block that starts here stands in a list item.
 *
 * @param context - The parse context.
 * @returns `false` outside every list, also where the attribute line above ends the only ones open.
 */
export function standsInList(context: BlockContext): boolean {
  return listBelowMetadata(context.list, pendingStyle(context)).state !== LIST_NONE;
}

/**
 * Whether a list marker ends the indented literal paragraph above it. Asciidoctor reads one under an
 * item's `+` or past a blank line over any marker but the next term of the innermost description list;
 * one straight below a block ends at every marker.
 *
 * @param context - The parse context.
 * @param marker - The marker, as {@link listMarkerKey} names it.
 * @returns `true` when a list item starts at the marker.
 */
export function markerEndsLiteral(context: BlockContext, marker: string): boolean {
  const { state, markers } = context.list;
  return state === LIST_OPEN || (state !== LIST_NONE && isTermSeparator(marker) && markers.at(-1) === marker);
}

/**
 * The data format the attribute lines above the next table give it.
 *
 * @param context - The parse context.
 * @returns The format (`csv`, `tsv`, `dsv`, `psv`), or `null` when none is pending.
 */
export function pendingTableFormat(context: BlockContext): string | null {
  return context.pending?.format ?? null;
}

/**
 * The fence line of the verbatim block open at a context.
 *
 * @param context - The parse context.
 * @returns The fence line, or `null` when no verbatim block is open.
 */
export function openVerbatimFence(context: BlockContext): string | null {
  const { verbatim } = context;
  return verbatim === null || typeof verbatim === 'string' ? verbatim : verbatim.fence;
}

/**
 * The table of delimited data open at a context.
 *
 * @param context - The parse context.
 * @returns The table with the place of its next cell, or `null` outside one.
 */
export function openDataTable(context: BlockContext): DataTableFrame | null {
  const { verbatim } = context;
  return typeof verbatim === 'string' ? null : verbatim;
}

/**
 * The document-header state at a context, whatever blocks are open or attributes pending.
 *
 * @param context - The parse context.
 * @returns One of {@link HEADER_START}, {@link HEADER_AFTER_TITLE}, {@link HEADER_AFTER_AUTHOR}, {@link BODY},
 *   {@link HEADER_IN_SETEXT_TITLE}.
 */
export function headerState(context: BlockContext): number {
  return context.header;
}

/**
 * The fence of the innermost compound block open at a context.
 *
 * @param context - The parse context.
 * @returns The fence line (`====`, `****`, `--`…), or `null` when the innermost open block is a table
 *   or nothing is open.
 */
export function openFence(context: BlockContext): string | null {
  const innermost = context.frames.at(-1);
  return typeof innermost === 'string' ? innermost : null;
}

/**
 * The fence lines of every block open at a context, outermost first; a table's is its `|===` line.
 *
 * @param context - The parse context.
 * @returns The open fence lines; empty when nothing is open.
 */
export function openFences(context: BlockContext): readonly string[] {
  return context.frames.map((frame) => (typeof frame === 'string' ? frame : frame.fence));
}

/**
 * The table open at a context and whether it is the innermost open block.
 *
 * @param context - The parse context.
 * @returns The innermost open table, or `null` when no table is open.
 */
export function openTable(context: BlockContext): { table: TableFrame; innermost: boolean } | null {
  const { frames } = context;
  for (let index = frames.length - 1; index >= 0; index--) {
    const frame = frames[index];
    if (typeof frame !== 'string') return { table: frame, innermost: index === frames.length - 1 };
  }
  return null;
}

/**
 * The cell separators of the tables around the innermost one open at a context, innermost first.
 *
 * @param context - The parse context.
 * @returns The separators; empty outside a nested table.
 */
export function outerCellSeparators(context: BlockContext): readonly string[] {
  return cellSeparators(context).slice(1);
}

/**
 * The cell separators of every table open at a context, innermost first.
 *
 * @param context - The parse context.
 * @returns The separators; empty outside a table.
 */
export function cellSeparators(context: BlockContext): readonly string[] {
  return context.frames.flatMap((frame) => (typeof frame === 'string' ? [] : [frame.separator])).toReversed();
}

/** A cell specifier: how many copies of the cell, the columns and rows it spans, and its style. */
export interface CellSpec {
  /** How many copies of the cell the specifier makes (`3*`). */
  readonly factor: number;
  /** How many columns the cell spans (`2+`). */
  readonly colspan: number;
  /** How many rows the cell spans (`.2+`). */
  readonly rowspan: number;
  /** The cell's own style letter (`a`, `l`…), or `null` to take its column's. */
  readonly style: string | null;
}

const CELL_SPEC_RE = /^(?:(\d+(?:\.\d*)?|(?:\d*\.)?\d+)([*+]))?(?:[<^>](?:\.[<^>]?)?|(?:[<^>]?\.)?[<^>])?([a-z])?$/;

/**
 * Parse the specifier written before a cell separator (`2+`, `.2+`, `3*`, `^.>a`…).
 *
 * @param text - The text between the start of the specifier and the separator; empty for none.
 * @returns The specifier, or `null` when the text is not one.
 */
export function parseCellSpec(text: string): CellSpec | null {
  const match = CELL_SPEC_RE.exec(text);
  if (match === null) return null;
  const [, numbers, operator, style] = match;
  let factor = 1;
  let colspan = 1;
  let rowspan = 1;
  if (operator === '*') factor = Number.parseInt(numbers, 10) || 1;
  if (operator === '+') {
    const [columns, rows] = numbers.split('.');
    colspan = Number.parseInt(columns, 10) || 1;
    rowspan = rows === undefined ? 1 : Number.parseInt(rows, 10) || 1;
  }
  return { factor, colspan, rowspan, style: style ?? null };
}

/**
 * Move a table to where its next cell goes: past the columns a row span covers, and onto the next row
 * when the current one is full.
 *
 * @param table - The table before the cell.
 * @returns The table with `row` and `column` naming the next cell's place.
 */
export function placeNextCell(table: TableFrame): TableFrame {
  let { row, column, cells, covered, below } = table;
  const columns = table.styles.length;
  for (let guard = 0; guard <= 3 * columns + 3; guard++) {
    if (row >= 0 && column < columns && !covered[column]) return { ...table, row, column, cells, covered, below };
    if (row >= 0 && column < columns) { column++; continue; }
    row = Math.min(row + 1, 1);
    column = 0;
    cells = 0;
    covered = below.map((rows) => rows > 0);
    below = below.map((rows) => Math.max(0, rows - 1));
  }
  return { ...table, row, column: 0, cells: 0, covered: covered.map(() => false), below };
}

/** The table after a cell with `spec` has been placed at its next position. */
function placeCell(table: TableFrame, spec: CellSpec): TableFrame {
  let next = table;
  for (let copy = 0; copy < Math.min(MAX_COPIES, spec.factor); copy++) {
    next = placeNextCell(next);
    const end = Math.min(next.styles.length, next.column + spec.colspan);
    const below = next.below.map((rows, column) =>
      column >= next.column && column < end ? Math.max(rows, spec.rowspan - 1) : rows);
    next = { ...next, column: end, cells: next.cells + 1, below };
  }
  return next;
}

/**
 * The style a cell at the table's next position takes: its own specifier's style, else none in the
 * header row, else its column's.
 *
 * @param table - The table before the cell.
 * @param spec - The cell's specifier.
 * @returns The style letter (`d` for the default), or `H` for a cell of the header row.
 */
export function cellStyle(table: TableFrame, spec: CellSpec): string {
  const place = placeNextCell(table);
  if (table.header && place.row === 0) return 'H';
  return spec.style ?? table.styles[place.cells] ?? 'd';
}

/**
 * The style of the next cell of a data table.
 *
 * @param table - The table before the cell.
 * @returns The style letter (`d` for the default), or `H` for a cell of the header row.
 */
export function dataCellStyle(table: DataTableFrame): string {
  return table.header && table.row === 0 ? 'H' : table.styles[table.column];
}

const STYLE_LETTERS = new Set(['a', 'd', 'e', 'h', 'l', 'm', 's', 'v']);

/** The most copies of a cell (`3*|`) that are placed one by one. */
const MAX_COPIES = 500;

/** The column styles a `cols` value declares (`1,l`, `3*`, `2*>m,1`, `3`). */
function columnStyles(cols: string): string[] {
  return columnEntries(cols).map((entry) => {
    const last = entry.at(-1) ?? '';
    return STYLE_LETTERS.has(last) ? last : 'd';
  });
}

/** The named attributes of an attribute line (`cols="1,l"`), read in order, so a name inside a quoted value is none. */
function namedAttributes(line: string): ReadonlyMap<string, string> {
  const named = new Map<string, string>();
  for (const match of line.matchAll(/(?<![\w-])([\w-]+)[ \t]*=[ \t]*(?:"([^"]*)"|'([^']*)'|([^\s"',\]][^,\]]*)?)/g)) {
    named.set(match[1], (match[2] ?? match[3] ?? match[4] ?? '').trim());
  }
  return named;
}

/** What an attribute line (`[source,bash]`, `[cols="1,l", options="header"]`) says about the block below it, merged into what earlier lines said. */
function readBlockAttributes(line: string, pending: PendingAttributes | null): PendingAttributes | null {
  const first = line.startsWith('[') ? line.slice(1).split(/[,\]]/, 1)[0].trim() : '';
  // A named attribute (`cols="1,l"`) is not a style; a style may carry shorthands (`source#id.role`).
  const style = first.includes('=') ? null : (/^[A-Za-z][\w-]*/.exec(first)?.[0] ?? null);
  const named = namedAttributes(line);
  const cols = named.get('cols') ?? null;
  const writtenSeparator = named.get('separator') ?? null;
  const separator = writtenSeparator === String.raw`\t` ? '\t' : writtenSeparator;
  const format = named.get('format') ?? null;
  const options = new Set((named.get('options') ?? named.get('opts') ?? '').split(',').map((option) => option.trim()));
  const noHeader = line.includes('%noheader') || options.has('noheader');
  const header = /%header(?![\w-])/.test(line) || options.has('header');
  if (style === null && cols === null && separator === null && format === null && !noHeader && !header) return pending;
  return {
    style: style ?? pending?.style ?? null,
    cols: cols ?? pending?.cols ?? null,
    header: noHeader ? false : (header ? true : (pending?.header ?? null)),
    // The tokenizer follows one-character separators only; `\t` names a tab.
    separator: separator !== null && [...separator].length === 1 ? separator : (pending?.separator ?? null),
    format: format ?? pending?.format ?? null,
  };
}

/** The line the input stands at the start of, without its newline. */
function readLine(input: InputStream, from = 0): { text: string; end: number } {
  let text = '';
  let offset = from;
  for (; offset - from < 4000; offset++) {
    const code = input.peek(offset);
    if (code === -1 || code === 10) break;
    text += String.fromCodePoint(code);
  }
  return { text, end: offset };
}

/** True when a table line starts a cell: its separator, or a specifier then the separator, at its start. */
function startsCell(line: string, separator: string): boolean {
  const at = line.indexOf(separator);
  return at !== -1 && parseCellSpec(line.slice(0, at).trim()) !== null;
}

/** How many columns a line's cells fill: each separator a cell, with its specifier's span and copies. */
function countCells(line: string, separator: string): number {
  let count = 0;
  let previous = 0;
  for (let at = line.indexOf(separator); at !== -1; at = line.indexOf(separator, at + 1)) {
    if (at > 0 && line[at - 1] === '\\') continue;
    const before = line.slice(previous, at);
    const run = /(?:^|[ \t])(\S*)$/.exec(before)?.[1] ?? '';
    const spec = parseCellSpec(run) ?? parseCellSpec('');
    count += spec === null ? 1 : spec.factor * spec.colspan;
    previous = at + 1;
  }
  return count;
}

/**
 * Open a table at its `|===` line: its columns come from the pending `cols` attribute, else from the
 * cells on its first line, and its header row from `%header`/`%noheader`, else from Asciidoctor's
 * implicit rule: a line right under the fence, followed by a blank line and then a new cell. A `!===` table nested in a
 * cell (`nested`) separates its cells with `!`.
 */
function openTableFrame(input: InputStream, fence: string, attributes: PendingAttributes | null, nested: boolean): TableFrame {
  // A `!===` table in a cell is a nested table, whose cells `!` separates.
  const separator = attributes?.separator ?? (nested && fence.startsWith('!') ? '!' : '|');
  let { end } = readLine(input);
  let first: string | null = null;
  let afterFirst: string | null = null;
  let blankBeforeFirst = false;
  let blankAfterFirst = false;
  for (let lines = 0; lines < 200 && input.peek(end) !== -1; lines++) {
    const line = readLine(input, end + 1);
    end = line.end;
    if (first === null) {
      if (line.text.trim() === '') blankBeforeFirst = true;
      else first = line.text;
      continue;
    }
    if (line.text.trim() === '') { blankAfterFirst ||= afterFirst === null; continue; }
    afterFirst = line.text;
    break;
  }
  const cols = attributes?.cols ?? null;
  const declared = cols === null ? [] : columnStyles(cols);
  const columns = declared.length > 0 ? declared.length : Math.min(MAX_COLUMNS, Math.max(1, first === null ? 1 : countCells(first, separator)));
  const styles = declared.length > 0 ? declared : Array.from({ length: columns }, () => 'd');
  const implicit = first !== null && !blankBeforeFirst && blankAfterFirst && afterFirst !== null && startsCell(afterFirst, separator) &&
    afterFirst.trim() !== fence;
  return {
    fence, separator, styles,
    header: attributes?.header ?? implicit,
    row: -1, column: columns, cells: 0, covered: styles.map(() => false), below: styles.map(() => 0),
  };
}

/** The separator each data format splits its cells at. */
const DATA_SEPARATORS = new Map([['csv', ','], ['tsv', '\t'], ['dsv', ':']]);

/**
 * Open a table of delimited data at its fence line: its columns come from the pending `cols` attribute,
 * else from the first row, which is the header row when an option says so or, right under the fence, when
 * a blank line follows it.
 */
function openDataTableFrame(input: InputStream, fence: string, attributes: PendingAttributes | null, quoted: boolean): DataTableFrame {
  const separator = attributes?.separator ?? DATA_SEPARATORS.get(attributes?.format ?? '') ?? (quoted ? ',' : ':');
  const format = { fence, separator, quoted };
  let start = readLine(input).end + 1;
  let isUnderFence = true;
  for (let lines = 0; lines < 200 && input.peek(start - 1) !== -1; lines++) {
    const { text, end } = readLine(input, start);
    const isComment = isCommentLine(input, start) || directiveAt(input, start) !== null;
    if (!isComment && text.trim() !== '') break;
    if (!isComment) isUnderFence = false;
    start = end + 1;
  }
  const row = readDataRow(input, format, start);
  let next = row.end + 1;
  while (input.peek(next - 1) !== -1 && (isCommentLine(input, next) || directiveAt(input, next) !== null)) next = readLine(input, next).end + 1;
  const isBlankBelow = input.peek(row.end) !== -1 && input.peek(next) !== -1 && readLine(input, next).text.trim() === '';
  const declared = columnStyles(attributes?.cols ?? '');
  const styles = declared.length > 0 ? declared : Array.from({ length: Math.min(MAX_COLUMNS, row.cells) }, () => 'd');
  return { ...format, styles, header: attributes?.header ?? (isUnderFence && !row.isWrapped && isBlankBelow), row: 0, column: 0 };
}

/** The fence line an opening table token spans: the `|===` line at the input's start, or the canonical one. */
function readTableFence(input: InputStream): string {
  if (input.peek(0) !== 124 && input.peek(0) !== 33) return '|===';
  const { text } = readLine(input);
  return text.trimEnd();
}

/**
 * The fence line an opening fence token spans: the run of its fence character at the input's start.
 * Error recovery shifts a zero-length fence where the text holds none (even at the end of input, where
 * every peek is -1), so a token that does not start on its own fence character is the canonical fence.
 */
function readFence(input: InputStream, canonical: string): string {
  const fenceChar = canonical.codePointAt(0);
  if (input.peek(0) !== fenceChar) return canonical;
  let length = 0;
  while (input.peek(length) === fenceChar) length++;
  return canonical[0].repeat(length);
}

/** Whether a list's kind is a description list's. */
function isTermSeparator(marker: string): boolean {
  return marker.startsWith('::') || marker === ';;';
}

/** The styles that make the paragraph below them a block; under any other it is an item's text. */
const BLOCK_STYLES = new Set(['quote', 'verse', 'abstract', 'partintro', 'example', 'sidebar', 'open', 'source', 'listing',
  'literal', 'pass', 'comment', 'normal', 'NOTE', 'TIP', 'WARNING', 'IMPORTANT', 'CAUTION']);

/**
 * The lists open for a block below attribute lines that stand right under an item's text: the lines end
 * a description list, while a bulleted or numbered item goes on.
 */
function listBelowMetadata(list: ListChain, style: string | null): ListChain {
  if (!isMetadata(list)) return list;
  const firstTerm = list.markers.findIndex((marker) => isTermSeparator(marker));
  const markers = firstTerm === -1 ? list.markers : list.markers.slice(0, firstTerm);
  if (markers.length === 0) return NO_LIST;
  const isBlock = markers.length < list.markers.length || (style !== null && BLOCK_STYLES.has(style));
  return { state: isBlock ? LIST_ATTACHED : LIST_WRAPPED, markers };
}

/** Whether attribute lines stand right above, straight under an item's text. */
function isMetadata(list: ListChain): boolean {
  return list.state === LIST_METADATA || list.state === LIST_TEXT_METADATA;
}

/** Whether the attribute lines above stand right under a bulleted or numbered item, which takes them in as text. */
function isItemMetadata(list: ListChain): boolean {
  return isMetadata(list) && !isTermSeparator(list.markers.at(-1) ?? '::');
}

/** Whether a `+` attaches the next block to an item. */
function isAttaching(state: number): boolean {
  return state === LIST_ATTACHING || state === LIST_ATTACHING_LED || state === LIST_ATTACHING_AFTER_BLANK;
}

/** What a block opening at the current level keeps of its lists: they stay open only when a `+` attaches it. */
function enteredList(list: ListChain): ListChain {
  return isAttaching(list.state) ? { ...list, state: LIST_ATTACHING } : NO_LIST;
}

/** The lists open after a block closes, from those kept when it opened. */
function leftList(list: ListChain): ListChain {
  return list.state === LIST_ATTACHING ? { ...list, state: LIST_OPEN } : NO_LIST;
}

/** Whether nothing follows the term separator (`::`, `;;`) at the input on its line. */
function endsTermLine(input: InputStream): boolean {
  let end = 0;
  while (input.peek(end) === 58 || input.peek(end) === 59) end++;
  while (input.peek(end) === 32 || input.peek(end) === 9) end++;
  return input.peek(end) === 10 || input.peek(end) === -1;
}

/** The lists open after an item's marker: one of the same kind goes on, closing those inside it; else a new one opens. */
function markedList(list: ListChain, marker: string | null): ListChain {
  if (marker === null) return { ...list, state: LIST_OPEN };
  const at = list.markers.indexOf(marker);
  return { state: LIST_OPEN, markers: [...(at === -1 ? list.markers : list.markers.slice(0, at)), marker] };
}

/**
 * Build the block-context tracker bound to a term-id map, mirroring the tokenizer's own
 * `createBlockTokenLogic` split: the ids come from the generated parser, so the logic that reads them
 * stays free of the generated ESM and is shared verbatim with the grammar test harness.
 *
 * @param T - The term table (external token name → id).
 * @param start - The header state the text starts in.
 * @returns The tracker the grammar's `@context` declaration binds.
 */
export function createBlockContextLogic(T: Record<string, number>, start = HEADER_START): ContextTracker<BlockContext> {
  const {
    docTitleToken, setextDocTitleToken, setextUnderlineToken, attrEntryToken, commentLineToken, blankLineToken, blockAttrToken, blockAnchorToken, stemAttrToken,
    authorLineToken, revisionLineToken, blockTitleToken, blockColsToken,
    exampleDelim, sidebarDelim, quoteDelim, openDelim, tableDelim,
    exampleEndDelim, sidebarEndDelim, quoteEndDelim, openEndDelim, tableEndDelim,
    listingDelim, literalDelim, passthroughDelim, commentBlockDelim, csvTableDelim, dsvTableDelim,
    listContinuationToken, attachedContinuationToken, itemAttributeToken, verbatimParagraphToken,
    dataCellMark, dataRowEndToken,
    conditionalToken, diagramDeclToken, admonAttrToken, admonNoteAttrToken, admonTipAttrToken, admonWarningAttrToken,
    admonImportantAttrToken, admonCautionAttrToken,
  } = T;
  const continuations = new Set([listContinuationToken, attachedContinuationToken]);
  // The lines that describe the block below rather than start it, and those resolved before it is read.
  // A comment is not one of them: a delimited block below it no longer attaches, though text does.
  const leadsBlock = new Set([blockTitleToken, blockAttrToken, blockAnchorToken, stemAttrToken, blockColsToken, diagramDeclToken,
    admonAttrToken, admonNoteAttrToken, admonTipAttrToken, admonWarningAttrToken, admonImportantAttrToken, admonCautionAttrToken,
    attrEntryToken, itemAttributeToken, conditionalToken]);
  const commentLines = new Set([commentLineToken, T.itemCommentToken]);
  const attributeLines = new Set([blockAttrToken, blockAnchorToken, stemAttrToken, blockColsToken, diagramDeclToken,
    admonAttrToken, admonNoteAttrToken, admonTipAttrToken, admonWarningAttrToken, admonImportantAttrToken, admonCautionAttrToken]);
  const sectionTitles = new Set([T.docTitleToken, T.setextDocTitleToken, ...[1, 2, 3, 4, 5].flatMap((level) => [T[`heading${level}Token`], T[`setextHeading${level}Token`]])]);
  const listMarkers = new Set([T.unorderedMarker, T.orderedMarker, T.checkDoneMarker, T.checkTodoMarker,
    T.calloutListMarker, T.descListToken]);

  /**
   * The lists open after a token at the current level. They move on tokens alone: lezer marks a cached
   * node with the context its tokens left, but not with one a reduction leaves.
   */
  function listAfter(before: BlockContext, term: number, input: InputStream | null): ListChain {
    const { list } = before;
    if (listMarkers.has(term)) return markedList(list, input === null ? null : listMarkerKey(input, 0));
    if (term === T.descTermSeparator && input !== null && endsTermLine(input)) return { ...list, state: LIST_BARE_TERM };
    if (isMetadata(list) && input !== null && isLineStart(input) && input.peek(0) !== 10 &&
        term !== blankLineToken && !leadsBlock.has(term) && !commentLines.has(term)) {
      return listBelowMetadata(list, pendingStyle(before));
    }
    const state = listStateAfter(list.state, term, input);
    if (state === list.state) return list;
    return state === LIST_NONE ? NO_LIST : { ...list, state };
  }

  /** The continuation state after a token that is no list marker. */
  function listStateAfter(state: number, term: number, input: InputStream | null): number {
    if (continuations.has(term)) return LIST_ATTACHING;
    if (state === LIST_NONE || input === null) return state;
    // A token inside a line belongs to the line's block.
    if (!isLineStart(input)) return state;
    const isBlank = input.peek(0) === 10 || term === blankLineToken;
    if (isAttaching(state)) {
      if (isBlank) return state === LIST_ATTACHING_AFTER_BLANK ? LIST_NONE : LIST_ATTACHING_AFTER_BLANK;
      if (leadsBlock.has(term)) return state === LIST_ATTACHING ? LIST_ATTACHING_LED : state;
      // Past a comment the item reads on as straight after its text.
      return commentLines.has(term) ? LIST_OPEN : LIST_ATTACHED;
    }
    if (state === LIST_BARE_TERM && (isBlank || term === commentLineToken || term === conditionalToken)) return state;
    if (isBlank) return LIST_AFTER_BLANK;
    if (term === T.continuationLineToken) return state === LIST_ATTACHED ? LIST_ATTACHED : LIST_WRAPPED;
    // An indented literal paragraph below blank lines is the item's still.
    if (term === verbatimParagraphToken && (input.peek(0) === 32 || input.peek(0) === 9)) return LIST_OPEN;
    if (attributeLines.has(term) && state !== LIST_AFTER_BLANK) {
      return state === LIST_OPEN || state === LIST_TEXT_METADATA ? LIST_TEXT_METADATA : LIST_METADATA;
    }
    if (state === LIST_BARE_TERM) return listStateAfterBareTerm(term);
    return state !== LIST_AFTER_BLANK || term === conditionalToken ? state : LIST_NONE;
  }

  /** The continuation state after the line below a term with no text: its definition, unless metadata ends the list. */
  function listStateAfterBareTerm(term: number): number {
    return leadsBlock.has(term) ? LIST_NONE : LIST_OPEN;
  }

  const verbatimFences = new Set([listingDelim, literalDelim, passthroughDelim, commentBlockDelim, csvTableDelim, dsvTableDelim]);
  const opensBlock = new Map([[exampleDelim, '===='], [sidebarDelim, '****'], [quoteDelim, '____'], [openDelim, '--']]);
  const closesBlock = new Set([exampleEndDelim, sidebarEndDelim, quoteEndDelim, openEndDelim, tableEndDelim]);
  const cellMarks = new Set(['cellMark', 'literalCellMark', 'monoCellMark', 'strongCellMark', 'emphasisCellMark',
    'headerCellMark', 'headerStyleCellMark', 'asciidocCellMark'].map((name) => T[name]).filter((term) => term !== undefined));
  // Lines that leave pending block attributes in force: Asciidoctor collects every metadata line, and
  // blank lines between them, before the block they describe, and resolves a directive before that.
  const keepsPending = new Set([blankLineToken, commentLineToken, blockAnchorToken, blockTitleToken,
    attrEntryToken, itemAttributeToken, conditionalToken]);

  /** The header state after a token, from the header state before it. */
  function headerAfter(context: number, term: number): number {
    // Attribute entries and comment lines are transparent wherever the header allows them, exactly
    // as `process_attribute_entries` (which discards comment lines) is called at each step.
    const isHeaderMetadata = term === attrEntryToken || term === commentLineToken;
    switch (context) {
      case HEADER_START: {
        if (term === docTitleToken) return HEADER_AFTER_TITLE;
        if (term === setextDocTitleToken) return HEADER_IN_SETEXT_TITLE;
        // A blank line before the title is not content, so the header is still ahead —
        // `parse_document_header` opens with `reader.skip_blank_lines`. Both spellings of "blank"
        // arrive as `blankLineToken`: the tokenizer claims a truly empty line for it while the
        // context is HEADER_START precisely because the grammar's `nl` has no exported term id here.
        //
        // A block-attribute line (`[#custom-id]`, `[.lead]`, or the anchor `[[custom-id]]`) is likewise not content: Asciidoctor
        // runs `parse_block_metadata_lines` BEFORE it looks for the doctitle and carries the
        // attributes onto the document, so a byline still follows the title under one. A block TITLE
        // is deliberately NOT in this set — `.Caption` above a doctitle makes Asciidoctor abandon
        // header parsing outright (parser.rb, "block title is not allowed above document title"),
        // which is exactly the BODY answer below.
        //
        // Anything else is body: a document whose first block is a paragraph or a section heading
        // has no header.
        const isPreTitleMetadata = isHeaderMetadata || term === blankLineToken || term === blockAttrToken ||
          term === blockAnchorToken;
        return isPreTitleMetadata ? HEADER_START : BODY;
      }
      case HEADER_AFTER_TITLE: {
        if (term === authorLineToken) return HEADER_AFTER_AUTHOR;
        // A blank line ENDS the header here (unlike above it): the title stands alone.
        return isHeaderMetadata ? HEADER_AFTER_TITLE : BODY;
      }
      case HEADER_AFTER_AUTHOR: {
        // The revision line is the last thing the header can offer, so it closes the byline window
        // rather than opening another; the entries that may follow it are already ordinary entries.
        if (term === revisionLineToken) return BODY;
        return isHeaderMetadata ? HEADER_AFTER_AUTHOR : BODY;
      }
      case HEADER_IN_SETEXT_TITLE: {
        // The title's text, then its underline, its second line.
        return term === setextUnderlineToken ? HEADER_AFTER_TITLE : HEADER_IN_SETEXT_TITLE;
      }
      default: {
        return BODY;
      }
    }
  }

  /** The pending block attributes after a token: set by an attribute line, kept by metadata, else dropped. */
  function pendingAfter(state: BlockContext, term: number, input: InputStream | null): PendingAttributes | null {
    if (input === null) return term === blockAttrToken || term === stemAttrToken || keepsPending.has(term) ? state.pending : null;
    if (term === blockAttrToken || term === blockColsToken) return readBlockAttributes(readLine(input).text, state.pending);
    if (term === stemAttrToken) return { style: 'stem', cols: null, header: null, separator: null, format: null };
    if (keepsPending.has(term) && !(term === blankLineToken && isItemMetadata(state.list))) return state.pending;
    // A token inside a line (a block title's inline markup) leaves them; a line starting anything
    // else, or an empty line's newline, is the block they describe or a blank line between.
    const atLineStart = isLineStart(input);
    // A blank line ends the item that took the lines in as its text, and they describe nothing after it.
    if (atLineStart && input.peek(0) === 10 && isItemMetadata(state.list)) return null;
    if (!atLineStart || input.peek(0) === 10) return state.pending;
    return null;
  }

  /** Whether the token leaves the parse in a verse paragraph: from its first line up to a blank line, a `+` or an item. */
  function isInVerseAfter(before: BlockContext, term: number, pending: PendingAttributes | null, input: InputStream | null): boolean {
    if (input !== null && isLineStart(input) &&
        (input.peek(0) === 10 || term === blankLineToken || listMarkers.has(term) || continuations.has(term))) return false;
    return before.inVerse || (pendingStyle(before) === 'verse' && pending === null && !sectionTitles.has(term));
  }

  return new ContextTracker<BlockContext>({
    start: headerContext(start),
    shift(context, term, _stack, input) {
      const state = context;
      const { frames } = state;
      const stream = input ?? null;
      // Only a line's first token moves the header: the document title's inline text and its newline
      // belong to the title line.
      const midLine = stream !== null && !isLineStart(stream);
      const header = frames.length === 0 && !midLine ? headerAfter(state.header, term) : state.header;
      // A verbatim fence opens its block, or closes the open one (a zero-width closer reads no line).
      if (verbatimFences.has(term)) {
        // Without the input (a tracker driven by term alone) the fence is unknown: any fence closes.
        // A Markdown code fence closes on a bare ``` whatever language opened it.
        const line = stream === null ? '' : readLine(stream).text.trimEnd();
        const fence = state.verbatim === null ? (line.startsWith('```') ? '```' : line) : null;
        const isData = term === csvTableDelim || term === dsvTableDelim;
        // An attribute line right under a bulleted or numbered item's text is read as that text.
        const attributes = isItemMetadata(state.list) ? null : state.pending;
        const opened = fence !== null && isData && stream !== null
          ? openDataTableFrame(stream, fence, attributes, term === csvTableDelim) : fence;
        const list = fence === null ? leftList(state.list) : enteredList(state.list);
        // A comment block is dropped, so the attributes above it still describe the block below.
        const pending = term === commentBlockDelim ? state.pending : null;
        return contextOf(frames.length === 0 ? BODY : state.header, frames, pending, opened, list, state.outerLists);
      }
      // Nothing inside a verbatim block's body is a block.
      if (state.verbatim !== null) {
        const table = openDataTable(state);
        if (table === null || (term !== dataCellMark && term !== dataRowEndToken)) return state;
        const isRowFull = table.column + 1 >= table.styles.length;
        const next = { ...table, row: isRowFull ? 1 : table.row, column: isRowFull ? 0 : table.column + 1 };
        return contextOf(state.header, frames, state.pending, next, state.list, state.outerLists);
      }
      const canonical = opensBlock.get(term);
      if (canonical !== undefined) {
        return contextOf(BODY, [...frames, readFence(input, canonical)], null, null, NO_LIST,
          [...state.outerLists, enteredList(state.list)]);
      }
      if (term === tableDelim) {
        // An attribute line right under a bulleted or numbered item's text is read as that text.
        const { list } = state;
        const attributes = isItemMetadata(list) ? null : state.pending;
        const table = openTableFrame(input, readTableFence(input), attributes,
          frames.some((frame) => typeof frame !== 'string'));
        return contextOf(BODY, [...frames, table], null, null, NO_LIST, [...state.outerLists, enteredList(state.list)]);
      }
      if (closesBlock.has(term)) {
        return contextOf(BODY, frames.slice(0, -1), null, null, leftList(state.outerLists.at(-1) ?? NO_LIST),
          state.outerLists.slice(0, -1));
      }
      const innermost = frames.at(-1);
      if (cellMarks.has(term) && innermost !== undefined && typeof innermost !== 'string') {
        const spec = parseCellSpec(readCellSpecText(input, innermost.separator)) ?? { factor: 1, colspan: 1, rowspan: 1, style: null };
        return contextOf(BODY, [...frames.slice(0, -1), placeCell(innermost, spec)], null, null, NO_LIST, state.outerLists);
      }
      const pending = pendingAfter(state, term, stream);
      const list = listAfter(state, term, stream);
      // Most tokens change nothing: keep the very same context rather than build and hash a new one.
      const inVerse = isInVerseAfter(state, term, pending, stream);
      if (header === state.header && pending === state.pending && list === state.list && inVerse === state.inVerse) return state;
      return contextOf(header, frames, pending, state.verbatim, list, state.outerLists, inVerse);
    },
    // Kept strict (the default) so a cached tree node from a different header position, block depth,
    // table column or pending block attributes is never reused during an incremental reparse.
    hash: (context) => context.hash,
  });
}

/** The specifier text a cell-mark token spans: everything before its separator. */
function readCellSpecText(input: InputStream, separator: string): string {
  const { text } = readLine(input);
  const at = text.indexOf(separator);
  return at === -1 ? '' : text.slice(0, at);
}

/**
 * Build the context tracker for text nested in a formatting span. No block opens in it, so its context
 * never changes; it only names the char at the text's ends, which the nested parse cannot see.
 *
 * @param edge - The char outside the text.
 * @returns The tracker for the nested parser.
 */
export function createNestedContext(edge: number): ContextTracker<BlockContext> {
  const start: BlockContext = { ...headerContext(BODY), edge };
  return new ContextTracker<BlockContext>({ start, hash: (context) => context.hash });
}
