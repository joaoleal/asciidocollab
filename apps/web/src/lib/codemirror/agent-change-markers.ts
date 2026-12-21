/**
 * Marks the text agents changed directly, so a reader sees at once what a person did not write. The text
 * is underlined and a small flag stands at its start; pointing at either tells which agent changed it, for
 * whom and when. The flag carries the same words as its accessible name, and is all there is of a change
 * that only removed text.
 *
 * The changes arrive from outside through {@link setAgentChangesEffect}; between those updates the marks
 * follow the text.
 */
import { Decoration, EditorView, hoverTooltip, WidgetType, type DecorationSet, type Tooltip } from '@codemirror/view';
import { StateEffect, StateField, type ChangeDesc, type Extension, type Range } from '@codemirror/state';
import { appendVisibleText, splitInvisible } from '@/lib/codemirror/invisible-char-marks';

/** Class of the text an agent changed. */
export const AGENT_CHANGE_CLASS = 'cm-agent-change';

/** Most changes one place tells about; the older ones are counted. */
const CHANGES_TOLD = 5;

/** One change of an agent, placed in the open document. */
export interface PlacedAgentChange {
  /** The record of the change. */
  id: string;
  /** Offset where the changed text starts. */
  from: number;
  /** Offset just past it; equal to `from` when the change removed text and put none in its place. */
  to: number;
  /** The agent. */
  agentName: string;
  /** The person it acted for; empty once the account is gone. */
  actsFor: string;
  /** When it changed the text, in ISO format. */
  appliedAt: string;
}

/** Replaces the shown changes, given with the latest first. */
export const setAgentChangesEffect = StateEffect.define<readonly PlacedAgentChange[]>();

/** Who changed the text, and for whom: names other people chose. */
function authorOf({ agentName, actsFor }: PlacedAgentChange): string {
  return actsFor === '' ? agentName : `${agentName} for ${actsFor}`;
}

/** When the text changed, as this browser writes dates; its spaces may be unusual ones and stay as they are. */
function timeOf({ appliedAt }: PlacedAgentChange): string {
  return new Date(appliedAt).toLocaleString();
}

function countEarlier(count: number): string {
  return `and ${count} earlier ${count === 1 ? 'change' : 'changes'}`;
}

/** The text with the characters nobody sees replaced by their names, for where only a string fits. */
function withNamedChars(text: string): string {
  return splitInvisible(text)
    .map((run) => (run.mark === null ? run.text : `[${run.mark.label}]`))
    .join('');
}

/** The flag at the start of changed text. */
class ChangeFlag extends WidgetType {
  /**
   * Draws the flag of one place.
   *
   * @param name - Its accessible name.
   */
  constructor(private readonly name: string) {
    super();
  }

  /**
   * Tells whether a drawn flag can stay.
   *
   * @param other - The flag drawn before.
   * @returns True when it says the same.
   */
  eq(other: ChangeFlag): boolean {
    return other.name === this.name;
  }

  /**
   * Draws the flag.
   *
   * @returns An element that takes no room in the line.
   */
  toDOM(): HTMLElement {
    const flag = document.createElement('span');
    flag.className = 'cm-agent-change-flag';
    flag.setAttribute('role', 'img');
    flag.setAttribute('aria-label', this.name);
    return flag;
  }

  /**
   * Leaves pointer and key events to the editor.
   *
   * @returns Always false.
   */
  ignoreEvent(): boolean {
    return false;
  }
}

const CHANGED_TEXT = Decoration.mark({ class: AGENT_CHANGE_CLASS });

function draw(changes: readonly PlacedAgentChange[]): DecorationSet {
  const starts = new Map<number, PlacedAgentChange[]>();
  for (const change of changes) {
    const others = starts.get(change.from);
    if (others === undefined) starts.set(change.from, [change]);
    else others.push(change);
  }
  const drawn: Range<Decoration>[] = [];
  for (const [position, [latest, ...earlier]] of starts) {
    const name = `Changed by ${withNamedChars(authorOf(latest))}, ${timeOf(latest)}`;
    const widget = new ChangeFlag(earlier.length === 0 ? name : `${name}, ${countEarlier(earlier.length)}`);
    drawn.push(Decoration.widget({ widget, side: -1 }).range(position));
    // One underline is enough however many changes start here: the longest covers the others.
    const end = Math.max(latest.to, ...earlier.map(({ to }) => to));
    if (end > position) drawn.push(CHANGED_TEXT.range(position, end));
  }
  return Decoration.set(drawn, true);
}

/** Moves a change along with an edit; text typed at either edge is not the agent's. */
function follow(change: PlacedAgentChange, edit: ChangeDesc): PlacedAgentChange {
  const from = edit.mapPos(change.from, change.from === change.to ? -1 : 1);
  return { ...change, from, to: Math.max(from, edit.mapPos(change.to, -1)) };
}

interface MarkerState {
  changes: readonly PlacedAgentChange[];
  decorations: DecorationSet;
}

const markerField = StateField.define<MarkerState>({
  create: () => ({ changes: [], decorations: Decoration.none }),
  update(value, transaction) {
    let { changes, decorations } = value;
    if (transaction.docChanged && changes.length > 0) {
      changes = changes.map((change) => follow(change, transaction.changes));
      decorations = decorations.map(transaction.changes);
    }
    for (const effect of transaction.effects) {
      if (!effect.is(setAgentChangesEffect)) continue;
      changes = effect.value.filter(({ from, to }) => from >= 0 && from <= to && to <= transaction.newDoc.length);
      decorations = draw(changes);
    }
    return changes === value.changes ? value : { changes, decorations };
  },
  provide: (field) => EditorView.decorations.from(field, ({ decorations }) => decorations),
});

/** Whether a change covers the character on one side of a position, or stands at the position itself. */
function covers({ from, to }: PlacedAgentChange, position: number, side: -1 | 1): boolean {
  if (from === to) return position === from;
  return side < 0 ? from < position && position <= to : from <= position && position < to;
}

/**
 * Says who changed the text at a place.
 *
 * @param view - The editor.
 * @param position - Where the pointer is.
 * @param side - On which side of that position.
 * @returns The tooltip, or null where no agent changed the text.
 */
export function agentChangeTooltipAt(view: EditorView, position: number, side: -1 | 1): Tooltip | null {
  const { changes } = view.state.field(markerField);
  const here = changes.filter((change) => covers(change, position, side));
  if (here.length === 0) return null;
  return {
    pos: Math.max(...here.map(({ from }) => from)),
    end: Math.min(...here.map(({ to }) => to)),
    above: true,
    create: () => {
      const dom = document.createElement('div');
      dom.className = 'cm-agent-change-tooltip';
      for (const change of here.slice(0, CHANGES_TOLD)) {
        const row = document.createElement('div');
        row.append('Changed by ');
        appendVisibleText(row, authorOf(change));
        row.append(`, ${timeOf(change)}`);
        dom.append(row);
      }
      if (here.length > CHANGES_TOLD) {
        const rest = document.createElement('div');
        rest.textContent = countEarlier(here.length - CHANGES_TOLD);
        dom.append(rest);
      }
      return { dom };
    },
  };
}

const theme = EditorView.theme({
  [`.${AGENT_CHANGE_CLASS}`]: { textDecoration: 'underline dotted 2px hsl(var(--agent))', textUnderlineOffset: '4px' },
  '.cm-agent-change-flag': { display: 'inline-block', position: 'relative', width: '0', height: '1em', verticalAlign: 'text-bottom' },
  '.cm-agent-change-flag::before': {
    content: '""',
    position: 'absolute',
    top: '-3px',
    left: '-1px',
    borderTop: '7px solid hsl(var(--agent))',
    borderRight: '7px solid transparent',
  },
  '.cm-agent-change-tooltip': { padding: '4px 8px', fontSize: '12px', fontFamily: 'var(--font-sans, sans-serif)', maxWidth: '28rem' },
});

/**
 * The editor's layer of agent change marks; register it once per editor.
 *
 * @returns The extension.
 */
export function agentChangeMarkers(): Extension {
  return [markerField, hoverTooltip(agentChangeTooltipAt), theme];
}
