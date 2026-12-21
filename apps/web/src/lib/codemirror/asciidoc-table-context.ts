import { StateField, type EditorState } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import type { SyntaxNode } from '@lezer/common';
import { COLS_ATTRIBUTE_RE } from './table-columns';
import { CELL_SEPARATOR_RE } from './asciidoc-table-operations';

/** Table position and shape context derived from the syntax tree at the cursor. */
export interface TableContext {
  /** Document offset where the table block starts. */
  tableFrom: number;
  /** Document offset where the table block ends. */
  tableTo: number;
  /** Zero-based index of the body row containing the cursor (-1 not possible; 0 = first body row). */
  cursorRowIndex: number;
  /** Zero-based index of the column containing the cursor. */
  cursorColumnIndex: number;
  /** Total number of body rows in the table (header rows not counted). */
  rowCount: number;
  /** Total number of columns in the table. */
  columnCount: number;
  /** The `[cols=…]` line that describes the table, without its newline; `null` when none does. */
  colsLine: { from: number; to: number } | null;
  /** Whether the table has a leading `[cols=...]` attribute line. */
  hasColSpec: boolean;
  /** True when the cursor is inside a header row (before the blank-line separator). */
  isInHeader: boolean;
  /** Whether the table has a header row, which the row counts above leave out. */
  hasHeader: boolean;
}

/**
 * Reports whether a table's leading `[...]` block-attribute line marks the first row as a header via
 * the explicit `options="header"` long form or the `%header` / `[header,…]` shorthands. Only the text
 * fallback of {@link parseTableContext} uses it: in the editor the parse decides, as it does for the
 * header-cell decoration.
 */
export function tableHasExplicitHeader(attributeLine: string): boolean {
  return /options\s*=\s*"[^"]*\bheader\b/i.test(attributeLine) || /(?:\[|,|%)\s*header\b/i.test(attributeLine);
}

/**
 * Parses table structure and cursor position from the raw table text.
 *
 * @param text - The table block text (the `|===…|===` slice; may start with a `[...]` attribute line).
 * @param cursorOffset - Cursor offset relative to `text`.
 * @param header - Whether the table's first row is its header row, as the parse decided it (the field
 *   reads it off the first cell's node, the same node the header-cell decoration bolds); `undefined`
 *   falls back to reading the text alone: an inline `[%header]` first line, or a blank line after the
 *   first rows.
 * @returns The cursor's row and column and the table's shape, or `null` when the table has no rows.
 */
export function parseTableContext(
  text: string,
  cursorOffset: number,
  header?: boolean,
): Omit<TableContext, 'tableFrom' | 'tableTo' | 'colsLine'> | null {
  const lines = text.split('\n');
  let hasColSpec = false;
  let startLineIndex = 0;

  if (lines[0]?.startsWith('[')) {
    hasColSpec = true;
    startLineIndex = 1;
  }
  // An explicit header option (`[%header]` / `options="header"`) marks the first content row as a
  // header even without a blank-line separator after it (applied post-classification below). The
  // option may be passed by the caller (production: attr line is outside the TableBlock node) or be
  // present inline in `text` (a `[...]` first line, as in direct-call tests).
  const explicitHeader = header ?? (hasColSpec && tableHasExplicitHeader(lines[0] ?? ''));

  // Identify which line number the cursor is on.
  let cursorLine = -1;
  let charOffset = 0;
  for (const [index, line] of lines.entries()) {
    const lineStart = charOffset;
    const lineEnd = charOffset + line.length;
    if (cursorOffset >= lineStart && cursorOffset <= lineEnd) cursorLine = index;
    charOffset += line.length + 1;
  }

  // Separate header rows from body rows, tracking both text and line indices.
  // Using line indices (not text content) prevents misidentification when two rows
  // have identical text — indexOf on text would always return the first match.
  const headerLines: string[] = [];
  const bodyLines: string[] = [];
  const headerLineIndices: number[] = [];
  const bodyLineIndices: number[] = [];
  let foundHeaderSeparator = false;

  for (let index = startLineIndex + 1; index < lines.length; index++) {
    const line = lines[index];
    if (line.startsWith('|===')) break;
    if (!foundHeaderSeparator && line.trim() === '') {
      foundHeaderSeparator = true;
      continue;
    }
    if (line.trim() !== '') {
      if (foundHeaderSeparator) {
        bodyLines.push(line);
        bodyLineIndices.push(index);
      } else {
        headerLines.push(line);
        headerLineIndices.push(index);
      }
    }
  }

  // An explicit header option with NO blank-line separator: promote the first content row to the
  // header set and treat the rest as body, so this parser agrees with the header-cell decoration.
  // Only when there is a body row to keep (a lone header row stays a single completable body row).
  if (explicitHeader && !foundHeaderSeparator && headerLines.length > 1) {
    bodyLines.push(...headerLines.slice(1));
    bodyLineIndices.push(...headerLineIndices.slice(1));
    headerLines.length = 1;
    headerLineIndices.length = 1;
    foundHeaderSeparator = true;
  }

  // A table the parse says has no header row reads every row as a body row, blank line or not.
  // (Every row moves to the body side and the header side stays empty.)
  if (header === false && foundHeaderSeparator) {
    bodyLines.unshift(...headerLines);
    bodyLineIndices.unshift(...headerLineIndices);
    headerLines.length = 0;
    headerLineIndices.length = 0;
  }

  // For tables without a header/body separator every content row is a body row.
  const effectiveBodyLines = foundHeaderSeparator ? bodyLines : headerLines;
  const effectiveBodyLineIndices = foundHeaderSeparator ? bodyLineIndices : headerLineIndices;
  const effectiveHeaderLineIndices = foundHeaderSeparator ? headerLineIndices : [];

  if (effectiveBodyLines.length === 0) return null;

  const rowCount = effectiveBodyLines.length;
  const allContentLines = [...(foundHeaderSeparator ? headerLines : []), ...effectiveBodyLines];
  const columnCount = allContentLines.length === 0
    ? 0
    : Math.max(...allContentLines.map((line) => line.split(CELL_SEPARATOR_RE).length - 1));

  // Determine cursor row index and column using line numbers, not text matching.
  let cursorRowIndex = 0;
  let cursorColumnIndex = 0;
  let isInHeader = false;

  if (cursorLine >= 0) {
    const bodyIndex = effectiveBodyLineIndices.indexOf(cursorLine);
    const headerIndex = effectiveHeaderLineIndices.indexOf(cursorLine);

    if (bodyIndex !== -1) {
      cursorRowIndex = bodyIndex;
    } else if (headerIndex !== -1) {
      isInHeader = true;
      cursorRowIndex = 0;
    }

    const lineText = lines[cursorLine] ?? '';
    if (lineText.trim() !== '' && !lineText.startsWith('|===') && !lineText.startsWith('[')) {
      const lineStart = text.lastIndexOf('\n', cursorOffset - 1) + 1;
      const cursorInLine = cursorOffset - lineStart;
      const beforeCursor = lineText.slice(0, cursorInLine);
      cursorColumnIndex = beforeCursor.split(CELL_SEPARATOR_RE).length - 2;
      if (cursorColumnIndex < 0) cursorColumnIndex = 0;
    }
  }

  return { cursorRowIndex, cursorColumnIndex, rowCount, columnCount, hasColSpec, isInHeader, hasHeader: effectiveHeaderLineIndices.length > 0 };
}

/** The lines that may stand between a table's `[cols=…]` line and its fence. */
const TABLE_METADATA_NODES = new Set(['TableCols', 'BlockAttributeLine', 'BlockAnchor', 'BlockTitle', 'CommentLine']);

/** The `[cols=…]` line among the metadata right above `table`, if there is one. */
function colsLineAbove(state: EditorState, table: SyntaxNode): { from: number; to: number } | null {
  for (let node = table.prevSibling; node !== null && TABLE_METADATA_NODES.has(node.name); node = node.prevSibling) {
    const line = state.doc.lineAt(node.from);
    if (COLS_ATTRIBUTE_RE.test(line.text) && line.text.startsWith('[')) return { from: line.from, to: line.to };
  }
  return null;
}

/**
 * The table's text as the table operations read it: its `[cols=…]` line, when it has one, then the block.
 *
 * @param state - Editor state asked.
 * @param context - Where the table stands.
 * @returns The text.
 */
export function tableSource(state: EditorState, context: Pick<TableContext, 'tableFrom' | 'tableTo' | 'colsLine'>): string {
  const cols = context.colsLine === null ? '' : `${state.sliceDoc(context.colsLine.from, context.colsLine.to)}\n`;
  return cols + state.sliceDoc(context.tableFrom, context.tableTo);
}

export const tableContextField = StateField.define<TableContext | null>({
  create() {
    return null;
  },

  update(value, tr) {
    if (!tr.docChanged && !tr.selection) return value;

    const cursorPos = tr.state.selection.main.head;
    const tree = syntaxTree(tr.state);
    let found: TableContext | null = null;

    tree.cursor().iterate((node) => {
      // Descend only into the nodes around the cursor: a table may sit inside an example block, a
      // sidebar or another compound block, not only directly under the document.
      if (cursorPos < node.from || cursorPos > node.to) return false;
      if (node.name !== 'TableBlock') return;

      const tableText = tr.state.doc.sliceString(node.from, node.to);
      // The tools count rows and columns by `|`, so a `!===` table is not theirs.
      if (!tableText.startsWith('|')) return false;
      const cursorOffset = cursorPos - node.from;
      // Whether the first row is the header row is the parse's call (attribute lines above a title or
      // blank line, `%noheader`, Asciidoctor's implicit rule), read off the first cell's node — the
      // node the header-cell decoration bolds — so the two always agree.
      // (An `h` column's cells are header cells too, so only the FIRST cell, after the fence, decides.)
      const header = node.node.firstChild?.nextSibling?.name === 'HeaderTableCell';
      const context = parseTableContext(tableText, cursorOffset, header);

      if (context) {
        found = { tableFrom: node.from, tableTo: node.to, colsLine: colsLineAbove(tr.state, node.node), ...context };
      }
      return false; // don't descend into tableBody/tableRow children
    });

    return found;
  },
});
