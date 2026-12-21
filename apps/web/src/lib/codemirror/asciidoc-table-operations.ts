import { COLS_ATTRIBUTE_RE, columnEntries, columnsValue } from './table-columns';

/** Discriminated union result for table mutations that may be blocked by spans or constraints. */
export type TableOpResult<T> =
  | { /** Indicates the operation succeeded. */
  ok: true; /** New table text after the operation. */
  value: T }
  | { /** Indicates the operation was blocked. */
  ok: false; /** Human-readable explanation of why the operation was blocked. */
  reason: string };

/** A single parsed row from an AsciiDoc table. */
export interface ParsedTableRow {
  /** Cell text content in column order. */
  cells: string[];
  /** Raw source lines that produced this row. */
  rawLines: string[];
  /** Blank lines above the row, not counting the one under a header; they may part a cell's paragraphs. */
  blankLinesBefore?: number;
}

/** A fully parsed AsciiDoc table structure. */
export interface ParsedTable {
  /** Opening delimiter (`|===`). */
  openDelim: string;
  /** Full `[cols=...]` attribute line, or null if absent. */
  colSpecLine: string | null;
  /** Parsed column spec values, or null if absent. */
  colSpecEntries: string[] | null;
  /** Rows before the first blank line (header section). */
  headerRows: ParsedTableRow[];
  /** Rows after the first blank line (body section). */
  bodyRows: ParsedTableRow[];
  /** Closing delimiter (`|===`). */
  closeDelim: string;
}

// ── Internal helpers ──────────────────────────────────────────────────────────

/** The `|` that starts a cell; an escaped one is a cell's text. */
export const CELL_SEPARATOR_RE = /(?<!\\)\|/;

/**
 * A cell specifier (`a`, `2+`, `.2+^.>s`) at the end of the text before a separator: past whitespace, or the
 * whole of a line's text before its first cell. `x` in `|x|5` is a cell's text.
 */
const CELL_SPECIFIER_RE = /(?:^|[ \t])((?:(?:\d+(?:\.\d+)?|\.\d+)[+*])?(?:[<^>](?:\.[<^>])?|\.[<^>])?[a-z]?)$/;

function parseCells(line: string): string[] {
  const parts = line.split(CELL_SEPARATOR_RE);
  return parts.slice(1).map((s) => s.trim());
}

function serializeRow(cells: string[]): string {
  return cells.map((c) => `|${c}`).join(' ');
}

/** One cell of a row line: its specifier, if it has one, and its text. */
interface SpecifiedCell {
  specifier: string;
  text: string;
}

/**
 * The cells of a row line with each specifier apart from the text of the cell before it.
 *
 * @param line - A line of the table.
 * @returns What stands before the first cell, and the cells; no cells for a line that goes on with one.
 */
function specifiedCells(line: string): { lead: string; cells: SpecifiedCell[] } {
  const parts = line.split(CELL_SEPARATOR_RE);
  const specifiers = parts.slice(0, -1).map((part, index) => {
    const found = CELL_SPECIFIER_RE.exec(part);
    return found === null || (index > 0 && found.index === 0 && !/^[ \t]/.test(part)) ? '' : found[1];
  });
  const texts = parts.map((part, index) => part.slice(0, part.length - (specifiers[index] ?? '').length).trim());
  return { lead: texts[0], cells: specifiers.map((specifier, index) => ({ specifier, text: texts[index + 1] })) };
}

/** Writes a row line from its lead text and cells. */
function writeCells(lead: string, cells: SpecifiedCell[]): string {
  const row = cells.map(({ specifier, text }) => `${specifier}|${text}`).join(' ');
  return lead === '' ? row : `${lead} ${row}`;
}

function parseColSpecEntries(line: string): string[] | null {
  const found = COLS_ATTRIBUTE_RE.exec(line);
  return found === null ? null : columnEntries(found[1] ?? found[2] ?? found[3]);
}

function colCount(table: ParsedTable): number {
  return Math.max(0, ...[...table.headerRows, ...table.bodyRows].map((row) => row.cells.length));
}

function emptyRow(count: number): ParsedTableRow {
  const cells = Array.from({ length: count }, () => '');
  return { cells, rawLines: [serializeRow(cells)] };
}

/**
 * If `original` ended with `\n` and `result` does not, appends `\n`.
 * All public table operations call this to preserve a document's trailing newline.
 */
function preserveTrailingNewline(original: string, result: string): string {
  return original.endsWith('\n') && !result.endsWith('\n') ? result + '\n' : result;
}

/**
 * Inserts an empty cell (`| `) before the `insertAt`-th `|` in a raw row line.
 * Operating on the raw line (not on trimmed cells) preserves any existing column
 * padding that was added by formatTable.
 */
function insertCellIntoRawLine(rawLine: string, insertAt: number): string {
  const pipes = [...rawLine.matchAll(new RegExp(CELL_SEPARATOR_RE, 'g'))].map((match) => match.index);
  const insertPos = insertAt < pipes.length ? pipes[insertAt] : rawLine.length;
  return rawLine.slice(0, insertPos) + '| ' + rawLine.slice(insertPos);
}

/**
 * Removes the cell at `columnIndex` from a raw row line, from its opening `|`
 * up to (but not including) the next `|`.  Preserves spacing of other columns.
 */
function removeCellFromRawLine(rawLine: string, columnIndex: number): string {
  const pipes = [...rawLine.matchAll(new RegExp(CELL_SEPARATOR_RE, 'g'))].map((match) => match.index);
  if (columnIndex >= pipes.length) return rawLine;
  const start = pipes[columnIndex];
  const end = pipes[columnIndex + 1] ?? rawLine.length;
  return rawLine.slice(0, start) + rawLine.slice(end);
}

// ── parseTable ────────────────────────────────────────────────────────────────

/** Parses AsciiDoc table text into a structured representation. */
export function parseTable(text: string): ParsedTable {
  const lines = text.split('\n');
  let index = 0;

  let colSpecLine: string | null = null;
  let colSpecEntries: string[] | null = null;

  if (lines[index]?.startsWith('[')) {
    colSpecLine = lines[index];
    colSpecEntries = parseColSpecEntries(colSpecLine);
    index++;
  }

  const openDelim = lines[index++] ?? '|===';

  let closeIndex = lines.length - 1;
  while (closeIndex > index && lines[closeIndex].trim() === '') closeIndex--;
  const closeDelim = lines[closeIndex] ?? '|===';

  const middle = lines.slice(index, closeIndex);
  const firstEmpty = middle.findIndex((l) => l.trim() === '');

  let headerRows: ParsedTableRow[];
  let bodyLines: string[];

  if (firstEmpty === -1) {
    headerRows = [];
    bodyLines = middle;
  } else {
    headerRows = middle
      .slice(0, firstEmpty)
      .filter((l) => l.trim() !== '')
      .map((l) => ({ cells: parseCells(l), rawLines: [l] }));
    // The blank line under a header is written with it; one with no row above it is the body's.
    bodyLines = middle.slice(headerRows.length > 0 ? firstEmpty + 1 : firstEmpty);
  }

  const bodyRows: ParsedTableRow[] = [];
  let blankLinesBefore = 0;
  for (const line of bodyLines) {
    if (line.trim() === '') {
      blankLinesBefore++;
      continue;
    }
    bodyRows.push({ cells: parseCells(line), rawLines: [line], blankLinesBefore });
    blankLinesBefore = 0;
  }

  return { openDelim, colSpecLine, colSpecEntries, headerRows, bodyRows, closeDelim };
}

// ── serializeTable ────────────────────────────────────────────────────────────

/** Serializes a ParsedTable back into AsciiDoc table text. */
export function serializeTable(table: ParsedTable): string {
  const parts: string[] = [];

  if (table.colSpecLine !== null) {
    // The line keeps its other attributes, and its own spelling of `cols` while the columns stay the same.
    const value = table.colSpecEntries === null ? null : columnsValue(table.colSpecEntries);
    const written = parseColSpecEntries(table.colSpecLine);
    const same = value === null || (written !== null && columnsValue(written) === value);
    parts.push(same ? table.colSpecLine : table.colSpecLine.replace(COLS_ATTRIBUTE_RE, () => `cols="${value}"`));
  }

  parts.push(table.openDelim);

  for (const row of table.headerRows) parts.push(row.rawLines[0] ?? serializeRow(row.cells));
  if (table.headerRows.length > 0) parts.push('');
  for (const row of table.bodyRows) parts.push(...Array.from({ length: row.blankLinesBefore ?? 0 }, () => ''), row.rawLines[0] ?? serializeRow(row.cells));

  parts.push(table.closeDelim);
  return parts.join('\n');
}

// ── checkSpanConflict ─────────────────────────────────────────────────────────

/** Returns true if `columnIndex` (or `targetIndex`) is covered by a spanning cell in `tableText`. */
export function checkSpanConflict(
  tableText: string,
  columnIndex: number,
  targetIndex?: number,
): boolean {
  const lines = tableText.split('\n');

  for (const line of lines) {
    if (line.startsWith('|===') || line.startsWith('[') || line.trim() === '') continue;

    // Scan each `|` in the row to compute column positions and detect span markers.
    // A span marker immediately precedes `|` in the form: N+ (possibly with alignment <,>,^)
    // e.g. '2+|', '^2+|', '>3+|'
    let colPos = 0;
    for (let index = 0; index < line.length; index++) {
      if (line[index] !== '|' || line[index - 1] === '\\') continue;

      // Extract up to 20 chars before this | to find a span specifier
      const before = line.slice(Math.max(0, index - 20), index);
      const spanMatch = before.match(/(?<!\d)(\d+)\+[<>^.]*$/);
      const span = spanMatch ? Number.parseInt(spanMatch[1], 10) : 1;

      // Only spanning cells (span > 1) create conflicts
      if (span > 1) {
        for (let s = 0; s < span; s++) {
          const col = colPos + s;
          if (col === columnIndex) return true;
          if (targetIndex !== undefined && col === targetIndex) return true;
        }
      }

      colPos += span;
    }
  }

  return false;
}

// ── row numbering ─────────────────────────────────────────────────────────────

/**
 * Makes the parsed table's body agree with the caller's reading of its header: a blank line alone makes no
 * header under `%noheader`, and `%header` makes one with no blank line.
 *
 * @param table - The parsed table, whose header rows move to its body when it has no header.
 * @param hasHeader - Whether the table has a header row; `undefined` keeps the blank line's answer.
 * @returns The position in `table.bodyRows` of the first row that is not the header.
 */
function firstBodyRow(table: ParsedTable, hasHeader: boolean | undefined): number {
  if (hasHeader === false && table.headerRows.length > 0) {
    const [first] = table.bodyRows;
    if (first !== undefined) first.blankLinesBefore = (first.blankLinesBefore ?? 0) + 1;
    table.bodyRows.unshift(...table.headerRows);
    table.headerRows = [];
  }
  return hasHeader === true && table.headerRows.length === 0 ? 1 : 0;
}

/** Gives the row that becomes the table's first the blank lines above the one that was. */
function moveBlankLines(from: ParsedTableRow | undefined, to: ParsedTableRow): void {
  if (from === undefined) return;
  to.blankLinesBefore = from.blankLinesBefore;
  from.blankLinesBefore = 0;
}

// ── addRow ────────────────────────────────────────────────────────────────────

/**
 * Inserts an empty row after a body row.
 *
 * @param tableText - The table's text.
 * @param afterIndex - The body row the new one follows; -1 inserts before all body rows.
 * @param hasHeader - Whether the table has a header row, as the parse decided it; without it, the rows above
 *   the first blank line are the header.
 * @returns The table's text with the row in it.
 */
export function addRow(tableText: string, afterIndex: number, hasHeader?: boolean): string {
  const table = parseTable(tableText);
  const cols = colCount(table);
  const newRow = emptyRow(cols);
  const at = firstBodyRow(table, hasHeader) + afterIndex + 1;
  if (at === 0) moveBlankLines(table.bodyRows[0], newRow);
  table.bodyRows.splice(at, 0, newRow);
  return preserveTrailingNewline(tableText, serializeTable(table));
}

// ── removeRow ─────────────────────────────────────────────────────────────────

/**
 * Removes a body row, unless it is the last one.
 *
 * @param tableText - The table's text.
 * @param rowIndex - The body row to remove.
 * @param hasHeader - Whether the table has a header row, as for {@link addRow}.
 * @returns The table's text without the row, or why it stays.
 */
export function removeRow(tableText: string, rowIndex: number, hasHeader?: boolean): TableOpResult<string> {
  const table = parseTable(tableText);
  const first = firstBodyRow(table, hasHeader);
  if (table.bodyRows.length - first <= 1) {
    return { ok: false, reason: 'Cannot remove the last row' };
  }
  const headless = table.headerRows.length === 0 && first === 0 && (table.bodyRows[1].blankLinesBefore ?? 0) === 0;
  const [removed] = table.bodyRows.splice(first + rowIndex, 1);
  if (first + rowIndex === 0) moveBlankLines(removed, table.bodyRows[0]);
  // A blank line that comes to stand under the first row would make that row a header.
  const second = table.bodyRows[1];
  if (headless && second !== undefined && second.cells.length > 0) second.blankLinesBefore = 0;
  return { ok: true, value: preserveTrailingNewline(tableText, serializeTable(table)) };
}

// ── rows over several lines ───────────────────────────────────────────────────

/** Why the column tools leave a table alone whose rows are not each on one line. */
export const ROWS_OVER_LINES_REASON = 'Each row must be on a line of its own';

/** A specifier that makes its cell reach into the rows below. */
const ROWSPAN_RE = /^\d*\.\d+\+/;

/**
 * Whether a table's rows run over several lines (one cell per line, say), or a cell reaches into the row below.
 * The column tools number columns by the cells of a line, so there they would change the wrong cells. A single
 * short line is no such row: nothing beside it completes it.
 *
 * @param tableText - The table's text.
 * @returns `true` when two neighbouring lines fit into one row, or a cell spans rows.
 */
export function rowsRunOverLines(tableText: string): boolean {
  const table = parseTable(tableText);
  const lines = [...table.headerRows, ...table.bodyRows]
    .map((row) => specifiedCells(row.rawLines[0] ?? '').cells)
    .filter((cells) => cells.length > 0);
  if (lines.some((cells) => cells.some(({ specifier }) => ROWSPAN_RE.test(specifier)))) return true;
  const widths = lines.map((cells) =>
    cells.reduce((width, { specifier }) => width + Number(/^(\d+)[+*]/.exec(specifier)?.[1] ?? 1), 0));
  const columns = Math.max(table.colSpecEntries?.length ?? 0, ...widths);
  return widths.some((width, index) => index > 0 && widths[index - 1] + width <= columns);
}

// ── addColumn ─────────────────────────────────────────────────────────────────

/** Inserts an empty column before (`before=true`) or after (`before=false`) `atIndex`; a table whose rows run over lines stays as it is. */
export function addColumn(tableText: string, atIndex: number, before: boolean): string {
  if (rowsRunOverLines(tableText)) return tableText;
  const table = parseTable(tableText);
  const insertAt = before ? atIndex : atIndex + 1;

  for (const row of [...table.headerRows, ...table.bodyRows]) {
    const originalRawLine = row.rawLines[0] ?? serializeRow(row.cells);
    row.cells.splice(insertAt, 0, '');
    row.rawLines = [insertCellIntoRawLine(originalRawLine, insertAt)];
  }

  if (table.colSpecEntries !== null) {
    table.colSpecEntries.splice(insertAt, 0, '1');
  }

  return preserveTrailingNewline(tableText, serializeTable(table));
}

// ── removeColumn ──────────────────────────────────────────────────────────────

/** Removes the column at `columnIndex`, or returns an error if blocked by spans or only one column remains. */
export function removeColumn(tableText: string, columnIndex: number): TableOpResult<string> {
  const table = parseTable(tableText);

  if (colCount(table) <= 1) {
    return { ok: false, reason: 'Cannot remove the last column' };
  }

  if (rowsRunOverLines(tableText)) return { ok: false, reason: ROWS_OVER_LINES_REASON };

  if (checkSpanConflict(tableText, columnIndex)) {
    return { ok: false, reason: `Column ${columnIndex + 1} is affected by a spanning cell` };
  }

  for (const row of [...table.headerRows, ...table.bodyRows]) {
    const originalRawLine = row.rawLines[0] ?? serializeRow(row.cells);
    row.cells.splice(columnIndex, 1);
    row.rawLines = [removeCellFromRawLine(originalRawLine, columnIndex)];
  }

  if (table.colSpecEntries !== null) {
    table.colSpecEntries.splice(columnIndex, 1);
  }

  return { ok: true, value: preserveTrailingNewline(tableText, serializeTable(table)) };
}

// ── moveColumn ────────────────────────────────────────────────────────────────

/** Swaps column `fromIndex` with its left or right neighbor, or returns an error if blocked. */
export function moveColumn(
  tableText: string,
  fromIndex: number,
  direction: 'left' | 'right',
): TableOpResult<string> {
  const table = parseTable(tableText);
  const cols = colCount(table);

  if (cols <= 1) {
    return { ok: false, reason: 'Cannot move the only column' };
  }

  if (rowsRunOverLines(tableText)) return { ok: false, reason: ROWS_OVER_LINES_REASON };

  const toIndex = direction === 'left' ? fromIndex - 1 : fromIndex + 1;

  if (toIndex < 0 || toIndex >= cols) {
    return { ok: false, reason: `Cannot move column ${fromIndex + 1} ${direction}` };
  }

  if (checkSpanConflict(tableText, fromIndex)) {
    return { ok: false, reason: `Column ${fromIndex + 1} is affected by a spanning cell` };
  }

  if (checkSpanConflict(tableText, toIndex)) {
    return { ok: false, reason: `Column ${toIndex + 1} is affected by a spanning cell` };
  }

  for (const row of [...table.headerRows, ...table.bodyRows]) {
    // A specifier goes with its cell, and a line with too few cells to swap stays as written.
    const { lead, cells } = specifiedCells(row.rawLines[0] ?? serializeRow(row.cells));
    if (cells.length <= Math.max(fromIndex, toIndex)) continue;
    [cells[fromIndex], cells[toIndex]] = [cells[toIndex], cells[fromIndex]];
    row.cells = cells.map(({ text }) => text);
    row.rawLines = [writeCells(lead, cells)];
  }

  if (table.colSpecEntries !== null) {
    const temporary = table.colSpecEntries[fromIndex];
    table.colSpecEntries[fromIndex] = table.colSpecEntries[toIndex];
    table.colSpecEntries[toIndex] = temporary;
  }

  return { ok: true, value: preserveTrailingNewline(tableText, serializeTable(table)) };
}

// ── formatTable ───────────────────────────────────────────────────────────────

/** Pads each cell with trailing spaces so all columns align by maximum content width. */
export function formatTable(tableText: string): string {
  const table = parseTable(tableText);
  const all = [...table.headerRows, ...table.bodyRows];

  if (all.length === 0) return tableText;

  // A line that only goes on with a cell above has nothing to align and stays as written.
  const cols = colCount(table);
  const rows = all.map((row) => ({ row, ...specifiedCells(row.rawLines[0] ?? serializeRow(row.cells)) })).filter(({ cells }) => cells.length > 0);
  const widths = Array.from({ length: cols }, (_, column) =>
    Math.max(0, ...rows.map(({ cells }) => [...(cells[column]?.text ?? '')].length)));

  for (const { row, lead, cells } of rows) {
    const padded = cells.map(({ specifier, text }, column) => ({ specifier, text: text + ' '.repeat(Math.max(0, (widths[column] ?? 0) - [...text].length)) }));
    row.rawLines = [writeCells(lead, padded)];
  }

  return preserveTrailingNewline(tableText, serializeTable(table));
}
