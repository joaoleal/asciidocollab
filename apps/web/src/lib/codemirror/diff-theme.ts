/**
 * The one look of every diff in the app — the two commit layouts, the discard confirmation and the
 * conflict resolver: removed text is struck through on red, added text stands on green with a line
 * under it, and a changed line is marked "−" or "+" in the gutter. Every cue has a shape beside its
 * colour. All colours are theme tokens, so it follows light and dark.
 */
import { Decoration, EditorView } from '@codemirror/view';
import type { WordChangeKind } from '@/lib/git/word-diff';

/** Theme token of removed text; also one end of the ribbon joining a change's two sides. */
export const DIFF_REMOVED_TOKEN = '--diff-removed';

/** Theme token of added text. */
export const DIFF_ADDED_TOKEN = '--diff-added';

/** Marks a run of words as removed or added, the way every diff draws them. */
export const DIFF_WORD_MARKS: Readonly<Record<WordChangeKind, Decoration>> = {
  removed: Decoration.mark({ class: 'cm-diff-removed' }),
  added: Decoration.mark({ class: 'cm-diff-added' }),
};

const removedText = {
  background: `hsl(var(${DIFF_REMOVED_TOKEN}) / 0.22)`,
  textDecoration: `line-through hsl(var(${DIFF_REMOVED_TOKEN}))`,
  borderRadius: '2px',
};

const addedText = {
  background: `hsl(var(${DIFF_ADDED_TOKEN}) / 0.24)`,
  boxShadow: `inset 0 -1.5px 0 hsl(var(${DIFF_ADDED_TOKEN}))`,
  borderRadius: '2px',
};

/** A changed line's gutter mark: its sign in the side's colour. */
function gutterSign(sign: string, token: string) {
  return {
    background: `hsl(var(${token}) / 0.18)`,
    '&::before': { content: `"${sign}"`, color: `hsl(var(${token}))`, fontWeight: '700' },
  };
}

/**
 * The shared look. Covers the resolver's own word marks and the classes `@codemirror/merge` puts on
 * its two layouts, whose built-in colours it replaces.
 */
export const diffTheme = EditorView.theme({
  '.cm-diff-removed': removedText,
  '.cm-diff-added': addedText,
  '&.cm-merge-a .cm-changedText': removedText,
  '&.cm-merge-b .cm-changedText': addedText,
  '&.cm-merge-b .cm-deletedText, .cm-deletedChunk .cm-deletedText': removedText,
  '&.cm-merge-a .cm-changedLine, .cm-deletedChunk': { backgroundColor: `hsl(var(${DIFF_REMOVED_TOKEN}) / 0.07)` },
  '&.cm-merge-b .cm-changedLine, &.cm-merge-b .cm-inlineChangedLine': {
    backgroundColor: `hsl(var(${DIFF_ADDED_TOKEN}) / 0.07)`,
  },
  '.cm-changeGutter': { width: '1.1em', paddingLeft: '0' },
  '.cm-changeGutter .cm-gutterElement': { textAlign: 'center' },
  '&.cm-merge-a .cm-changedLineGutter, .cm-deletedLineGutter': gutterSign('−', DIFF_REMOVED_TOKEN),
  '&.cm-merge-b .cm-changedLineGutter': gutterSign('+', DIFF_ADDED_TOKEN),
  '.cm-inlineChangedLineGutter': gutterSign('±', '--muted-foreground'),
});
