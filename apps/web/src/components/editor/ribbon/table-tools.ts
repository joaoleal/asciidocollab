import type { EditorView } from '@codemirror/view';
import {
  AlignJustify, ArrowDownToLine, ArrowLeft, ArrowLeftToLine, ArrowRight, ArrowRightToLine, ArrowUpToLine,
  FoldHorizontal, FoldVertical,
} from 'lucide-react';
import { tableContextField, tableSource, type TableContext } from '@/lib/codemirror/asciidoc-table-context';
import {
  addColumn, addRow, checkSpanConflict, formatTable, moveColumn, removeColumn, removeRow, rowsRunOverLines, ROWS_OVER_LINES_REASON, type TableOpResult,
} from '@/lib/codemirror/asciidoc-table-operations';
import type { RibbonIcon } from './ribbon-tools';

/** One action of the Table tab: it rewrites the table, so it has a reason when unavailable rather than markup. */
export interface TableTool {
  /** Stable key of the action. */
  id: string;
  /** Today's name of the action, which is also its accessible name. */
  name: string;
  /** Icon shown on the action, alone when its name is hidden. */
  icon: RibbonIcon;
  /** Actions of one group sit together, between separators. */
  group: 'rows' | 'columns' | 'move' | 'format';
  /** Names drop lowest rank first, a whole rank at a time. */
  nameRank: number;
  /** Actions move into More tools lowest rank first. */
  keepRank: number;
  /** Why the action cannot run at the cursor, or `null` when it can. */
  reason: string | null;
  /**
   * Rewrites the table the cursor is in, as it is now in the document.
   *
   * @param view - Editor holding the table.
   */
  run: (view: EditorView) => void;
}

type TableOp = (text: string) => string | TableOpResult<string>;

/** An action before it is bound to an editor: what it would do to the table text it is given. */
type TableAction = Omit<TableTool, 'run'> & { op: TableOp };

/**
 * Runs action `id` on the table as the document holds it now. The bounds, the cursor's row and column and the reason
 * are all read again from the editor, so an edit made since the ribbon last rendered (by the author or a collaborator)
 * is never overwritten and the action never runs where it is now unavailable. With the cursor no longer in a table it
 * does nothing; only an editor without table tracking falls back to `context`.
 */
function runLive(view: EditorView, context: TableContext, id: string): void {
  const tracked = view.state.field(tableContextField, false);
  const live = tracked === undefined ? context : tracked;
  if (live === null) return;
  const text = tableSource(view.state, live);
  const action = tableActions(live, text).find((candidate) => candidate.id === id);
  if (action === undefined || action.reason !== null) return;
  const result = action.op(text);
  const rewritten = typeof result === 'string' ? result : (result.ok ? result.value : null);
  if (rewritten === null) return;
  const table = { from: live.tableFrom, to: live.tableTo };
  if (live.colsLine === null) {
    view.dispatch({ changes: { ...table, insert: rewritten } });
    return;
  }
  // Lines may stand between the `[cols=…]` line and the table, so each is written where it was.
  const end = rewritten.indexOf('\n');
  view.dispatch({ changes: [{ ...live.colsLine, insert: rewritten.slice(0, end) }, { ...table, insert: rewritten.slice(end + 1) }] });
}

/** The Table tab's actions with what each does to a table text, computed for `context`. */
function tableActions(context: TableContext, tableText: string): TableAction[] {
  const { cursorRowIndex: row, cursorColumnIndex: column, rowCount, columnCount, isInHeader, hasHeader } = context;
  const spanAtCursor = checkSpanConflict(tableText, column);
  const spanAtLeft = column > 0 && checkSpanConflict(tableText, column, column - 1);
  const spanAtRight = column < columnCount - 1 && checkSpanConflict(tableText, column, column + 1);
  const SPAN = 'A spanning cell is in the way';
  const unevenReason = rowsRunOverLines(tableText) ? ROWS_OVER_LINES_REASON : null;

  const tool = (
    id: string, name: string, icon: RibbonIcon, group: TableTool['group'], nameRank: number, keepRank: number,
    reason: string | null, op: TableOp,
  ): TableAction => ({ id, name, icon, group, nameRank, keepRank, reason, op });

  let removeRowReason: string | null = null;
  if (isInHeader) removeRowReason = 'Cannot remove the header row';
  else if (rowCount <= 1) removeRowReason = 'Cannot remove the last row';

  let removeColumnReason: string | null = null;
  if (columnCount <= 1) removeColumnReason = 'Cannot remove the last column';
  else if (unevenReason !== null) removeColumnReason = unevenReason;
  else if (spanAtCursor) removeColumnReason = `Column ${column + 1} is affected by a spanning cell`;

  let leftReason: string | null = null;
  if (column === 0) leftReason = 'Already at first column';
  else if (unevenReason !== null) leftReason = unevenReason;
  else if (columnCount <= 1 || spanAtLeft) leftReason = SPAN;

  let rightReason: string | null = null;
  if (column >= columnCount - 1) rightReason = 'Already at last column';
  else if (unevenReason !== null) rightReason = unevenReason;
  else if (spanAtRight) rightReason = SPAN;

  return [
    tool('add-row-above', 'Add Row Above', ArrowUpToLine, 'rows', 5, 95, null, (text) => addRow(text, row - 1, hasHeader)),
    tool('add-row-below', 'Add Row Below', ArrowDownToLine, 'rows', 5, 99, null, (text) => addRow(text, isInHeader ? -1 : row, hasHeader)),
    tool('remove-row', 'Remove Row', FoldVertical, 'rows', 5, 90, removeRowReason, (text) => removeRow(text, row, hasHeader)),
    tool('add-column-left', 'Add Column Left', ArrowLeftToLine, 'columns', 4, 94, unevenReason, (text) => addColumn(text, column, true)),
    tool('add-column-right', 'Add Column Right', ArrowRightToLine, 'columns', 4, 98, unevenReason, (text) => addColumn(text, column, false)),
    tool('remove-column', 'Remove Column', FoldHorizontal, 'columns', 4, 89, removeColumnReason, (text) => removeColumn(text, column)),
    tool('move-column-left', 'Move Column Left', ArrowLeft, 'move', 3, 60, leftReason, (text) => moveColumn(text, column, 'left')),
    tool('move-column-right', 'Move Column Right', ArrowRight, 'move', 3, 61, rightReason, (text) => moveColumn(text, column, 'right')),
    tool('format-table', 'Format Table', AlignJustify, 'format', 6, 80, null, (text) => formatTable(text)),
  ];
}

/**
 * The Table tab's actions at the cursor, each with why it is unavailable, if it is.
 *
 * @param context - Where the cursor is in the table and the table's shape.
 * @param tableText - The table's text, for the spanning-cell checks.
 * @returns The nine table actions in order.
 */
export function tableTools(context: TableContext, tableText: string): TableTool[] {
  return tableActions(context, tableText).map(({ op: _op, ...action }) => ({ ...action, run: (view) => runLive(view, context, action.id) }));
}
