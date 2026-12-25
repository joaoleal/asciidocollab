import type { EditorState } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';

/** Non-table delimited block names that can contain |=== in their bodies. */
const DELIMITED_BLOCK_NAMES = new Set([
  'ListingBlock', 'ExampleBlock', 'CommentBlock', 'SidebarBlock',
  'QuoteBlock', 'PassthroughBlock', 'OpenBlock', 'StemBlock',
  // Per-severity admonition delimited blocks (the tokenizer emits per-severity tokens;
  // the legacy 'AdmonitionBlock' node is never produced at runtime).
  'AdmonitionNoteBlock', 'AdmonitionTipBlock', 'AdmonitionWarningBlock',
  'AdmonitionImportantBlock', 'AdmonitionCautionBlock',
  // CSV/DSV tables are delimited blocks but NOT |-tables, so the cursor walk must
  // treat them as "not inside a |=== table" (don't offer the table skeleton/rows there).
  'CsvTableBlock', 'DsvTableBlock',
]);

/** The fence of a `|` table, which only the same line closes. */
const TABLE_FENCE_RE = /^\|={3,}$/;

/**
 * Where the table still open at the end of `text` starts, for one with no closing fence yet, which Lezer may
 * not have made a TableBlock node. Lines inside other delimited blocks (----...----, ====...====, etc.) are
 * passed over.
 *
 * @returns The offset of the table's opening fence, or `null` when no table is open.
 */
function openTableStart(text: string): number | null {
  let blockFence: string | null = null;
  let table: { fence: string; from: number } | null = null;
  let offset = 0;
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (blockFence !== null) {
      if (trimmed === blockFence) blockFence = null;
    } else if (/^([-=.*_/+])\1{3,}$/.test(trimmed)) {
      blockFence = trimmed; // 4+ of the SAME char (-, =, ., *, _, /, +)
    } else if (table === null) {
      if (TABLE_FENCE_RE.test(trimmed)) table = { fence: trimmed, from: offset };
    } else if (trimmed === table.fence) {
      table = null;
    }
    offset += line.length + 1;
  }
  return table?.from ?? null;
}

/**
 * Returns true when `pos` is inside a table block.
 *
 * Strategy:
 * 1. Walk up the syntax tree. If we reach a TableBlock node → inside.
 *    If we reach another delimited block → NOT inside (prevents |=== in code
 *    blocks from being counted as a table opener).
 * 2. If the tree walk is inconclusive (incomplete table with no closing |===,
 *    so Lezer hasn't created a TableBlock node yet), fall back to text scanning.
 *    The text scan uses a state machine that skips content inside delimited
 *    blocks, avoiding false positives from |=== inside listing blocks.
 */
export function isInsideTableBlock(state: EditorState, pos: number): boolean {
  const treeCursor = syntaxTree(state).cursorAt(pos);
  do {
    if (treeCursor.name === 'TableBlock') return true;
    if (DELIMITED_BLOCK_NAMES.has(treeCursor.name)) return false;
  } while (treeCursor.parent());

  return openTableStart(state.doc.sliceString(0, pos)) !== null;
}

/**
 * Returns the column count of the table at the cursor position.
 * Tries the syntax tree first; falls back to scanning text from the most
 * recent opening |=== delimiter.
 */
export function getTableColumnCount(state: EditorState, pos: number): number {
  // Syntax-tree path (works for complete tables)
  const treeCursor = syntaxTree(state).cursorAt(pos);
  do {
    if (treeCursor.name === 'TableBlock') {
      const tableText = state.doc.sliceString(treeCursor.from, treeCursor.to);
      for (const line of tableText.split('\n')) {
        if (line.startsWith('|') && !line.startsWith('|===')) {
          return line.split('|').length - 1;
        }
      }
      return 2;
    }
  } while (treeCursor.parent());

  // Text-based fallback (incomplete tables)
  const tableStart = openTableStart(state.doc.sliceString(0, pos));
  if (tableStart === null) return 2;
  const textAfterDelim = state.doc.sliceString(tableStart);
  for (const line of textAfterDelim.split('\n').slice(1)) {
    if (line.startsWith('|') && !line.startsWith('|===')) {
      return line.split('|').length - 1;
    }
  }
  return 2;
}

/**
 * Whether `pos` is in a data table (`[format=csv]` and the like) fenced by `|===` or a longer fence: typing
 * its closing one there ends the table rather than starting a new one.
 *
 * @param state - The editor state.
 * @param pos - The position to test.
 * @returns `true` inside a csv, tsv or dsv table whose fence starts with `|`.
 */
export function isInsidePipeFencedDataTable(state: EditorState, pos: number): boolean {
  const treeCursor = syntaxTree(state).cursorAt(pos);
  do {
    if (treeCursor.name === 'CsvTableBlock' || treeCursor.name === 'DsvTableBlock') {
      return state.doc.sliceString(treeCursor.from, treeCursor.from + 1) === '|';
    }
  } while (treeCursor.parent());
  return false;
}
