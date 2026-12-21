/**
 * Shows where agents work in the open file: a band beside the lines an agent claimed, labelled with whose
 * it is, and a cursor behind the text it changed last. Neither is an obstacle: people type in a claimed
 * region as anywhere else, only other agents stay out.
 *
 * Everything is read from awareness, where collab publishes the agents, and placed anew with each
 * transaction, as the cursors of other people are: the shared-text plugin dispatches one on every change of
 * awareness.
 */
import * as Y from 'yjs';
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import type { Extension, Range } from '@codemirror/state';
import { ySyncFacet } from 'y-codemirror.next';
import { readAgentAwareness, type AgentAwarenessPlace, type AgentAwarenessState } from '@asciidocollab/shared';
import { appendVisibleText, nameInvisibleChars } from '@/lib/codemirror/invisible-char-marks';
import { resolveRelativeRange } from '@/lib/review/anchor';

/** Who the marks of an agent name. */
function nameOf({ user }: AgentAwarenessState): string {
  return `${user.agentName} for ${user.onBehalfOf}`;
}

/** A small flag with an agent's name; it takes no room in the line. */
class AgentFlag extends WidgetType {
  /**
   * @param name - The agent and its person: names other people chose.
   * @param label - What the mark means, as its accessible name.
   * @param className - Which of the two marks it is.
   */
  constructor(
    private readonly name: string,
    private readonly label: string,
    private readonly className: string,
  ) {
    super();
  }

  /**
   * Tells whether a drawn mark can stay.
   *
   * @param other - The mark drawn before.
   * @returns True when it says the same.
   */
  eq(other: AgentFlag): boolean {
    return other.name === this.name && other.label === this.label && other.className === this.className;
  }

  /**
   * Draws the mark.
   *
   * @returns An element whose name is text, so the colour is not the only sign.
   */
  toDOM(): HTMLElement {
    const mark = document.createElement('span');
    mark.className = this.className;
    mark.setAttribute('role', 'img');
    mark.setAttribute('aria-label', this.label);
    const name = document.createElement('span');
    name.className = 'cm-agent-name';
    appendVisibleText(name, this.name);
    mark.append(name);
    return mark;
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

const CLAIMED_LINE = Decoration.line({ class: 'cm-agent-claim' });

/** Draws the band and the label of one claimed region, the band only where the editor draws lines. */
function drawClaim(view: EditorView, agent: AgentAwarenessState, range: { from: number; to: number }): Range<Decoration>[] {
  const { doc } = view.state;
  const first = doc.lineAt(range.from);
  const last = doc.lineAt(range.to);
  const drawn: Range<Decoration>[] = [];
  for (const { from, to } of view.visibleRanges) {
    const end = Math.min(to, last.to);
    for (let at = Math.max(from, first.from); at <= end; ) {
      const line = doc.lineAt(at);
      drawn.push(CLAIMED_LINE.range(line.from));
      at = line.to + 1;
    }
  }
  const oneLine = first.number === last.number;
  const where = oneLine ? `line ${first.number}. You can still edit it.` : `lines ${first.number} to ${last.number}. You can still edit them.`;
  const name = nameOf(agent);
  const widget = new AgentFlag(name, `AI agent ${nameInvisibleChars(name)} is working on ${where}`, 'cm-agent-claim-label');
  drawn.push(Decoration.widget({ widget, side: 1 }).range(first.to));
  return drawn;
}

/** Draws every agent of the open document. */
function drawAgents(view: EditorView, yjsStateId: string): DecorationSet {
  const { awareness, ytext } = view.state.facet(ySyncFacet);
  const { doc: ydoc } = ytext;
  if (!(ydoc instanceof Y.Doc)) return Decoration.none;
  // A place that arrived before its text, or outlived it, names none here.
  const rangeOf = (place: AgentAwarenessPlace): { from: number; to: number } | null => {
    const range = place.yjsStateId === yjsStateId ? resolveRelativeRange(place.relPos, ydoc) : null;
    return range !== null && range.to <= view.state.doc.length ? range : null;
  };
  const states: Iterable<unknown> = awareness.getStates().values();
  const drawn: Range<Decoration>[] = [];
  for (const state of states) {
    const agent = readAgentAwareness(state);
    if (agent === null) continue;
    for (const claim of agent.claimedRanges) {
      const range = rangeOf(claim);
      if (range !== null) drawn.push(...drawClaim(view, agent, range));
    }
    const cursor = agent.agentCursor === null ? null : rangeOf(agent.agentCursor);
    if (cursor !== null) {
      const name = nameOf(agent);
      const widget = new AgentFlag(name, `Cursor of AI agent ${nameInvisibleChars(name)}`, 'cm-agent-caret');
      drawn.push(Decoration.widget({ widget, side: 1 }).range(cursor.to));
    }
  }
  return Decoration.set(drawn, true);
}

const theme = EditorView.theme({
  '.cm-agent-claim': { position: 'relative', boxShadow: 'inset 3px 0 0 hsl(var(--agent))', backgroundColor: 'hsl(var(--agent-bg) / 0.45)' },
  '.cm-agent-claim-label': { position: 'absolute', top: '0', right: '4px', pointerEvents: 'none', zIndex: '5' },
  '.cm-agent-name': {
    borderRadius: '4px',
    padding: '1px 6px',
    fontFamily: 'var(--font-sans, sans-serif)',
    fontSize: '11px',
    fontWeight: '600',
    lineHeight: '1.3',
    whiteSpace: 'nowrap',
    color: 'hsl(var(--agent))',
    backgroundColor: 'hsl(var(--agent-bg))',
    border: '1px solid hsl(var(--agent))',
  },
  '.cm-agent-caret': { position: 'relative', borderLeft: '2px dashed hsl(var(--agent))', marginLeft: '-1px', marginRight: '-1px' },
  // Wider than the bar, so that pointing near it is enough to read whose it is.
  '.cm-agent-caret::before': { content: '""', position: 'absolute', top: '-1px', bottom: '-1px', left: '-6px', width: '14px' },
  '.cm-agent-caret .cm-agent-name': { position: 'absolute', bottom: '100%', left: '-2px', opacity: '0', pointerEvents: 'none', zIndex: '30' },
  '.cm-agent-caret:hover .cm-agent-name': { opacity: '1' },
});

/**
 * The editor's layer of agents at work; needs the shared-text extension beside it.
 *
 * @param yjsStateId - The open document: an agent may also work in others, whose places mean nothing here.
 * @returns The extension.
 */
export function agentClaims(yjsStateId: string): Extension {
  class AgentsAtWork {
    decorations: DecorationSet;

    /** @param view - The editor the marks are drawn in. */
    constructor(view: EditorView) {
      this.decorations = drawAgents(view, yjsStateId);
    }

    /** @param update - What the transaction changed. */
    update({ view, docChanged, viewportChanged, transactions }: ViewUpdate): void {
      if (docChanged || viewportChanged || transactions.length > 0) this.decorations = drawAgents(view, yjsStateId);
    }
  }
  return [ViewPlugin.fromClass(AgentsAtWork, { decorations: ({ decorations }) => decorations }), theme];
}
