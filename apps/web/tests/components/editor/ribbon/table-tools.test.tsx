import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { ensureSyntaxTree } from '@codemirror/language';
import { tableTools, type TableTool } from '@/components/editor/ribbon/table-tools';
import { tableContextField, tableSource, type TableContext } from '@/lib/codemirror/asciidoc-table-context';
import { parseTable } from '@/lib/codemirror/asciidoc-table-operations';
import { asciidocTestLanguage } from '../../../lib/codemirror/helpers/asciidoc-test-language';

const TABLE_2X2 = '|===\n|a |b\n|c |d\n|===';
const views: EditorView[] = [];

function makeContext(overrides?: Partial<TableContext>): TableContext {
  return {
    tableFrom: 0, tableTo: TABLE_2X2.length, cursorRowIndex: 0, cursorColumnIndex: 0, rowCount: 2, columnCount: 2,
    hasColSpec: false, isInHeader: false, hasHeader: false, colsLine: null, ...overrides,
  };
}

function named(tools: TableTool[], name: string): TableTool {
  const found = tools.find((tool) => tool.name === name);
  if (found === undefined) throw new Error(`no ${name}`);
  return found;
}

/** A mounted editor holding `doc` with the cursor at `cursor`, its table context computed. */
function editor(doc: string, cursor: number): EditorView {
  const view = new EditorView({
    state: EditorState.create({ doc, extensions: [asciidocTestLanguage, tableContextField] }),
    parent: document.body,
  });
  ensureSyntaxTree(view.state, doc.length, 5000);
  view.dispatch({ selection: EditorSelection.cursor(cursor) });
  views.push(view);
  return view;
}

/** Runs `name` with the cursor in the second row's first cell of a 2×2 table and returns the table after. */
function after(name: string, column = 0): ReturnType<typeof parseTable> {
  const doc = `Intro\n\n${TABLE_2X2}\n`;
  const view = editor(doc, doc.indexOf(column === 0 ? '|c' : '|d') + 1);
  const context = view.state.field(tableContextField);
  if (context === null) throw new Error('cursor not in a table');
  named(tableTools(context, view.state.sliceDoc(context.tableFrom, context.tableTo)), name).run(view);
  const text = view.state.doc.toString();
  expect(text.startsWith('Intro\n\n|===')).toBe(true);
  return parseTable(text.slice('Intro\n\n'.length));
}


function cellsOf(table: ReturnType<typeof parseTable>): string[] {
  return [...table.headerRows, ...table.bodyRows].map((row) => row.cells.join(','));
}

afterEach(() => {
  for (const view of views.splice(0)) view.destroy();
});

/** The rows of the table in `doc` after running `name` with the cursor on `at`. */
function rowsAfter(name: string, doc: string, at: string): string[] {
  const view = editor(doc, doc.indexOf(at) + 1);
  const context = view.state.field(tableContextField);
  if (context === null) throw new Error('cursor not in a table');
  named(tableTools(context, view.state.sliceDoc(context.tableFrom, context.tableTo)), name).run(view);
  return view.state.doc.toString().split('\n').filter((line) => line.startsWith('|') && line !== '|===');
}

describe('the row tools and the header the parse decided', () => {
  test.each([
    ['no header under a blank line', '[%noheader]\n|===\n|A |B\n\n|1 |2\n|3 |4\n|===\n', '|1', ['|A |B', '|3 |4']],
    ['the row above that blank line', '[%noheader]\n|===\n|A |B\n\n|1 |2\n|3 |4\n|===\n', '|A', ['|1 |2', '|3 |4']],
    ['a header with no blank line', '[%header]\n|===\n|A |B\n|1 |2\n|3 |4\n|===\n', '|1', ['|A |B', '|3 |4']],
    ['a header above a blank line', '|===\n|A |B\n\n|1 |2\n|3 |4\n|===\n', '|3', ['|A |B', '|1 |2']],
  ])('Remove Row removes the cursor row: %s', (_label, doc, at, rows) => {
    expect(rowsAfter('Remove Row', doc, at)).toEqual(rows);
  });

  test.each([
    ['no header under a blank line', '[%noheader]\n|===\n|A |B\n\n|1 |2\n|===\n', '|A', ['|A |B', '| |', '|1 |2']],
    ['a header with no blank line', '[%header]\n|===\n|A |B\n|1 |2\n|3 |4\n|===\n', '|1', ['|A |B', '|1 |2', '| |', '|3 |4']],
    ['the cursor in such a header', '[%header]\n|===\n|A |B\n|1 |2\n|3 |4\n|===\n', '|A', ['|A |B', '| |', '|1 |2', '|3 |4']],
  ])('Add Row Below adds under the cursor row: %s', (_label, doc, at, rows) => {
    expect(rowsAfter('Add Row Below', doc, at)).toEqual(rows);
  });
});

describe('the column tools on a table with one cell per line', () => {
  test('are unavailable, with the reason', () => {
    const text = '|===\n|Name |Value\n\n|a\n|1\n|===';
    const tools = tableTools(makeContext({ hasHeader: true }), text);
    for (const name of ['Add Column Left', 'Add Column Right', 'Remove Column', 'Move Column Right']) {
      expect(named(tools, name).reason).toBe('Each row must be on a line of its own');
    }
  });
});

/** The document after running `name` with the cursor on `at`. */
function textAfter(name: string, doc: string, at: string): string {
  const view = editor(doc, doc.indexOf(at) + 1);
  const context = view.state.field(tableContextField);
  if (context === null) throw new Error('cursor not in a table');
  named(tableTools(context, tableSource(view.state, context)), name).run(view);
  return view.state.doc.toString();
}

describe('the column tools and the cols line above the table', () => {
  test.each([
    ['Add Column Right', '[%header,cols="1,2a"]\n.T\n|===\n|a |b\n|===\n', '|a', '[%header,cols="1,1,2a"]\n.T\n|===\n|a | |b\n|===\n'],
    ['Remove Column', '[cols="3*",width=50%]\n|===\n|a |b |c\n|===\n', '|b', '[cols="1,1",width=50%]\n|===\n|a |c\n|===\n'],
    ['Remove Column', '[cols="1,3"]\n|===\n|a |b\n|===\n', '|a', '[cols="1"]\n|===\n|b\n|===\n'],
    ['Move Column Right', '[cols="1,m"]\n|===\n|a |b\n|===\n', '|a', '[cols="m,1"]\n|===\n|b |a\n|===\n'],
    ['Add Row Below', '[cols=2*]\n|===\n|a |b\n|===\n', '|a', '[cols=2*]\n|===\n|a |b\n| |\n|===\n'],
    ['Add Column Right', '[cols="1,1"]\n|===\n|a\n|b\n\n|c\n|d\n|===\n', '|a', '[cols="1,1"]\n|===\n|a\n|b\n\n|c\n|d\n|===\n'],
  ])('%s on %j', (name, doc, at, expected) => {
    expect(textAfter(name, doc, at)).toBe(expected);
  });
});

describe('tableTools', () => {
  test('offers the nine table actions under their names', () => {
    expect(tableTools(makeContext(), TABLE_2X2).map((tool) => tool.name)).toEqual([
      'Add Row Above', 'Add Row Below', 'Remove Row', 'Add Column Left', 'Add Column Right', 'Remove Column',
      'Move Column Left', 'Move Column Right', 'Format Table',
    ]);
  });

  test.each([
    ['Remove Row', { isInHeader: true }, 'Cannot remove the header row'],
    ['Remove Row', { rowCount: 1 }, 'Cannot remove the last row'],
    ['Remove Column', { columnCount: 1 }, 'Cannot remove the last column'],
    ['Move Column Left', { cursorColumnIndex: 0 }, 'Already at first column'],
    ['Move Column Right', { cursorColumnIndex: 1 }, 'Already at last column'],
  ] as const)('says why %s is unavailable', (name, overrides, reason) => {
    expect(named(tableTools(makeContext(overrides), TABLE_2X2), name).reason).toBe(reason);
  });

  test('names the column a spanning cell blocks from removal', () => {
    const spanning = '|===\n2+|wide\n|c |d\n|===';
    expect(named(tableTools(makeContext({ cursorColumnIndex: 0 }), spanning), 'Remove Column').reason).toBe(
      'Column 1 is affected by a spanning cell',
    );
  });

  test('leaves every action available in the middle of a plain table', () => {
    const tools = tableTools(makeContext({ cursorColumnIndex: 1, columnCount: 3, rowCount: 3 }), '|===\n|a |b |c\n|d |e |f\n|g |h |i\n|===');
    expect(tools.filter((tool) => tool.reason !== null)).toEqual([]);
  });

  test.each([
    ['Add Row Above', ['a,b', ',', 'c,d']],
    ['Add Row Below', ['a,b', 'c,d', ',']],
    ['Remove Row', ['a,b']],
    ['Add Column Left', [',a,b', ',c,d']],
    ['Add Column Right', ['a,,b', 'c,,d']],
    ['Remove Column', ['b', 'd']],
    ['Move Column Right', ['b,a', 'd,c']],
  ])('%s rewrites the table in the document', (name, rows) => {
    expect(cellsOf(after(name)).map((row) => row.replaceAll(' ', ''))).toEqual(rows);
  });

  test('Move Column Left moves the cursor column left', () => {
    expect(cellsOf(after('Move Column Left', 1)).map((row) => row.replaceAll(' ', ''))).toEqual(['b,a', 'd,c']);
  });

  test('Format Table keeps the cells', () => {
    expect(cellsOf(after('Format Table')).map((row) => row.replaceAll(' ', ''))).toEqual(['a,b', 'c,d']);
  });

  test('rewrites the table where it is now, not where it was when the tools were built', () => {
    const doc = `${TABLE_2X2}\n`;
    const view = editor(doc, doc.indexOf('|c') + 1);
    const context = view.state.field(tableContextField);
    if (context === null) throw new Error('cursor not in a table');
    const tools = tableTools(context, TABLE_2X2);
    view.dispatch({ changes: { from: 0, insert: 'Moved down\n\n' } });
    named(tools, 'Add Row Below').run(view);
    const after = view.state.doc.toString();
    expect(after.startsWith('Moved down\n\n|===\n')).toBe(true);
    expect(cellsOf(parseTable(after.slice('Moved down\n\n'.length)))).toHaveLength(3);
  });

  test('adds a row below a header as the first body row', () => {
    const table = '|===\n|H1 |H2\n\n|A |B\n|C |D\n|===';
    const view = editor(table, 6);
    const context = view.state.field(tableContextField);
    if (context === null || !context.isInHeader) throw new Error('cursor not in the header');
    named(tableTools(context, table), 'Add Row Below').run(view);
    const parsed = parseTable(view.state.doc.toString());
    expect(parsed.bodyRows).toHaveLength(3);
    expect(parsed.bodyRows[0]?.cells.every((cell) => cell.trim() === '')).toBe(true);
    expect(parsed.bodyRows[1]?.cells.map((cell) => cell.trim())).toContain('A');
  });
});

/** The actions as the ribbon last drew them, for the table the cursor is in now. */
function drawn(view: EditorView): TableTool[] {
  const context = view.state.field(tableContextField);
  if (context === null) throw new Error('cursor not in a table');
  return tableTools(context, view.state.sliceDoc(context.tableFrom, context.tableTo));
}

describe('a table action run after the document changed', () => {
  test('does nothing once the table is gone, instead of rewriting the text now in its place', () => {
    const doc = `Intro\n\n${TABLE_2X2}\n`;
    const view = editor(doc, doc.indexOf('|c') + 1);
    const tools = drawn(view);
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'Plain text that is no table at all' } });
    named(tools, 'Format Table').run(view);
    expect(view.state.doc.toString()).toBe('Plain text that is no table at all');
  });

  test('removes the row the cursor is in now, when a row was added above it since', () => {
    const doc = `Intro\n\n${TABLE_2X2}\n`;
    const view = editor(doc, doc.indexOf('|c') + 1);
    const tools = drawn(view);
    const above = view.state.doc.toString().indexOf('|c');
    view.dispatch({ changes: { from: above, insert: '|x |y\n' } });
    named(tools, 'Remove Row').run(view);
    expect(cellsOf(parseTable(view.state.doc.toString().slice('Intro\n\n'.length)))).toEqual(['a,b', 'x,y']);
  });
});
