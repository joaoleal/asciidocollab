import { WidgetType, type EditorView } from '@codemirror/view';
import type { StateEffect } from '@codemirror/state';
import type { RenameSuggestionStatus, SymbolKind } from './types';
import { applyRequestEffect, dismissRequestEffect, undoRequestEffect } from './rename-suggestion-effects';

/**
 * The inline rename-suggestion widget.
 *
 * A CodeMirror block widget rendered just below the renamed definition. It is plain DOM (not React)
 * so it can live inside the editor's decoration layer, and it is provided from a StateField (block
 * widgets may not come from a plugin). Buttons dispatch request effects through the view — the
 * plugin, which holds the API config, performs the async work. All colours come from design tokens
 * via the `cm-ad-rename-suggestion*` classes in `editor-themes.css` (Principle V, light/dark).
 */

/** The visible data driving the widget — everything that affects rendering, for `eq()` reuse. */
export interface RenameSuggestionWidgetData {
  /** The name being rewritten from. */
  oldName: string;
  /** The name being rewritten to. */
  newName: string;
  /** The kind of symbol being renamed. */
  kind: SymbolKind;
  /** Number of references/occurrences that would be rewritten. */
  usageCount: number;
  /** Number of files affected. */
  fileCount: number;
  /** New name collides with an existing same-kind symbol → apply blocked. */
  collision: boolean;
  /** The author just typed on to this name; usage/collision not yet re-confirmed → apply blocked. */
  revalidating: boolean;
  /** Whether this is an offer, or the outcome of an apply or undo → show the undo affordance. */
  status: RenameSuggestionStatus;
  /** Why the last apply or undo did not go through → shown, with the button offered for another try. */
  failure?: string;
  /** One sentence for each file with places that this failure left unchanged. */
  failureLeft?: readonly string[];
  /** One sentence for each file with places left unchanged by a rename or undo that reached others. */
  left?: readonly string[];
}

/**
 * Compact impact summary kept short so the whole offer fits one line even with the file tree and
 * HTML preview open. References always show; the file count is omitted for the common single-file
 * case (it is just noise) and only appears when the rename spans more than one file.
 *
 * @param usageCount - Number of references that would be rewritten.
 * @param fileCount - Number of files affected.
 * @returns For example `1 ref`, `7 refs`, or `7 refs · 3 files`.
 */
const impact = (usageCount: number, fileCount: number): string => {
  const references = `${usageCount} ref${usageCount === 1 ? '' : 's'}`;
  return fileCount > 1 ? `${references} · ${fileCount} files` : references;
};

/** A monospaced, truncatable name chip; the full identifier stays in the title when it clips. */
const nameChip = (text: string, variant: 'old' | 'new'): HTMLElement => {
  const element = document.createElement('code');
  element.className = `cm-ad-rename-suggestion-name cm-ad-rename-suggestion-name-${variant}`;
  element.textContent = text;
  element.title = text;
  return element;
};

/** The `old → new` fragment shared by the offer and applied states. */
const renameFragment = (oldName: string, newName: string): Node[] => {
  const arrow = document.createElement('span');
  arrow.className = 'cm-ad-rename-suggestion-arrow';
  arrow.textContent = '→';
  arrow.setAttribute('aria-hidden', 'true');
  return [nameChip(oldName, 'old'), arrow, nameChip(newName, 'new')];
};

/** Introduces the places a rename or undo did not change. Some may need nothing: someone can have deleted them. */
const leftHeading = (): HTMLElement => {
  const element = document.createElement('p');
  element.className = 'cm-ad-rename-suggestion-left-heading';
  element.textContent = 'Some places need a look:';
  return element;
};

/** The reason the server did not carry out the rename, on its own line below the buttons. */
const failureLine = (text: string): HTMLElement => {
  const element = document.createElement('span');
  element.className = 'cm-ad-rename-suggestion-failure';
  element.dataset.testid = 'rename-suggestion-failure';
  element.setAttribute('role', 'alert');
  element.textContent = text;
  return element;
};

/** Whether two lists hold the same sentences, or are both absent. */
const sameSentences = (a: readonly string[] | undefined, b: readonly string[] | undefined): boolean =>
  a?.length === b?.length && (a ?? []).every((sentence, index) => sentence === b?.[index]);

/** How many sentences about places left unchanged are shown before the rest is folded away. */
const SHOWN_LEFT = 3;

/** A list with one item for each sentence. */
const sentenceList = (sentences: readonly string[]): HTMLElement => {
  const list = document.createElement('ul');
  for (const sentence of sentences) {
    const item = document.createElement('li');
    item.textContent = sentence;
    list.append(item);
  }
  return list;
};

/** The places left unchanged, below the buttons: the first few, and the others behind "and N more". */
const leftPlaces = (sentences: readonly string[], view: EditorView, heading?: HTMLElement): HTMLElement => {
  const element = document.createElement('div');
  element.className = 'cm-ad-rename-suggestion-left scroll-area';
  element.dataset.testid = 'rename-suggestion-left';
  element.setAttribute('role', 'alert');
  if (heading) element.append(heading);
  element.append(sentenceList(sentences.slice(0, SHOWN_LEFT)));
  const rest = sentences.slice(SHOWN_LEFT);
  if (rest.length > 0) {
    const more = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = `and ${rest.length} more`;
    more.append(summary, sentenceList(rest));
    more.addEventListener('toggle', () => view.requestMeasure()); // the lines below the box have moved
    element.append(more);
  }
  return element;
};

/** The block widget rendered below a renamed definition offering the project-wide refactor. */
export class RenameSuggestionWidget extends WidgetType {
  /**
   * @param data - The visible data driving the widget's rendering.
   */
  constructor(private readonly data: RenameSuggestionWidgetData) {
    super();
  }

  /** Two widgets are equal (and the DOM is reused) only when the visible data matches. */
  eq(other: RenameSuggestionWidget): boolean {
    const a = this.data;
    const b = other.data;
    return (
      a.oldName === b.oldName &&
      a.newName === b.newName &&
      a.kind === b.kind &&
      a.usageCount === b.usageCount &&
      a.fileCount === b.fileCount &&
      a.collision === b.collision &&
      a.revalidating === b.revalidating &&
      a.status === b.status &&
      a.failure === b.failure &&
      sameSentences(a.failureLeft, b.failureLeft) &&
      sameSentences(a.left, b.left)
    );
  }

  /**
   * Build the widget DOM for the current state (offer, collision, or outcome).
   *
   * @param view - The editor view, used to dispatch button request effects.
   * @returns The widget's root element.
   */
  toDOM(view: EditorView): HTMLElement {
    const root = document.createElement('div');
    root.className = 'cm-ad-rename-suggestion';
    root.dataset.testid = 'rename-suggestion';
    root.setAttribute('role', 'status');
    this.fill(root, view);
    return root;
  }

  /**
   * Shows this widget's state in the box that is already on the page, so that a screen reader hears what
   * changed and the keyboard focus stays in the box.
   *
   * @param dom - The box drawn for the previous state.
   * @param view - The editor view, used to dispatch button request effects.
   * @returns True, as every state can be shown in the same box.
   */
  updateDOM(dom: HTMLElement, view: EditorView): boolean {
    const focused = document.activeElement;
    const pressed = focused instanceof HTMLElement && dom.contains(focused) ? focused : null;
    this.fill(dom, view);
    if (!pressed) return true;
    const same = [...dom.querySelectorAll('button')].find((b) => b.dataset.testid === pressed.dataset.testid && !b.disabled);
    // Not another button: the same key pressed twice would carry out what the author has not read yet.
    if (!same) dom.tabIndex = -1;
    (same ?? dom).focus();
    return true;
  }

  /** Draws the current state (offer, collision, or outcome) into the box, in place of what it held. */
  private fill(root: HTMLElement, view: EditorView): void {
    root.replaceChildren();
    root.dataset.collision = String(this.data.collision);
    root.dataset.failed = String(this.data.failure !== undefined);
    root.dataset.left = String(this.data.left !== undefined || this.data.failureLeft !== undefined);

    const message = document.createElement('span');
    message.className = 'cm-ad-rename-suggestion-msg';

    const button = (
      label: string,
      testid: string,
      variant: string,
      effect: StateEffect<null>,
      options: { disabled?: boolean; title?: string } = {},
    ): HTMLButtonElement => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `cm-ad-rename-suggestion-btn cm-ad-rename-suggestion-btn-${variant}`;
      b.dataset.testid = testid;
      b.textContent = label;
      b.disabled = options.disabled ?? false;
      if (options.title) b.title = options.title;
      b.addEventListener('click', (event) => {
        event.preventDefault();
        if (b.disabled) return;
        view.dispatch({ effects: effect });
      });
      return b;
    };

    if (this.data.status !== 'visible') {
      const undone = this.data.status === 'undone';
      const unconfirmed = this.data.status === 'unconfirmed';
      if (this.data.status === 'unused') {
        message.append('No use of ', nameChip(this.data.oldName, 'old'), ' is left to rename');
      } else {
        const outcome = undone ? 'Undone ' : 'Renamed ';
        message.append(unconfirmed ? 'Rename ' : outcome, ...renameFragment(this.data.oldName, this.data.newName));
      }
      root.append(message);
      if (unconfirmed) root.append(button('Retry', 'rename-suggestion-apply', 'primary', applyRequestEffect.of(null)));
      // A section heading's rename is not reversible by the tool: it never retyped the heading, so an
      // undo would rewrite references back to an id no heading carries (a dangling reference). Offer
      // Undo only for anchors/attributes, whose definition the rewrite genuinely restores.
      if (this.data.kind !== 'heading') {
        root.append(button(undone ? 'Retry undo' : 'Undo', 'rename-suggestion-undo', unconfirmed ? 'ghost' : 'primary', undoRequestEffect.of(null)));
      }
      root.append(button('Dismiss', 'rename-suggestion-dismiss', 'ghost', dismissRequestEffect.of(null)));
      this.appendReasons(root, view);
      return;
    }

    if (this.data.collision) {
      message.append(nameChip(this.data.newName, 'new'), ' already exists');
      root.append(message, button('Dismiss', 'rename-suggestion-dismiss', 'ghost', dismissRequestEffect.of(null)));
      return;
    }

    const meta = document.createElement('span');
    meta.className = 'cm-ad-rename-suggestion-meta';
    // While revalidating, the name just changed and its impact/collision is still being re-confirmed;
    // show the invariant reference count but signal that Apply is momentarily unavailable.
    meta.textContent = this.data.revalidating ? 'checking…' : impact(this.data.usageCount, this.data.fileCount);
    message.append('Rename ', ...renameFragment(this.data.oldName, this.data.newName), meta);
    root.append(
      message,
      button(this.data.failure === undefined ? 'Apply' : 'Retry', 'rename-suggestion-apply', 'primary', applyRequestEffect.of(null), {
        disabled: this.data.revalidating,
        title: this.data.revalidating ? 'Checking references…' : undefined,
      }),
      button('Dismiss', 'rename-suggestion-dismiss', 'ghost', dismissRequestEffect.of(null)),
    );
    this.appendReasons(root, view);
  }

  /** Adds the places that were left, then why the last try did not go through and the places that one left. */
  private appendReasons(root: HTMLElement, view: EditorView): void {
    if (this.data.left !== undefined) root.append(leftPlaces(this.data.left, view, leftHeading()));
    if (this.data.failure !== undefined) root.append(failureLine(this.data.failure));
    if (this.data.failureLeft !== undefined) root.append(leftPlaces(this.data.failureLeft, view));
  }

  /** Buttons manage their own clicks; keep other DOM events from bubbling into the editor. */
  ignoreEvent(_event: Event): boolean {
    return true;
  }
}
