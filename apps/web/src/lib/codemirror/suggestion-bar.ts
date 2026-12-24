/**
 * The bar that answers a suggestion in the text. It floats just below the change, so it takes no room in
 * the document, and shows only while the pointer or the cursor is on the change: a tap does the same on
 * a touch screen. Moving away or Escape closes it, and a shortcut moves the keyboard focus into it.
 */
import { EditorView, showTooltip, ViewPlugin, type Command, type Rect, type Tooltip, type TooltipView } from '@codemirror/view';
import { StateEffect, StateField, type EditorState, type Extension, type Transaction } from '@codemirror/state';
import { appendVisibleText } from '@/lib/codemirror/invisible-char-marks';
import { createDecisionButtons, sameControls, type SuggestionControls, type SuggestionDeciderAccessor } from '@/lib/codemirror/suggestion-widgets';

/** How long the pointer rests on a change before its bar shows, so crossing the text shows nothing. */
export const BAR_OPEN_DELAY_MS = 150;

/** How long the bar stays after the pointer left, enough to cross from the change to the bar. */
export const BAR_CLOSE_DELAY_MS = 300;

/** A change the bar can answer. */
export interface BarTarget {
  /** Offset where the change starts. */
  from: number;
  /** Offset just past it. */
  to: number;
  /** What its buttons allow. */
  controls: SuggestionControls;
}

/** Where the bar finds the changes of the document. */
export interface BarSource {
  /**
   * Finds a change by its suggestion.
   *
   * @param state - The document as it is now.
   * @param id - Which suggestion.
   * @returns The change, or null when the bar cannot answer it.
   */
  byId(state: EditorState, id: string): BarTarget | null;
  /**
   * Finds the change at an offset, edges included.
   *
   * @param state - The document as it is now.
   * @param position - The offset.
   * @returns The change, or null where there is none to answer.
   */
  at(state: EditorState, position: number): BarTarget | null;
}

interface ShownBar {
  controls: SuggestionControls;
  tooltip: Tooltip;
}

interface BarState {
  /** The suggestion the pointer is on. */
  pointed: string | null;
  /** Whether the keyboard focus is in the editor, so its cursor counts. */
  focused: boolean;
  /** The suggestion whose bar was closed with Escape; it stays closed until the person moves away. */
  dismissed: string | null;
  shown: ShownBar | null;
}

const updateBarEffect = StateEffect.define<Partial<Pick<BarState, 'pointed' | 'focused' | 'dismissed'>>>();

const BAR_SELECTOR = '.cm-suggestion-bar';
const TARGET_SELECTOR = '[data-suggestion-id]';

/** The place of a whole change on screen, with the left edge of its last row. */
function placeOf(view: EditorView, id: string): Rect | null {
  const parts = [...view.contentDOM.querySelectorAll(`[data-suggestion-id="${CSS.escape(id)}"]`)];
  const rows = parts.flatMap((part) => [...part.getClientRects()]);
  if (rows.length === 0) return null;
  const bottom = Math.max(...rows.map((row) => row.bottom));
  const last = rows.filter((row) => row.bottom > bottom - row.height / 2);
  return {
    top: Math.min(...rows.map((row) => row.top)),
    bottom,
    left: Math.min(...last.map((row) => row.left)),
    right: Math.max(...last.map((row) => row.right)),
  };
}

function createBar(view: EditorView, controls: SuggestionControls, getDecider: SuggestionDeciderAccessor): TooltipView {
  const dom = document.createElement('div');
  dom.className = 'cm-suggestion-bar';
  dom.dataset.testid = 'suggestion-bar';
  dom.dataset.suggestionId = controls.id;
  dom.setAttribute('role', 'group');
  dom.setAttribute('aria-label', `Suggestion of ${controls.author}`);
  const author = document.createElement('span');
  author.className = 'cm-suggestion-author';
  appendVisibleText(author, controls.author);
  dom.append(...createDecisionButtons(controls, view, getDecider, { accept: '✓ Accept', reject: '✕ Reject' }), author);

  let hadFocus = false;
  dom.addEventListener('focusin', () => (hadFocus = true));
  // When the bar itself goes away the focus is lost in the same step; anything later is the person leaving.
  dom.addEventListener('focusout', () => setTimeout(() => (hadFocus = dom.contains(document.activeElement))));
  const closeOnEscape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    const inBar = dom.contains(document.activeElement);
    view.dispatch({ effects: updateBarEffect.of({ dismissed: controls.id }) });
    if (inBar) view.focus();
  };
  return {
    dom,
    offset: { x: 0, y: 2 },
    getCoords: (position) => placeOf(view, controls.id) ?? view.coordsAtPos(position) ?? view.dom.getBoundingClientRect(),
    // On the document: the bar shown by the pointer has to close wherever the keyboard focus is.
    mount: () => document.addEventListener('keydown', closeOnEscape),
    destroy: () => {
      document.removeEventListener('keydown', closeOnEscape);
      if (hadFocus) setTimeout(() => view.focus());
    },
  };
}

function show(target: BarTarget | null, before: ShownBar | null, getDecider: SuggestionDeciderAccessor): ShownBar | null {
  if (target === null) return null;
  const { controls, from, to } = target;
  if (before !== null && sameControls(before.controls, controls)) {
    if (before.tooltip.pos === from && before.tooltip.end === to) return before;
    // The same `create` keeps the drawn bar, and with it the keyboard focus, while the text around it changes.
    return { controls: before.controls, tooltip: { ...before.tooltip, pos: from, end: to } };
  }
  return { controls, tooltip: { pos: from, end: to, above: false, create: (view) => createBar(view, controls, getDecider) } };
}

function createField(source: BarSource, getDecider: SuggestionDeciderAccessor): StateField<BarState> {
  return StateField.define<BarState>({
    create: () => ({ pointed: null, focused: false, dismissed: null, shown: null }),
    update(value, transaction: Transaction) {
      const { state } = transaction;
      let { pointed, focused, dismissed } = value;
      for (const effect of transaction.effects) {
        if (effect.is(updateBarEffect)) ({ pointed, focused, dismissed } = { pointed, focused, dismissed, ...effect.value });
      }
      const { main } = state.selection;
      const underPointer = pointed === null ? null : source.byId(state, pointed);
      const target = underPointer ?? (focused && main.empty ? source.at(state, main.head) : null);
      if (dismissed !== target?.controls.id) dismissed = null;
      const shown = show(dismissed === null ? target : null, value.shown, getDecider);
      const same = pointed === value.pointed && focused === value.focused && dismissed === value.dismissed && shown === value.shown;
      return same ? value : { pointed, focused, dismissed, shown };
    },
    provide: (field) => showTooltip.from(field, ({ shown }) => shown?.tooltip ?? null),
  });
}

function suggestionAt(target: EventTarget | null): string | null {
  const marked = target instanceof Element ? target.closest(TARGET_SELECTOR) : null;
  return marked instanceof HTMLElement ? (marked.dataset.suggestionId ?? null) : null;
}

/** Follows the pointer and the keyboard focus, and tells the field where they are. */
function followPerson(field: StateField<BarState>): Extension {
  return ViewPlugin.fromClass(
    class {
      private pointerTimer: ReturnType<typeof setTimeout> | undefined;
      private focusTimer: ReturnType<typeof setTimeout> | undefined;
      private heading: string | null = null;

      constructor(private readonly view: EditorView) {
        view.dom.addEventListener('focusin', this.noteFocus);
        view.dom.addEventListener('focusout', this.noteFocus);
        view.dom.ownerDocument.addEventListener('pointerdown', this.press);
        view.dom.addEventListener('pointerover', this.move);
        view.dom.addEventListener('pointerleave', this.move);
      }

      destroy() {
        clearTimeout(this.pointerTimer);
        clearTimeout(this.focusTimer);
        this.view.dom.removeEventListener('focusin', this.noteFocus);
        this.view.dom.removeEventListener('focusout', this.noteFocus);
        this.view.dom.ownerDocument.removeEventListener('pointerdown', this.press);
        this.view.dom.removeEventListener('pointerover', this.move);
        this.view.dom.removeEventListener('pointerleave', this.move);
      }

      // Focus can move while the editor is updating, when it refuses a further change; so a moment later.
      private readonly noteFocus = () => {
        clearTimeout(this.focusTimer);
        this.focusTimer = setTimeout(() => {
          const focused = this.view.dom.contains(document.activeElement);
          if (focused !== this.view.state.field(field).focused) this.view.dispatch({ effects: updateBarEffect.of({ focused }) });
        });
      };

      private readonly move = (event: PointerEvent) => {
        if (event.pointerType === 'touch') return;
        const id = event.type === 'pointerleave' ? null : suggestionAt(event.target);
        if (id === this.heading) return;
        this.heading = id;
        clearTimeout(this.pointerTimer);
        this.pointerTimer = setTimeout(() => this.point(id), id === null ? BAR_CLOSE_DELAY_MS : BAR_OPEN_DELAY_MS);
      };

      private readonly press = (event: PointerEvent) => {
        if (event.pointerType !== 'touch') return;
        const inside = event.target instanceof Node && this.view.dom.contains(event.target);
        this.point(inside ? suggestionAt(event.target) : null);
      };

      private point(pointed: string | null) {
        // Someone answering from the keyboard keeps the bar they are in.
        if (this.view.dom.querySelector(BAR_SELECTOR)?.contains(document.activeElement)) return;
        if (pointed !== this.view.state.field(field).pointed) this.view.dispatch({ effects: updateBarEffect.of({ pointed }) });
      }
    },
  );
}

/**
 * Moves the keyboard focus into the bar of the change at the cursor, opening it again if it was closed.
 *
 * @param view - The editor.
 * @returns False when the cursor is on no change that can be answered.
 */
export const answerSuggestionCommand: Command = (view) => {
  view.dispatch({ effects: updateBarEffect.of({ pointed: null, focused: true, dismissed: null }) });
  const button = view.dom.querySelector<HTMLButtonElement>(`${BAR_SELECTOR} button:not(:disabled)`);
  button?.focus();
  return button !== null;
};

const color = (token: string) => `hsl(var(${token}))`;

const theme = EditorView.theme({
  '.cm-tooltip.cm-suggestion-bar': {
    display: 'flex',
    alignItems: 'center',
    gap: '4px',
    padding: '3px',
    maxWidth: 'min(28rem, calc(100vw - 16px))',
    boxShadow: '0 4px 12px rgb(0 0 0 / 0.15)',
    fontFamily: 'var(--font-sans, sans-serif)',
    fontSize: '12px',
  },
  '.cm-suggestion-bar .cm-suggestion-button': { fontSize: '12px', minHeight: '24px', padding: '0 8px', whiteSpace: 'nowrap', flexShrink: '0' },
  '.cm-suggestion-author': { padding: '0 6px', color: color('--muted-foreground'), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  '@media (pointer: coarse)': { '.cm-suggestion-bar .cm-suggestion-button': { minHeight: '36px', padding: '0 12px' } },
});

/**
 * The floating bar; register it once per editor, after the field its source reads.
 *
 * @param source - Finds the changes that can be answered.
 * @param getDecider - Reads who handles accept and reject at the moment one is pressed.
 * @returns The extension.
 */
export function suggestionBar(source: BarSource, getDecider: SuggestionDeciderAccessor): Extension {
  const field = createField(source, getDecider);
  return [field, followPerson(field), theme];
}
