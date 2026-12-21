import { ViewPlugin, Decoration, EditorView, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { Prec, RangeSetBuilder, type Extension } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import { NodeProp, type SyntaxNodeRef, type Tree } from '@lezer/common';
import { dataCellTextRange } from './asciidoc-data-table';
import { isQuotedDataCell, spanTextRange } from './asciidoc-inline-nesting';

/**
 * Block-marker decorations layered on top of the grammar's token colours (feature 030).
 *
 * Three cues the grammar cannot express by token tag alone, because they recede or emphasise
 * only PART of a node whose body must stay readable:
 *
 *  - The leading `.` of a block title recedes to muted markup (the title text stays a foreground
 *    caption), mirroring how a heading's `=` marker recedes.
 *  - In a table, every cell mark (the separator with its specifier, `|`, `a|`, `2+|`) recedes to muted
 *    markup, and a cell's text takes its style: bold in the header row and in strong (`s`) and header
 *    (`h`) columns, italic in emphasis (`e`) columns, a code chip in monospace (`m`) columns.
 *  - The marks around a formatting span (`*`, `_`, `[.role]#`) recede, since the page does not show them.
 *
 * The parsed syntax tree is the authority: the tokenizer already resolved each cell's style from its
 * specifier, its column in `cols` and the header row, as Asciidoctor does, and named it in the cell's
 * node. The pure {@link computeBlockMarkerRanges} is exported and unit-tested.
 */

/** Muted-markup class for the leading `.` of a block title. */
export const BLOCK_TITLE_MARKER_CLASS = 'cm-ad-block-title-marker';
/** Muted-markup class for the marks around a formatting span. */
export const SPAN_MARK_CLASS = 'cm-ad-span-mark';
/** Muted-markup class for a table `|` cell separator. */
export const TABLE_SEP_CLASS = 'cm-ad-table-sep';
/** Bold class for a header-row cell's content. */
export const TABLE_HEADER_CELL_CLASS = 'cm-ad-table-header-cell';
/** Bold class for a strong-styled cell's content. */
export const TABLE_STRONG_CELL_CLASS = 'cm-ad-table-strong-cell';
/** Italic class for an emphasis-styled cell's content. */
export const TABLE_EMPHASIS_CELL_CLASS = 'cm-ad-table-emphasis-cell';
/** Code-chip class for a monospace-styled cell's content. */
export const TABLE_MONO_CELL_CLASS = 'cm-ad-table-mono-cell';

/** The class each styled cell's text takes. */
const CELL_CLASSES = new Map([
  ['HeaderTableCell', TABLE_HEADER_CELL_CLASS],
  ['HeaderStyleTableCell', TABLE_HEADER_CELL_CLASS],
  ['StrongTableCell', TABLE_STRONG_CELL_CLASS],
  ['EmphasisTableCell', TABLE_EMPHASIS_CELL_CLASS],
  ['MonospaceTableCell', TABLE_MONO_CELL_CLASS],
  ['HeaderDataCell', TABLE_HEADER_CELL_CLASS],
  ['HeaderStyleDataCell', TABLE_HEADER_CELL_CLASS],
  ['StrongDataCell', TABLE_STRONG_CELL_CLASS],
  ['EmphasisDataCell', TABLE_EMPHASIS_CELL_CLASS],
  ['MonospaceDataCell', TABLE_MONO_CELL_CLASS],
]);
/** Bold class for the `stem:` (or `latexmath:`/`asciimath:`) prefix of an inline stem macro. */
export const STEM_PREFIX_CLASS = 'cm-ad-stem-prefix';
/** Math-chip class for the `[…]` formula body of an inline stem macro. */
export const STEM_BODY_CLASS = 'cm-ad-stem-body';

/** A half-open character range carrying the CSS class to mark it with. */
export interface BlockMarkerRange {
  /** Document offset of the range's first character. */
  from: number;
  /** Document offset just past the range's last character. */
  to: number;
  /** CSS class applied to the range. */
  cls: string;
}

/** The range of a cell's text without the whitespace around it, or `null` when it holds none. */
function cellTextRange(text: string, from: number, to: number): { from: number; to: number } | null {
  let start = from;
  let end = to;
  while (start < end && /\s/.test(text[start])) start++;
  while (end > start && /\s/.test(text[end - 1])) end--;
  return start < end ? { from: start, to: end } : null;
}

/** The quotes around a delimited-data cell and the text's own style, the empty cell none. */
function dataCellRanges(node: SyntaxNodeRef, text: string): BlockMarkerRange[] {
  const source = text.slice(node.from, node.to);
  const shown = dataCellTextRange(source, isQuotedDataCell(node));
  if (shown === null) return [];
  const from = node.from + shown.from;
  const to = node.from + shown.to;
  const cls = CELL_CLASSES.get(node.name);
  return [
    { from: node.from, to: from, cls: TABLE_SEP_CLASS },
    ...(cls === undefined ? [] : [{ from, to, cls }]),
    { from: to, to: node.to, cls: TABLE_SEP_CLASS },
  ].filter((range) => range.from < range.to);
}

/** The marks around the formatting span at `node`, with a role in front of the opening one; none for any other node. */
function spanMarkRanges(node: SyntaxNodeRef, text: string, offset: number): BlockMarkerRange[] {
  const from = node.from + offset;
  const to = node.to + offset;
  const inner = spanTextRange(node.name, text.slice(from, to));
  if (inner === null) return [];
  return [{ from, to: from + inner.from, cls: SPAN_MARK_CLASS }, { from: from + inner.to, to, cls: SPAN_MARK_CLASS }];
}

/** Collect the span marks of `tree`, which starts at `offset`, and of the trees nested in its spans. */
function collectSpanMarks(tree: Tree, text: string, offset: number, ranges: BlockMarkerRange[]): void {
  tree.iterate({
    enter: (node) => {
      ranges.push(...spanMarkRanges(node, text, offset));
      const nested = node.tree?.prop(NodeProp.mounted);
      if (nested?.overlay) collectSpanMarks(nested.tree, text, offset + node.from + nested.overlay[0].from, ranges);
    },
  });
}

/**
 * Compute every block-marker range for the document `text` parsed into `tree`. Returns ranges sorted
 * by start offset (then end), ready to feed a {@link RangeSetBuilder}.
 *
 * @param tree - The parsed AsciiDoc syntax tree.
 * @param text - The full document text the tree was parsed from.
 * @returns The block-marker ranges in document order.
 */
export function computeBlockMarkerRanges(tree: Tree, text: string): BlockMarkerRange[] {
  const ranges: BlockMarkerRange[] = [];
  tree.iterate({
    enter: (node) => {
      switch (node.name) {
        case 'BlockTitle': {
          // The leading `.` (always the block-title's first character).
          ranges.push({ from: node.from, to: node.from + 1, cls: BLOCK_TITLE_MARKER_CLASS });
          break;
        }
        case 'DataCell':
        case 'HeaderDataCell':
        case 'HeaderStyleDataCell':
        case 'StrongDataCell':
        case 'EmphasisDataCell':
        case 'MonospaceDataCell':
        case 'LiteralDataCell':
        case 'AsciidocDataCell': {
          ranges.push(...dataCellRanges(node, text));
          break;
        }
        case 'TableCellMark': {
          ranges.push({ from: node.from, to: node.to, cls: TABLE_SEP_CLASS });
          break;
        }
        case 'HeaderTableCell':
        case 'HeaderStyleTableCell':
        case 'StrongTableCell':
        case 'EmphasisTableCell':
        case 'MonospaceTableCell': {
          const mark = node.node.firstChild;
          const range = cellTextRange(text, mark?.to ?? node.from, node.to);
          const cls = CELL_CLASSES.get(node.name);
          if (range !== null && cls !== undefined) ranges.push({ ...range, cls });
          break;
        }
        case 'InlineStem': {
          // Split `stem:[…]` into the bold prefix and the chip-backed formula body. This is done HERE
          // (post-parse) rather than via grammar child nodes ON PURPOSE: the grammar matches the whole
          // macro as one ATOMIC token (`stemMark`) so a bare `stem:` in prose never opens a span. The
          // boundary is exact — `stemMark` is `(prefix) "[" ![\]\n]* "]"`, so the first `[` after the
          // node start is always the formula opener and contains no nested `[`.
          const bracket = text.indexOf('[', node.from);
          if (bracket > node.from && bracket < node.to) {
            ranges.push(
              { from: node.from, to: bracket, cls: STEM_PREFIX_CLASS },
              { from: bracket, to: node.to, cls: STEM_BODY_CLASS },
            );
          }
          break;
        }
      }
    },
  });
  ranges.sort((a, b) => a.from - b.from || a.to - b.to);
  return ranges;
}

/**
 * Compute the ranges of the marks around every formatting span of `tree`, nested ones included.
 *
 * @param tree - The parsed AsciiDoc syntax tree.
 * @param text - The full document text the tree was parsed from.
 * @returns The mark ranges in document order.
 */
export function computeSpanMarkRanges(tree: Tree, text: string): BlockMarkerRange[] {
  const ranges: BlockMarkerRange[] = [];
  collectSpanMarks(tree, text, 0, ranges);
  return ranges.toSorted((a, b) => a.from - b.from || a.to - b.to);
}

/** Finds the ranges to mark in a parsed document. */
type ComputeRanges = (tree: Tree, text: string) => BlockMarkerRange[];

function buildDecorations(view: EditorView, compute: ComputeRanges): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const text = view.state.doc.toString();
  for (const range of compute(syntaxTree(view.state), text)) {
    builder.add(range.from, range.to, Decoration.mark({ class: range.cls }));
  }
  return builder.finish();
}

/** A view plugin that keeps the marks `compute` finds in step with the parse. */
function markPlugin(compute: ComputeRanges): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = buildDecorations(view, compute);
      }

      update(update: ViewUpdate) {
        // The decorations derive from the parse tree, which is rebuilt on edits; recompute when the
        // document changes, the viewport scrolls (a newly-revealed table/title must pick them up) or the
        // background parse gets further.
        if (update.docChanged || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
          this.decorations = buildDecorations(update.view, compute);
        }
      }
    },
    { decorations: (plugin) => plugin.decorations },
  );
}

/**
 * CM6 extension that recedes block-title `.` markers, table `|` separators and span marks, and bolds table header
 * cells, layered over the grammar's token highlighting.
 *
 * @returns The block-decorations and span-mark view plugins.
 */
export function asciidocBlockDecorations(): Extension {
  // The highest precedence puts a span mark inside the highlighter's element, so a code chip stays one box.
  return [markPlugin(computeBlockMarkerRanges), Prec.highest(markPlugin(computeSpanMarkRanges))];
}
