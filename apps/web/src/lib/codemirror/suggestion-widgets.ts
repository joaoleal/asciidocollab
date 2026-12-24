/**
 * What a suggestion draws inside the editor: the added words of a small change in its line, and a block
 * with its own accept and reject under the changed lines for a long one. Suggested text comes from
 * agents, so it is only ever set as text, with invisible characters named.
 */
import { WidgetType, type EditorView } from '@codemirror/view';
import { StateEffect } from '@codemirror/state';
import { appendVisibleText } from '@/lib/codemirror/invisible-char-marks';
import { countLines, createBlockDiff, describeSize, type BlockDiff, type TextChange } from '@/lib/review/suggestion-diff';

/** A person's answer to a suggestion. */
export type SuggestionDecision = 'accept' | 'reject';

/**
 * Handles a decision made in the editor.
 *
 * @param id - Which one the person answered.
 * @param decision - What the person chose.
 */
export type SuggestionDecider = (id: string, decision: SuggestionDecision) => void;

/** Reads the current decision handler; none while the person may only read. */
export type SuggestionDeciderAccessor = () => SuggestionDecider | null | undefined;

/** How a long suggestion's block is shown. */
export interface BlockView {
  /** Only its size and buttons show. */
  collapsed: boolean;
  /** The old text stands beside the new one. */
  sideBySide: boolean;
}

/** Changes how one suggestion's block is shown. */
export const setBlockViewEffect = StateEffect.define<{ id: string; view: BlockView }>();

/** What the controls of a suggestion need. */
export interface SuggestionControls {
  /** The suggestion. */
  id: string;
  /** Who made it, for the buttons' names. */
  author: string;
  /** Whether the person may decide at all. */
  canDecide: boolean;
  /** Whether it can be accepted: open, with its text still in place. */
  acceptable: boolean;
  /** Being accepted by someone right now: the buttons wait. */
  busy: boolean;
}

/**
 * Tells whether the drawn buttons can stay.
 *
 * @param a - What they were drawn for.
 * @param b - What they would be drawn for now.
 * @returns True when nothing they show differs.
 */
export function sameControls(a: SuggestionControls, b: SuggestionControls): boolean {
  return a.id === b.id && a.author === b.author && a.canDecide === b.canDecide && a.acceptable === b.acceptable && a.busy === b.busy;
}

/** Everything the block of a long suggestion shows. */
export interface SuggestionBlock extends SuggestionControls {
  /** The change. */
  change: TextChange;
  /** How it is shown. */
  view: BlockView;
}

const ROW_HEIGHT_PX = 20;
const BLOCK_MAX_HEIGHT_PX = 384;

/**
 * Creates one of a widget's buttons.
 *
 * @param text - What it shows.
 * @param label - Its accessible name and tooltip.
 * @param onPress - What pressing does.
 * @returns An element that never takes the focus from the editor by itself.
 */
function createButton(text: string, label: string, onPress: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'cm-suggestion-button';
  button.textContent = text;
  button.title = label;
  button.setAttribute('aria-label', label);
  // Pressing must not move the caret or the selection under the widget.
  button.addEventListener('mousedown', (event) => event.preventDefault());
  button.addEventListener('click', (event) => {
    event.preventDefault();
    onPress();
  });
  return button;
}

/**
 * Creates the buttons that answer a suggestion.
 *
 * @param controls - Whose buttons, and what they allow.
 * @param view - The editor, which keeps the keyboard focus after an answer.
 * @param getDecider - Reads who handles an answer.
 * @param texts - What each button shows.
 * @returns Accept and reject, reject alone for an outdated one, or none for someone who may only read.
 */
export function createDecisionButtons(
  controls: SuggestionControls,
  view: EditorView,
  getDecider: SuggestionDeciderAccessor,
  texts: Readonly<Record<SuggestionDecision, string>>,
): HTMLElement[] {
  if (!controls.canDecide) return [];
  const decide = (decision: SuggestionDecision) => {
    getDecider()?.(controls.id, decision);
    // The pressed button goes away with the suggestion; the caret takes the focus back, if it was here at all.
    if (view.dom.contains(document.activeElement)) view.focus();
  };
  const reject = createButton(texts.reject, `Reject suggestion of ${controls.author}`, () => decide('reject'));
  reject.dataset.testid = 'suggestion-inline-reject';
  reject.disabled = controls.busy;
  if (!controls.acceptable && !controls.busy) return [reject];
  const accept = createButton(texts.accept, `Accept suggestion of ${controls.author}`, () => decide('accept'));
  accept.dataset.testid = 'suggestion-inline-accept';
  accept.disabled = controls.busy;
  return [accept, reject];
}

/** Words a small change adds, drawn where they would go. */
export class AddedTextWidget extends WidgetType {
  /**
   * Shows added text inside its line.
   *
   * @param id - The suggestion it belongs to.
   * @param text - The words that are not in the document yet.
   * @param replacing - Whether they follow the words they replace, which a gap then sets apart.
   */
  constructor(
    private readonly id: string,
    private readonly text: string,
    private readonly replacing: boolean,
  ) {
    super();
  }

  /**
   * Lets the editor keep what is drawn.
   *
   * @param other - The widget drawn before.
   * @returns True when it shows the same text for the same suggestion.
   */
  eq(other: AddedTextWidget): boolean {
    return other.id === this.id && other.text === this.text && other.replacing === this.replacing;
  }

  /**
   * Draws the text.
   *
   * @returns The highlighted text.
   */
  toDOM(): HTMLElement {
    const element = document.createElement('ins');
    element.className = this.replacing ? 'cm-suggestion-added cm-suggestion-replacing' : 'cm-suggestion-added';
    element.dataset.reviewId = this.id;
    element.dataset.suggestionId = this.id;
    appendVisibleText(element, this.text);
    return element;
  }
}

/** The words that say a change no longer fits its text, after that text. */
export class OutdatedNoteWidget extends WidgetType {
  /**
   * Marks one suggestion as outdated.
   *
   * @param id - The suggestion.
   */
  constructor(private readonly id: string) {
    super();
  }

  /**
   * Lets the editor keep what is drawn.
   *
   * @param other - The widget drawn before.
   * @returns True when it stands for the same suggestion.
   */
  eq(other: OutdatedNoteWidget): boolean {
    return other.id === this.id;
  }

  /**
   * Draws the note.
   *
   * @returns The words.
   */
  toDOM(): HTMLElement {
    const note = document.createElement('span');
    note.className = 'cm-suggestion-note';
    note.dataset.suggestionId = this.id;
    note.textContent = 'Outdated suggestion';
    return note;
  }
}

/** The observers of drawn blocks, stopped when their widget is removed. */
const OBSERVERS = new WeakMap<HTMLElement, IntersectionObserver>();

/** Draws one block of text; its changed words stand out once {@link markWords} ran. */
function createTextBlock(text: string): HTMLElement {
  const block = document.createElement('div');
  block.className = 'cm-suggestion-text';
  appendVisibleText(block, text);
  return block;
}

function markWords(block: HTMLElement, text: string, words: readonly { from: number; to: number }[], className: string): void {
  if (words.length === 0) return;
  const parts = document.createDocumentFragment();
  let position = 0;
  for (const { from, to } of words) {
    appendVisibleText(parts, text.slice(position, from));
    const word = document.createElement('span');
    word.className = className;
    appendVisibleText(word, text.slice(from, to));
    parts.append(word);
    position = to;
  }
  appendVisibleText(parts, text.slice(position));
  block.replaceChildren(parts);
}

/** The new text of a long change, with the old one beside it on request. */
export class SuggestionBlockWidget extends WidgetType {
  /**
   * Shows a long change under the lines it replaces.
   *
   * @param block - The change and how it is shown.
   * @param getDecider - Reads who handles a decision.
   */
  constructor(
    private readonly block: SuggestionBlock,
    private readonly getDecider: SuggestionDeciderAccessor,
  ) {
    super();
  }

  /** How tall the block roughly is, so scrolling past an unseen one does not jump. */
  get estimatedHeight(): number {
    if (this.block.view.collapsed) return ROW_HEIGHT_PX * 2;
    return Math.min(BLOCK_MAX_HEIGHT_PX, (countLines(this.block.change.after) + 2) * ROW_HEIGHT_PX);
  }

  /**
   * Lets the editor keep the drawn block while the person types elsewhere.
   *
   * @param other - The widget drawn before.
   * @returns True when nothing it shows differs.
   */
  eq(other: SuggestionBlockWidget): boolean {
    const [mine, theirs] = [this.block, other.block];
    return (
      sameControls(mine, theirs) &&
      mine.change.before === theirs.change.before &&
      mine.change.after === theirs.change.after &&
      mine.view.collapsed === theirs.view.collapsed &&
      mine.view.sideBySide === theirs.view.sideBySide
    );
  }

  /**
   * Draws the block: its size and buttons, then the text.
   *
   * @param view - The editor it stands in.
   * @returns An element to place below the changed lines.
   */
  toDOM(view: EditorView): HTMLElement {
    const { id, change, view: shown, author } = this.block;
    const element = document.createElement('div');
    element.className = 'cm-suggestion-block';
    element.dataset.testid = 'suggestion-block';
    element.dataset.suggestionId = id;
    element.setAttribute('role', 'group');
    element.setAttribute('aria-label', `Suggestion of ${author}`);

    const header = document.createElement('div');
    header.className = 'cm-suggestion-header';
    const size = document.createElement('span');
    size.className = 'cm-suggestion-size';
    size.textContent = describeSize(change);
    const show = (next: Partial<BlockView>) => view.dispatch({ effects: setBlockViewEffect.of({ id, view: { ...shown, ...next } }) });
    const collapse = createButton(shown.collapsed ? 'Show' : 'Hide', shown.collapsed ? 'Show the suggested text' : 'Hide the suggested text', () =>
      show({ collapsed: !shown.collapsed }),
    );
    collapse.setAttribute('aria-expanded', String(!shown.collapsed));
    header.append(size, collapse);
    if (!shown.collapsed && change.before !== '' && change.after !== '') {
      const compare = createButton('Side by side', 'Show the old text beside the new one', () => show({ sideBySide: !shown.sideBySide }));
      compare.setAttribute('aria-pressed', String(shown.sideBySide));
      header.append(compare);
    }
    // Kept in one piece, so a narrow editor never puts the two answers on different rows.
    const decisions = document.createElement('span');
    decisions.className = 'cm-suggestion-controls';
    decisions.append(...createDecisionButtons(this.block, view, this.getDecider, { accept: '✓', reject: '✕' }));
    header.append(decisions);
    // The editor measures the block without its margin, so the space around the frame is the block's padding.
    const frame = document.createElement('div');
    frame.className = 'cm-suggestion-frame';
    frame.append(header);
    element.append(frame);
    if (!shown.collapsed) this.appendText(element, frame);
    return element;
  }

  /**
   * Stops watching the block's texts once it is gone.
   *
   * @param dom - The drawn block.
   */
  destroy(dom: HTMLElement): void {
    OBSERVERS.get(dom)?.disconnect();
    OBSERVERS.delete(dom);
  }

  /**
   * Keeps clicks and scrolling in the block away from the editor.
   *
   * @returns Always true.
   */
  ignoreEvent(): boolean {
    return true;
  }

  private appendText(element: HTMLElement, frame: HTMLElement): void {
    const { change, view } = this.block;
    const diff = createBlockDiff(change);
    const scroller = document.createElement('div');
    scroller.className = view.sideBySide ? 'cm-suggestion-scroller cm-suggestion-columns scroll-area' : 'cm-suggestion-scroller scroll-area';
    scroller.tabIndex = 0;
    scroller.setAttribute('role', 'region');
    scroller.setAttribute('aria-label', view.sideBySide ? 'Old and suggested text' : 'Suggested text');
    const pending = new Map<Element, () => void>();
    const sides = view.sideBySide ? (['before', 'after'] as const) : (['after'] as const);
    for (const side of sides) scroller.append(createColumn(diff, side, pending));
    frame.append(scroller);

    // Words are compared for a block when it comes into view, so a very long change costs nothing up front.
    if (typeof IntersectionObserver === 'undefined') {
      for (const mark of pending.values()) mark();
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        observer.unobserve(entry.target);
        pending.get(entry.target)?.();
        pending.delete(entry.target);
      }
    });
    for (const block of pending.keys()) observer.observe(block);
    OBSERVERS.set(element, observer);
  }
}

/** Draws one side of a long change in blocks, and adds to `pending` what marks each block's words. */
function createColumn(diff: BlockDiff, side: 'before' | 'after', pending: Map<Element, () => void>): HTMLElement {
  const column = document.createElement('div');
  column.className = 'cm-suggestion-column';
  const className = side === 'before' ? 'cm-suggestion-removed' : 'cm-suggestion-added';
  for (const [index, { text }] of diff.blocks[side].entries()) {
    const block = createTextBlock(text);
    column.append(block);
    pending.set(block, () => markWords(block, text, diff.changedWords(side, index), className));
  }
  return column;
}
