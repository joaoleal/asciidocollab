/**
 * Shows the suggestions of a document in the editor. A small change reads in its own line: removed words
 * struck through, added words beside them. A longer one marks the lines it replaces and shows the new text
 * as one block below them. A floating bar accepts or rejects either.
 *
 * Suggestions arrive from outside through {@link setSuggestionsEffect}. Between those updates the ranges
 * follow the text, and only a suggestion whose own text was edited is compared again, so typing costs
 * the same with two hundred suggestions as with none.
 */
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { RangeSetBuilder, StateEffect, StateField, type ChangeDesc, type EditorState, type Extension, type Range, type Text } from '@codemirror/state';
import { invisibleCharDecorations } from '@/lib/codemirror/invisible-char-marks';
import { suggestionBar, type BarSource, type BarTarget } from '@/lib/codemirror/suggestion-bar';
import {
  AddedTextWidget,
  OutdatedNoteWidget,
  setBlockViewEffect,
  SuggestionBlockWidget,
  type BlockView,
  type SuggestionControls,
  type SuggestionDeciderAccessor,
} from '@/lib/codemirror/suggestion-widgets';
import { diffPieces, isLongChange, type DiffPiece, type TextChange } from '@/lib/review/suggestion-diff';

/** One suggestion placed in the open document. */
export interface EditorSuggestion {
  /** The suggestion. */
  id: string;
  /** Its version, which changes when anything about it does. */
  version: string;
  /** Offset where the text it replaces starts. */
  from: number;
  /** Offset just past that text; equal to `from` for an insertion. */
  to: number;
  /** The change. */
  change: TextChange;
  /** Who made it. */
  author: string;
  /** Whether it is open, being accepted right now, or no longer fits its text. */
  state: 'open' | 'accepting' | 'outdated';
}

/** What the editor shows of suggestions. */
export interface SuggestionsInView {
  /** The document's suggestions that have a place in it. */
  suggestions: readonly EditorSuggestion[];
  /** Whether the person may accept and reject. */
  canDecide: boolean;
}

/** Replaces the shown suggestions. */
export const setSuggestionsEffect = StateEffect.define<SuggestionsInView>();

/** A suggestion with what drawing it needs, worked out once per version of its text. */
interface PlacedSuggestion {
  suggestion: EditorSuggestion;
  /** Whether the document still has the text the suggestion replaces. */
  fits: boolean;
  /** The words of a small change; null for a long one. */
  pieces: DiffPiece[] | null;
}

interface SuggestionState {
  placed: readonly PlacedSuggestion[];
  canDecide: boolean;
  views: ReadonlyMap<string, BlockView>;
  decorations: DecorationSet;
}

const OPEN_BLOCK: BlockView = { collapsed: false, sideBySide: false };

function fitsAt(document: Text, { from, to, change }: EditorSuggestion): boolean {
  return to - from === change.before.length && document.sliceString(from, to) === change.before;
}

/** Works out one suggestion, keeping what was already known of the same version. */
function place(document: Text, suggestion: EditorSuggestion, known: PlacedSuggestion | undefined): PlacedSuggestion | null {
  if (suggestion.from > suggestion.to || suggestion.to > document.length) return null;
  const long = isLongChange(suggestion.change);
  const same = known !== undefined && known.suggestion.version === suggestion.version;
  return {
    suggestion,
    fits: fitsAt(document, suggestion),
    pieces: same ? known.pieces : (long ? null : diffPieces(suggestion.change)),
  };
}

function isOutdated({ suggestion, fits }: PlacedSuggestion): boolean {
  return suggestion.state === 'outdated' || !fits;
}

function controlsOf({ suggestion, fits }: PlacedSuggestion, canDecide: boolean): SuggestionControls {
  return {
    id: suggestion.id,
    author: suggestion.author,
    canDecide,
    acceptable: suggestion.state === 'open' && fits,
    busy: suggestion.state === 'accepting',
  };
}

/** Marks text of a small change, naming its suggestion for the pointer to find. */
function markText(id: string, className: string): Decoration {
  return Decoration.mark({ class: className, attributes: { 'data-suggestion-id': id } });
}

/** The decorations of a small change: struck words in place, added words between them. */
function drawInLine({ suggestion }: PlacedSuggestion, pieces: readonly DiffPiece[]): Range<Decoration>[] {
  const { id, from } = suggestion;
  const drawn: Range<Decoration>[] = [];
  let position = from;
  for (const [index, piece] of pieces.entries()) {
    if (piece.kind === 'added') {
      drawn.push(Decoration.widget({ widget: new AddedTextWidget(id, piece.text, pieces[index - 1]?.kind === 'removed'), side: 1 }).range(position));
      continue;
    }
    const mark = markText(id, piece.kind === 'removed' ? 'cm-suggestion-removed' : 'cm-suggestion-kept');
    drawn.push(mark.range(position, position + piece.text.length));
    position += piece.text.length;
  }
  return drawn;
}

function draw(document: Text, item: PlacedSuggestion, state: Omit<SuggestionState, 'decorations'>): Range<Decoration>[] {
  const { suggestion, pieces } = item;
  const { id, author, from, to, change } = suggestion;
  if (isOutdated(item)) {
    const mark = from < to ? [markText(id, 'cm-suggestion-outdated').range(from, to)] : [];
    return [...mark, Decoration.widget({ widget: new OutdatedNoteWidget(id), side: 2 }).range(to)];
  }
  if (pieces !== null) return drawInLine(item, pieces);
  const removed = from < to ? [markText(id, 'cm-suggestion-removed-lines').range(from, to)] : [];
  // Lines only taken away are struck in place; there is nothing to show below them.
  if (change.after === '') return removed;
  const widget = new SuggestionBlockWidget({ id, author, change, view: state.views.get(id) ?? OPEN_BLOCK });
  // A range that ends with a line break ends at the start of the next line; the block goes above that one.
  const lastLine = document.lineAt(Math.max(from, to - 1));
  const block = Decoration.widget({ widget, side: 1, block: true }).range(lastLine.to);
  return [...removed, block];
}

function drawAll(document: Text, state: Omit<SuggestionState, 'decorations'>): DecorationSet {
  return Decoration.set(
    state.placed.flatMap((item) => draw(document, item, state)),
    true,
  );
}

/** Moves the suggestions along with an edit; those whose text the edit touched are checked again. */
function follow(placed: readonly PlacedSuggestion[], changes: ChangeDesc, document: Text): { placed: PlacedSuggestion[]; redraw: boolean } {
  let redraw = false;
  const moved = placed.flatMap((item) => {
    const { from, to } = item.suggestion;
    // Text typed at either edge stays outside the change.
    const start = changes.mapPos(from, from === to ? -1 : 1);
    const end = Math.max(start, changes.mapPos(to, -1));
    const suggestion = { ...item.suggestion, from: start, to: end };
    if (changes.touchesRange(from, to) === false) return [{ ...item, suggestion }];
    const next = place(document, suggestion, item);
    if (next?.fits !== item.fits) redraw = true;
    return next === null ? [] : [next];
  });
  return { placed: moved, redraw };
}

function createField(): StateField<SuggestionState> {
  return StateField.define<SuggestionState>({
    create: () => ({ placed: [], canDecide: false, views: new Map(), decorations: Decoration.none }),
    update(value, transaction) {
      const { newDoc: document } = transaction;
      let { placed, canDecide, views, decorations } = value;
      let redraw = false;
      if (transaction.docChanged && placed.length > 0) {
        const followed = follow(placed, transaction.changes, document);
        placed = followed.placed;
        redraw = followed.redraw;
        decorations = decorations.map(transaction.changes);
      }
      for (const effect of transaction.effects) {
        if (effect.is(setSuggestionsEffect)) {
          const known = new Map(placed.map((item) => [item.suggestion.id, item]));
          placed = effect.value.suggestions.flatMap((suggestion) => place(document, suggestion, known.get(suggestion.id)) ?? []);
          canDecide = effect.value.canDecide;
          redraw = true;
        } else if (effect.is(setBlockViewEffect)) {
          views = new Map(views).set(effect.value.id, effect.value.view);
          redraw = true;
        }
      }
      if (placed === value.placed && !redraw) return value;
      const next = { placed, canDecide, views };
      return { ...next, decorations: redraw ? drawAll(document, next) : decorations };
    },
    provide: (field) => EditorView.decorations.from(field, ({ decorations }) => decorations),
  });
}

/** Finds the changes the floating bar answers, with how the new text of a long one is shown. */
function createBarSource(field: StateField<SuggestionState>): BarSource {
  const first = (state: EditorState, matches: (suggestion: EditorSuggestion) => boolean): BarTarget | null => {
    const { placed, canDecide, views } = state.field(field);
    const item = placed.find((each) => matches(each.suggestion));
    if (item === undefined) return null;
    const { id, from, to, change } = item.suggestion;
    const hasBlock = item.pieces === null && change.after !== '' && !isOutdated(item);
    const block = hasBlock ? { view: views.get(id) ?? OPEN_BLOCK, comparable: change.before !== '' } : null;
    return { from, to, controls: controlsOf(item, canDecide), block };
  };
  return {
    byId: (state, id) => first(state, (suggestion) => suggestion.id === id),
    // Between two changes that touch, the one that starts there.
    at: (state, position) =>
      first(state, ({ from, to }) => from <= position && position < to) ?? first(state, ({ from, to }) => from <= position && position <= to),
  };
}

/** Names the invisible characters in the text a suggestion replaces, for the part on screen. */
function nameInvisibleChars(field: StateField<SuggestionState>): Extension {
  const find = (view: EditorView): DecorationSet => {
    const builder = new RangeSetBuilder<Decoration>();
    const { placed } = view.state.field(field);
    const ranges = placed.map(({ suggestion }) => suggestion).toSorted((a, b) => a.from - b.from || a.to - b.to);
    for (const visible of view.visibleRanges) {
      let done = visible.from;
      for (const range of ranges) {
        const [from, to] = [Math.max(done, range.from), Math.min(visible.to, range.to)];
        if (from >= to) continue;
        for (const found of invisibleCharDecorations(view.state.sliceDoc(from, to), from)) builder.add(found.from, found.to, found.decoration);
        done = to;
      }
    }
    return builder.finish();
  };
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = find(view);
      }

      update(update: ViewUpdate) {
        if (update.docChanged || update.viewportChanged || update.startState.field(field).placed !== update.state.field(field).placed) {
          this.decorations = find(update.view);
        }
      }
    },
    { decorations: (plugin) => plugin.decorations },
  );
}

const color = (token: string, alpha = 1) => `hsl(var(${token}) / ${alpha})`;

const REMOVED_TEXT = { backgroundColor: color('--diff-removed', 0.22), textDecoration: `line-through ${color('--diff-removed')}` };

const theme = EditorView.theme({
  '.cm-suggestion-removed': { ...REMOVED_TEXT, borderRadius: '2px' },
  '.cm-suggestion-removed-lines': { backgroundColor: color('--diff-removed', 0.12), textDecoration: `line-through ${color('--diff-removed', 0.6)}` },
  '.cm-suggestion-outdated': { textDecoration: `underline dashed ${color('--warning')}`, textUnderlineOffset: '3px' },
  '.cm-suggestion-added': {
    backgroundColor: color('--diff-added', 0.24),
    boxShadow: `inset 0 -1.5px 0 ${color('--diff-added')}`,
    borderRadius: '2px',
    textDecoration: 'none',
    whiteSpace: 'pre-wrap',
  },
  '.cm-suggestion-replacing': { marginLeft: '3px' },
  '.cm-suggestion-note': { marginLeft: '4px', fontSize: '11px', color: color('--warning'), fontFamily: 'var(--font-sans, sans-serif)' },
  '.cm-suggestion-button': {
    border: `1px solid ${color('--border')}`,
    borderRadius: '4px',
    backgroundColor: color('--background'),
    color: color('--foreground'),
    fontSize: '11px',
    fontFamily: 'var(--font-sans, sans-serif)',
    lineHeight: '16px',
    minWidth: '20px',
    padding: '0 5px',
    cursor: 'pointer',
  },
  '.cm-suggestion-button:hover': { backgroundColor: color('--accent') },
  '.cm-suggestion-button:focus-visible': { outline: `2px solid ${color('--ring')}`, outlineOffset: '1px' },
  '.cm-suggestion-button:disabled': { opacity: '0.5', cursor: 'not-allowed' },
  '.cm-suggestion-button[aria-pressed="true"]': { backgroundColor: color('--accent') },
  '.cm-suggestion-block': { borderLeft: `3px solid ${color('--diff-added')}`, backgroundColor: color('--diff-added', 0.05) },
  '.cm-suggestion-size': { padding: '0 6px', fontSize: '11px', color: color('--muted-foreground'), fontFamily: 'var(--font-sans, sans-serif)' },
  '.cm-suggestion-scroller': { maxHeight: '22rem', overflow: 'auto', padding: '0 6px' },
  '.cm-suggestion-columns': { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' },
  '.cm-suggestion-column': { minWidth: '0' },
  '.cm-suggestion-text': { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' },
});

/**
 * The editor's suggestion layer; register it once per editor.
 *
 * @param getDecider - Reads who handles accept and reject at the moment one is pressed.
 * @returns The extension.
 */
export function suggestionDecorations(getDecider: SuggestionDeciderAccessor): Extension {
  const field = createField();
  return [field, nameInvisibleChars(field), suggestionBar(createBarSource(field), getDecider), theme];
}
