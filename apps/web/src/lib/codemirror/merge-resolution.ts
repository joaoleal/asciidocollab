/**
 * CodeMirror state for the three-pane conflict resolver: the editable RESULT pane tracks every
 * merge hunk's region as the author edits (mapped through each change, so a region keeps pointing at
 * its own text), records which conflicts are settled, and draws the regions; the two read-only SIDE
 * panes ("ours" left, "theirs" right) only draw the regions they are handed. Every conflict has its
 * own number and colour (a theme token, the same in all three panes and on the connectors between
 * them), and inside each region the words are marked as in every other diff (`diffTheme`), read against
 * the text both sides started from: green words are ones a side added, red struck-through words are
 * ones a side took out. All merge rules live in
 * `@/lib/git/three-way-merge`; this module only adapts them to editor state, decorations and
 * transactions. The per-conflict actions live outside the editor (the resolver's toolbar and the
 * connector gutters), so they can carry the app's icons.
 */
import {
  EditorState,
  StateEffect,
  StateField,
  type Extension,
  type Range,
  type Text,
  type TransactionSpec,
} from '@codemirror/state';
import { invertedEffects } from '@codemirror/commands';
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view';
import { DIFF_WORD_MARKS, diffTheme } from '@/lib/codemirror/diff-theme';
import {
  createWordDiffMemo,
  subtractWordRanges,
  unionWordRanges,
  type WordDiffMemo,
  type WordRange,
} from '@/lib/git/word-diff';
import {
  hunkReplacement,
  initialResultText,
  rangeToLineSpan,
  resultHunkStatus,
  sideHunkStatus,
  type AlignedSegment,
  type HunkAction,
  type MergeHunk,
  type MergeHunkKind,
  type SideHunkStatus,
  type TextRange,
} from '@/lib/git/three-way-merge';

/** One merge hunk as the result pane tracks it. */
export interface TrackedHunk {
  /** How the region merged. */
  kind: MergeHunkKind;
  /** The region in the "ours" document (fixed — that pane is read-only). */
  ours: TextRange;
  /** The region in the "theirs" document (fixed). */
  theirs: TextRange;
  /** The text both sides started from; empty when neither had the region. */
  baseText: string;
  /** Our text for the region. */
  oursText: string;
  /** Their text for the region. */
  theirsText: string;
  /** Start of the region in the result document, mapped through every edit. */
  from: number;
  /** End of the region in the result document, mapped through every edit. */
  to: number;
  /** Whether the region needs no further decision (always true for a non-conflicting change). */
  resolved: boolean;
  /** The region's text as the merge first produced it, which `reset` restores. */
  initialText: string;
  /** 1-based position among the merge's conflicts, or null for a change that merged on its own. */
  conflictNumber: number | null;
}

/**
 * The theme tokens conflicts are coloured with, in turn: conflict 1 takes the first, conflict 2 the
 * second, and so on, wrapping. Blue, purple and amber only: red and green (and hues near them) always
 * mean removed and added.
 */
export const MERGE_TONES: readonly string[] = ['--syntax-link', '--syntax-keyword', '--syntax-attr'];

/**
 * @param conflictNumber - A conflict's 1-based number, or null for a change that is not a conflict.
 * @returns Its index into {@link MERGE_TONES}, or null when it is not a conflict.
 */
export function mergeTone(conflictNumber: number | null): number | null {
  return conflictNumber === null ? null : (conflictNumber - 1) % MERGE_TONES.length;
}

/** Everything the result pane tracks. */
interface MergeResultState {
  hunks: readonly TrackedHunk[];
  /** The hunk navigation and the toolbar's actions are aimed at, or null. */
  active: number | null;
}

/**
 * What a resolver action does to a hunk: take side text; `mark-resolved` (keep the result's text as
 * it is and stop counting the conflict); or `reset` (put back the text the merge first produced, and
 * the conflict's unresolved state).
 */
export type ResolverAction = HunkAction | 'mark-resolved' | 'reset';

/** Sets one hunk's resolved flag; dispatched with an action and inverted on undo. */
const setResolvedEffect = StateEffect.define<{ index: number; resolved: boolean }>();

/** Aims navigation and the toolbar at a hunk (or at none, with null). */
export const setActiveHunkEffect = StateEffect.define<number | null>();

const mergeResultField = StateField.define<MergeResultState>({
  create: () => ({ hunks: [], active: null }),
  update(value, transaction) {
    let hunks = value.hunks;
    if (transaction.docChanged) {
      hunks = hunks.map((hunk) => {
        // Text typed at either boundary joins the region (start sticks left, end sticks right), so a
        // conflict left empty by the merge grows as the author types its replacement.
        const from = transaction.changes.mapPos(hunk.from, -1);
        const to = Math.max(from, transaction.changes.mapPos(hunk.to, 1));
        return { ...hunk, from, to };
      });
    }
    let active = value.active;
    // Moving the cursor into a region aims the toolbar at it, unless the transaction picks the
    // active hunk itself (navigation, an action).
    if (transaction.selection && !transaction.effects.some((effect) => effect.is(setActiveHunkEffect))) {
      const head = transaction.selection.main.head;
      const under = hunks.findIndex((hunk) => hunk.from <= head && head <= hunk.to);
      if (under !== -1) active = under;
    }
    for (const effect of transaction.effects) {
      if (effect.is(setResolvedEffect)) {
        const { index, resolved } = effect.value;
        hunks = hunks.map((hunk, position) => (position === index ? { ...hunk, resolved } : hunk));
      } else if (effect.is(setActiveHunkEffect)) {
        active = effect.value;
      }
    }
    return hunks === value.hunks && active === value.active ? value : { hunks, active };
  },
});

/** Undo restores a hunk's resolved flag together with the text the action replaced. */
const invertResolved = invertedEffects.of((transaction) => {
  const before = transaction.startState.field(mergeResultField, false);
  if (!before) return [];
  return transaction.effects
    .filter((effect) => effect.is(setResolvedEffect))
    .flatMap((effect) => {
      const { index } = effect.value;
      const previous = before.hunks[index];
      return previous ? [setResolvedEffect.of({ index, resolved: previous.resolved })] : [];
    });
});

/**
 * Line classes for every line a region covers; an empty region marks the line it sits before. The
 * region's first line also carries its label, which the theme draws at the line's end.
 */
function regionLineDecorations(document: Text, range: TextRange, className: string, label: string | null): Range<Decoration>[] {
  const span = rangeToLineSpan(document, range);
  const empty = span.to === span.from;
  const last = empty ? span.from + 1 : Math.min(span.to, document.lines);
  const ranges: Range<Decoration>[] = [];
  for (let line = span.from; line < last; line++) {
    const labelled = line === span.from && label !== null;
    ranges.push(
      Decoration.line({
        class: `${className}${empty ? ' cm-merge-chunk-empty' : ''}`,
        ...(labelled ? { attributes: { 'data-conflict-label': label } } : {}),
      }).range(document.line(line + 1).from),
    );
  }
  return ranges;
}

/** The tone class a conflict's lines carry; empty for a change that is not a conflict. */
function toneClass(tone: number | null): string {
  return tone === null ? '' : ` cm-merge-tone-${tone}`;
}

/** Mark decorations for word runs, offset into the document by `base`. */
function wordDecorations(words: readonly WordRange[], base = 0): Range<Decoration>[] {
  return words
    .filter((word) => word.to > word.from)
    .map((word) => DIFF_WORD_MARKS[word.kind].range(base + word.from, base + word.to));
}

/**
 * The marked words of a result region: those added to the text both sides started from and, while the
 * conflict is undecided, those of it that either side took out. Once decided nothing is struck through:
 * what the region shows is what will be saved.
 */
function resultWords(memo: WordDiffMemo, index: number, hunk: TrackedHunk, resultText: string): WordRange[] {
  const added = memo.diff(`${index}:base`, hunk.baseText, resultText).b;
  if (hunk.resolved) return added;
  const removed = unionWordRanges([
    memo.diff(`${index}:ours`, resultText, hunk.oursText).a,
    memo.diff(`${index}:theirs`, resultText, hunk.theirsText).a,
  ]);
  return [...added, ...subtractWordRanges(removed, added)];
}

/** What a region's label says: the conflict's number and, where it is decided, where it stands. */
function conflictLabel(conflictNumber: number | null, resolved?: boolean): string | null {
  if (conflictNumber === null) return null;
  if (resolved === undefined) return `Conflict ${conflictNumber}`;
  return `Conflict ${conflictNumber}${resolved ? ' ✓ resolved' : ' · undecided'}`;
}

function buildResultDecorations(state: EditorState, memo: WordDiffMemo): DecorationSet {
  const { hunks, active } = state.field(mergeResultField);
  const ranges: Range<Decoration>[] = [];
  for (const [index, hunk] of hunks.entries()) {
    const status = resultHunkStatus(hunk);
    const className = `cm-merge-chunk cm-merge-chunk-${status}${toneClass(mergeTone(hunk.conflictNumber))}${
      index === active ? ' cm-merge-chunk-active' : ''
    }`;
    ranges.push(...regionLineDecorations(state.doc, hunk, className, conflictLabel(hunk.conflictNumber, hunk.resolved)));
    if (hunk.to > hunk.from) {
      ranges.push(...wordDecorations(resultWords(memo, index, hunk, state.doc.sliceString(hunk.from, hunk.to)), hunk.from));
    }
  }
  return Decoration.set(ranges, true);
}

/** Per-tone colour variables: everything else reads `--merge-tone`, so one class sets a region's hue. */
const toneVariables = Object.fromEntries(
  MERGE_TONES.map((token, tone) => [`.cm-merge-tone-${tone}`, { '--merge-tone': `var(${token})` }]),
);

/**
 * Colours from the app's design tokens, so the resolver follows light/dark like the editor. A region
 * is told apart by its conflict's tone (`--merge-tone`; the info colour for a change that merged on its
 * own), as a light wash and a bar on its left edge: solid while undecided, faint once decided. Red and
 * green are left to the words (see `diffTheme`).
 */
const mergeTheme: Extension = [
  diffTheme,
  EditorView.baseTheme({
    '.cm-merge-chunk, [class*="cm-merge-side-"]': { '--merge-tone': 'var(--info)' },
    ...toneVariables,
    '.cm-merge-chunk-merged, .cm-merge-side-same, .cm-merge-side-differs, .cm-merge-chunk-resolved': {
      backgroundColor: 'hsl(var(--merge-tone) / 0.06)',
      boxShadow: 'inset 3px 0 0 hsl(var(--merge-tone) / 0.35)',
    },
    '.cm-merge-chunk-unresolved, .cm-merge-side-conflict': {
      backgroundColor: 'hsl(var(--merge-tone) / 0.09)',
      boxShadow: 'inset 3px 0 0 hsl(var(--merge-tone))',
    },
    '.cm-merge-chunk-empty': { backgroundColor: 'transparent', boxShadow: 'inset 0 2px 0 hsl(var(--merge-tone))' },
    '.cm-merge-chunk-active': {
      backgroundColor: 'hsl(var(--merge-tone) / 0.16)',
      outline: '1px solid hsl(var(--merge-tone))',
      outlineOffset: '-1px',
    },
    // Floated, so that only the line's first row makes room for it, however narrow the pane.
    '.cm-line[data-conflict-label]::before': {
      content: 'attr(data-conflict-label)',
      float: 'right',
      margin: '1px 4px 0 8px',
      padding: '0 6px',
      borderRadius: '9999px',
      border: '1px solid hsl(var(--merge-tone))',
      backgroundColor: 'hsl(var(--background))',
      color: 'hsl(var(--merge-tone))',
      fontFamily: 'ui-sans-serif, system-ui, sans-serif',
      fontSize: '10px',
      fontWeight: '600',
      lineHeight: '16px',
      pointerEvents: 'none',
    },
  }),
];

/**
 * The result pane's tracking state, decorations and action buttons, seeded from a computed merge.
 * The first unresolved conflict (if any) starts active.
 *
 * @param hunks - The hunks of the merge whose `result` text the pane's document starts as.
 * @param memo - Remembers each region's word diffs, so a keystroke re-diffs only the region it edits.
 * @returns The extension to add to the result pane.
 */
export function mergeResultExtension(hunks: readonly MergeHunk[], memo: WordDiffMemo = createWordDiffMemo()): Extension {
  let conflicts = 0;
  const tracked: TrackedHunk[] = hunks.map((hunk) => ({
    kind: hunk.kind,
    initialText: initialResultText(hunk),
    conflictNumber: hunk.kind === 'conflict' ? ++conflicts : null,
    ours: hunk.ours,
    theirs: hunk.theirs,
    baseText: hunk.baseText,
    oursText: hunk.oursText,
    theirsText: hunk.theirsText,
    from: hunk.result.from,
    to: hunk.result.to,
    resolved: hunk.kind !== 'conflict',
  }));
  const firstConflict = tracked.findIndex((hunk) => !hunk.resolved);
  return [
    mergeResultField.init(() => ({ hunks: tracked, active: firstConflict === -1 ? null : firstConflict })),
    invertResolved,
    EditorView.decorations.compute(['doc', mergeResultField], (state) => buildResultDecorations(state, memo)),
    mergeTheme,
  ];
}

/**
 * @param state - A result pane's state.
 * @returns Every tracked hunk, in document order (empty when the pane has no merge state).
 */
export function getMergeHunks(state: EditorState): readonly TrackedHunk[] {
  return state.field(mergeResultField, false)?.hunks ?? [];
}

/**
 * @param state - A result pane's state.
 * @returns The active hunk's index, or null.
 */
export function getActiveHunk(state: EditorState): number | null {
  return state.field(mergeResultField, false)?.active ?? null;
}

/**
 * @param state - A result pane's state.
 * @returns How many conflicts still await a decision.
 */
export function unresolvedConflictCount(state: EditorState): number {
  return getMergeHunks(state).filter((hunk) => !hunk.resolved).length;
}

/**
 * The transaction that applies a resolver action to one hunk: replaces its result region with the
 * chosen side text (nothing, for `ignore`), marks it resolved and makes it the active hunk. A
 * transaction rather than a dispatch so the caller picks the view, and so undo reverts both halves.
 *
 * @param state - The result pane's current state.
 * @param index - The hunk to act on.
 * @param action - What to do with it.
 * @returns The transaction spec; empty when there is no such hunk.
 */
export function applyHunkAction(state: EditorState, index: number, action: ResolverAction): TransactionSpec {
  const hunk = getMergeHunks(state)[index];
  if (!hunk) return {};
  const resolved = action !== 'reset' || hunk.kind !== 'conflict';
  const effects = [setResolvedEffect.of({ index, resolved }), setActiveHunkEffect.of(index)];
  if (action === 'mark-resolved') return { effects };
  const insert = action === 'reset' ? hunk.initialText : hunkReplacement(hunk, action);
  return {
    changes: { from: hunk.from, to: hunk.to, insert },
    effects,
    userEvent: 'input.merge',
  };
}

/** One region a side pane draws. */
export interface SideHunk {
  /** Start of the region in the side document. */
  from: number;
  /** End of the region in the side document. */
  to: number;
  /** How the region compares with the result — see {@link SideHunkStatus}. */
  status: SideHunkStatus;
  /** Whether this is the active hunk. */
  active: boolean;
  /** 1-based number of the conflict, or null for a change that is not one; decides label and colour. */
  conflictNumber: number | null;
  /** The words this side added to the text both sides started from, in side offsets. */
  words: WordRange[];
}

/** Which side pane, by the conflict stage it shows. */
export type MergeSide = 'ours' | 'theirs';

/**
 * Derives what one side pane should draw from the result pane's current state: each hunk's region
 * in that side, and whether the side's text matches what the result now holds there.
 *
 * @param state - The result pane's state.
 * @param side - Which side pane.
 * @param memo - Remembers each region's word diff between calls: a side's text never changes, so each
 *   region is diffed once; pass the same one for every call that feeds one side pane.
 * @returns The regions for {@link setSideHunksEffect}.
 */
export function sideHunksFor(
  state: EditorState,
  side: MergeSide,
  memo: WordDiffMemo = createWordDiffMemo(),
): SideHunk[] {
  const active = getActiveHunk(state);
  return getMergeHunks(state).map((hunk, index) => {
    const range = side === 'ours' ? hunk.ours : hunk.theirs;
    const sideText = side === 'ours' ? hunk.oursText : hunk.theirsText;
    const resultText = state.doc.sliceString(hunk.from, hunk.to);
    return {
      from: range.from,
      to: range.to,
      status: sideHunkStatus(hunk, sideText, resultText),
      active: index === active,
      conflictNumber: hunk.conflictNumber,
      words: memo
        .diff(String(index), hunk.baseText, sideText)
        .b.map((word) => ({ ...word, from: word.from + range.from, to: word.to + range.from })),
    };
  });
}

/** Replaces the regions a side pane draws. */
export const setSideHunksEffect = StateEffect.define<SideHunk[]>();

const sideHunksField = StateField.define<SideHunk[]>({
  create: () => [],
  update(value, transaction) {
    let next = value;
    for (const effect of transaction.effects) if (effect.is(setSideHunksEffect)) next = effect.value;
    return next;
  },
});

function buildSideDecorations(state: EditorState): DecorationSet {
  const ranges = state.field(sideHunksField).flatMap((hunk) => [
    ...regionLineDecorations(
      state.doc,
      hunk,
      `cm-merge-side-${hunk.status}${toneClass(mergeTone(hunk.conflictNumber))}${hunk.active ? ' cm-merge-chunk-active' : ''}`,
      conflictLabel(hunk.conflictNumber),
    ),
    ...wordDecorations(hunk.words.filter((word) => word.to <= state.doc.length)),
  ]);
  return Decoration.set(ranges, true);
}

/**
 * A side pane's region drawing; feed it with {@link setSideHunksEffect} whenever the result changes.
 *
 * @returns The extension to add to a side pane.
 */
export function mergeSideExtension(): Extension {
  return [sideHunksField, EditorView.decorations.compute(['doc', sideHunksField], buildSideDecorations), mergeTheme];
}

/**
 * Pairs each hunk's line span in the result pane (`a`) with its span in one side pane (`b`), for
 * synchronized scrolling via `mapLine` (swap `a`/`b` to map the other way).
 *
 * @param state - The result pane's state.
 * @param sideDocument - The side pane's document.
 * @param side - Which side pane.
 * @returns The aligned spans, in order.
 */
export function alignmentSegments(state: EditorState, sideDocument: Text, side: MergeSide): AlignedSegment[] {
  return getMergeHunks(state).map((hunk) => ({
    a: rangeToLineSpan(state.doc, hunk),
    b: rangeToLineSpan(sideDocument, side === 'ours' ? hunk.ours : hunk.theirs),
  }));
}
