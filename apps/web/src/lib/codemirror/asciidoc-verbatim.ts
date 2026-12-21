import type { EditorState } from '@codemirror/state';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import type { SyntaxNode } from '@lezer/common';

/** The blocks whose content is shown as written: no inline markup and no list markers apply inside. */
const VERBATIM_BLOCKS: ReadonlySet<string> = new Set([
  'ListingBlock', 'LiteralBlock', 'PassthroughBlock', 'CommentBlock', 'VerbatimParagraph', 'CommentParagraph',
]);

/**
 * Whether `pos` lies inside a block whose node name is in `kinds`.
 *
 * The node at a position inside such a block is usually an internal error node, so the block is found among its
 * ancestors rather than as the node itself.
 *
 * @param state - Editor state whose syntax tree is asked.
 * @param pos - Document position looked up.
 * @param kinds - Node names of the blocks that count.
 * @returns `true` when an enclosing node has one of the names.
 */
export function enclosingBlock(state: EditorState, pos: number, kinds: ReadonlySet<string>): boolean {
  const tree = ensureSyntaxTree(state, pos) ?? syntaxTree(state);
  // A block's closing fence takes its line break, so the block ends at the start of the next line; looking left from
  // there would enter it. At a line start look right instead, except at the end of the text, where an unclosed block
  // is only found to the left.
  const side = pos < state.doc.length && state.doc.lineAt(pos).from === pos ? 1 : -1;
  let node: SyntaxNode | null = tree.resolveInner(pos, side);
  while (node) {
    if (kinds.has(node.name)) return true;
    node = node.parent;
  }
  return false;
}

/**
 * Whether `pos` lies inside a listing, literal, passthrough or comment block, or a paragraph made verbatim by its
 * style or indent, where text is taken as written.
 *
 * @param state - Editor state whose syntax tree is asked.
 * @param pos - Document position looked up.
 * @returns `true` inside one of the verbatim block kinds.
 */
export function isVerbatimAt(state: EditorState, pos: number): boolean {
  return enclosingBlock(state, pos, VERBATIM_BLOCKS);
}
