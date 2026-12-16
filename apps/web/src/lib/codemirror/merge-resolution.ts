/**
 * CodeMirror state for the three-pane conflict resolver: the editable RESULT pane tracks every
 * merge hunk's region as the author edits (mapped through each change, so a region keeps pointing at
 * its own text), records which conflicts are settled, and draws the regions plus per-conflict action
 * buttons; the two read-only SIDE panes ("ours" left, "theirs" right) only draw the regions they are
 * handed. All merge rules live in `@/lib/git/three-way-merge`; this module only adapts them to
 * editor state, decorations and transactions.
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
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';
import {
  hunkReplacement,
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
}

/** Everything the result pane tracks. */
interface MergeResultState {
  hunks: readonly TrackedHunk[];
  /** The hunk navigation and the toolbar's actions are aimed at, or null. */
  active: number | null;
}

/** What a resolver action does to a hunk: take side text, or `ignore` (keep the result as it is). */
export type ResolverAction = HunkAction | 'ignore';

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

/** Per-conflict buttons drawn above an unresolved conflict's region in the result pane. */
class HunkActionsWidget extends WidgetType {
  constructor(private readonly index: number) {
    super();
  }

  override eq(other: HunkActionsWidget): boolean {
    return other.index === this.index;
  }

  override toDOM(view: EditorView): HTMLElement {
    const bar = document.createElement('div');
    bar.className = 'cm-merge-chunk-actions';
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', `Conflict ${this.index + 1} actions`);
    const actions: Array<[ResolverAction, string, string]> = [
      ['ours', 'Accept left', 'Replace this conflict with the left version'],
      ['theirs', 'Accept right', 'Replace this conflict with the right version'],
      ['ours-then-theirs', 'Left then right', 'Keep both versions, left first'],
      ['theirs-then-ours', 'Right then left', 'Keep both versions, right first'],
      ['ignore', 'Ignore', 'Keep the result as it is and mark this conflict resolved'],
    ];
    for (const [action, label, title] of actions) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.title = title;
      button.addEventListener('mousedown', (event) => event.preventDefault());
      button.addEventListener('click', () => {
        view.dispatch(applyHunkAction(view.state, this.index, action));
      });
      bar.append(button);
    }
    return bar;
  }

  override ignoreEvent(): boolean {
    return true;
  }
}

/** Line classes for every line a region covers; an empty region marks the line it sits before. */
function regionLineDecorations(document: Text, range: TextRange, className: string): Range<Decoration>[] {
  const span = rangeToLineSpan(document, range);
  if (span.to === span.from) {
    const line = document.lineAt(range.from);
    return [Decoration.line({ class: `${className} cm-merge-chunk-empty` }).range(line.from)];
  }
  const ranges: Range<Decoration>[] = [];
  for (let line = span.from; line < span.to && line < document.lines; line++) {
    ranges.push(Decoration.line({ class: className }).range(document.line(line + 1).from));
  }
  return ranges;
}

function buildResultDecorations(state: EditorState): DecorationSet {
  const { hunks, active } = state.field(mergeResultField);
  const ranges: Range<Decoration>[] = [];
  for (const [index, hunk] of hunks.entries()) {
    const status = resultHunkStatus(hunk);
    if (status === 'unresolved') {
      const lineStart = state.doc.lineAt(hunk.from).from;
      ranges.push(Decoration.widget({ widget: new HunkActionsWidget(index), block: true, side: -1 }).range(lineStart));
    }
    const className = `cm-merge-chunk cm-merge-chunk-${status}${index === active ? ' cm-merge-chunk-active' : ''}`;
    ranges.push(...regionLineDecorations(state.doc, hunk, className));
  }
  return Decoration.set(ranges, true);
}

/** Colors from the app's design tokens, so the resolver follows light/dark like the editor. */
const mergeTheme = EditorView.baseTheme({
  '.cm-merge-chunk-unresolved, .cm-merge-side-conflict': { backgroundColor: 'hsl(var(--destructive) / 0.14)' },
  '.cm-merge-chunk-resolved, .cm-merge-side-same': { backgroundColor: 'hsl(var(--success) / 0.12)' },
  '.cm-merge-chunk-merged, .cm-merge-side-differs': { backgroundColor: 'hsl(var(--info) / 0.12)' },
  '.cm-merge-chunk-empty': { backgroundColor: 'transparent', boxShadow: 'inset 0 2px 0 hsl(var(--info))' },
  '.cm-merge-chunk-unresolved.cm-merge-chunk-empty, .cm-merge-side-conflict.cm-merge-chunk-empty': {
    boxShadow: 'inset 0 2px 0 hsl(var(--destructive))',
  },
  '.cm-merge-chunk-active': { outline: '1px solid hsl(var(--ring))', outlineOffset: '-1px' },
  '.cm-merge-chunk-actions': {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '4px',
    padding: '2px 4px',
    fontFamily: 'inherit',
    fontSize: '11px',
    backgroundColor: 'hsl(var(--destructive) / 0.08)',
  },
  '.cm-merge-chunk-actions button': {
    border: '1px solid hsl(var(--border))',
    borderRadius: '4px',
    padding: '0 6px',
    background: 'hsl(var(--background))',
    color: 'hsl(var(--foreground))',
    cursor: 'pointer',
    // The pane wraps long lines; a button label must not wrap with them.
    whiteSpace: 'nowrap',
  },
});

/**
 * The result pane's tracking state, decorations and action buttons, seeded from a computed merge.
 * The first unresolved conflict (if any) starts active.
 *
 * @param hunks - The hunks of the merge whose `result` text the pane's document starts as.
 * @returns The extension to add to the result pane.
 */
export function mergeResultExtension(hunks: readonly MergeHunk[]): Extension {
  const tracked: TrackedHunk[] = hunks.map((hunk) => ({
    kind: hunk.kind,
    ours: hunk.ours,
    theirs: hunk.theirs,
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
    EditorView.decorations.compute(['doc', mergeResultField], buildResultDecorations),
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
  const effects = [setResolvedEffect.of({ index, resolved: true }), setActiveHunkEffect.of(index)];
  if (action === 'ignore') return { effects };
  return {
    changes: { from: hunk.from, to: hunk.to, insert: hunkReplacement(hunk, action) },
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
}

/** Which side pane, by the conflict stage it shows. */
export type MergeSide = 'ours' | 'theirs';

/**
 * Derives what one side pane should draw from the result pane's current state: each hunk's region
 * in that side, and whether the side's text matches what the result now holds there.
 *
 * @param state - The result pane's state.
 * @param side - Which side pane.
 * @returns The regions for {@link setSideHunksEffect}.
 */
export function sideHunksFor(state: EditorState, side: MergeSide): SideHunk[] {
  const active = getActiveHunk(state);
  return getMergeHunks(state).map((hunk, index) => {
    const range = side === 'ours' ? hunk.ours : hunk.theirs;
    const sideText = side === 'ours' ? hunk.oursText : hunk.theirsText;
    return {
      from: range.from,
      to: range.to,
      status: sideHunkStatus(hunk, sideText, state.doc.sliceString(hunk.from, hunk.to)),
      active: index === active,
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
  const ranges = state.field(sideHunksField).flatMap((hunk) =>
    regionLineDecorations(
      state.doc,
      hunk,
      `cm-merge-side-${hunk.status}${hunk.active ? ' cm-merge-chunk-active' : ''}`,
    ),
  );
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
