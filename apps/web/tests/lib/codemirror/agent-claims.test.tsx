import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import type { AgentAwarenessState } from '@asciidocollab/shared';
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import * as Y from 'yjs';
import { collabExtensions, COLLAB_YTEXT_KEY } from '@/components/editor/editor-collab-extensions';
import { encodeRelativePositions } from '@/lib/review/anchor';

const HERE = 'document-1';
const TEXT = 'one\ntwo\nthree\nfour\nfive';

/** The open file with its shared text, and a way for collab to publish an agent. */
function openFile() {
  const doc = new Y.Doc();
  const text = doc.getText(COLLAB_YTEXT_KEY);
  text.insert(0, TEXT);
  const awareness = new Awareness(doc);
  const view = new EditorView({
    parent: document.body,
    state: EditorState.create({ doc: text.toString(), extensions: [collabExtensions(doc, awareness, HERE)] }),
  });
  /** Names the characters from the start of one word to the end of another. */
  const place = (from: string, to: string, yjsStateId = HERE) => ({
    yjsStateId,
    relPos: encodeRelativePositions(
      Y.createRelativePositionFromTypeIndex(text, TEXT.indexOf(from)),
      Y.createRelativePositionFromTypeIndex(text, TEXT.indexOf(to) + to.length, -1),
    ),
  });
  const publish = (state: Partial<AgentAwarenessState> | null, agent = new Awareness(new Y.Doc())) => {
    agent.setLocalState(
      state === null
        ? null
        : {
            sessionId: 'session-1',
            user: { kind: 'agent', agentName: 'Writer', onBehalfOf: 'Ann', color: 'red' },
            activity: 'EDITING',
            openFileNodeId: 'file-1',
            claimedRanges: [],
            agentCursor: null,
            ...state,
          },
    );
    applyAwarenessUpdate(awareness, encodeAwarenessUpdate(agent, [agent.clientID]), 'collab');
    return agent;
  };
  return { view, text, place, publish };
}

const bandOf = (view: EditorView): string[] => [...view.dom.querySelectorAll('.cm-agent-claim')].map((line) => line.childNodes[0]?.textContent ?? '');
const labels = (view: EditorView): string[] => [...view.dom.querySelectorAll('.cm-agent-claim-label')].map((label) => label.getAttribute('aria-label') ?? '');

describe('the regions agents claim', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('stand out as a band with the agent’s name, until the agent leaves', () => {
    const { view, place, publish } = openFile();
    const agent = publish({ claimedRanges: [place('two', 'four')] });
    expect(bandOf(view)).toHaveLength(3);
    expect(labels(view)).toEqual(['AI agent Writer for Ann is working on lines 2 to 4. You can still edit them.']);
    expect(view.dom.querySelector('.cm-agent-claim-label')?.textContent).toBe('Writer for Ann');
    publish(null, agent);
    expect(bandOf(view)).toEqual([]);
    expect(labels(view)).toEqual([]);
  });

  it('follow their text while a person types in and above them, which nothing prevents', () => {
    const { view, text, place, publish } = openFile();
    publish({ claimedRanges: [place('two', 'four')] });
    view.dispatch({ changes: { from: 0, insert: 'zero\n' } });
    view.dispatch({ changes: { from: view.state.doc.line(4).to, insert: '!\nmore' } });
    expect(text.toString()).toBe('zero\none\ntwo\nthree!\nmore\nfour\nfive');
    expect(bandOf(view)).toHaveLength(4);
    expect(labels(view)).toEqual(['AI agent Writer for Ann is working on lines 3 to 6. You can still edit them.']);
  });

  it('of one line say so', () => {
    const { view, place, publish } = openFile();
    publish({ claimedRanges: [place('two', 'two')] });
    expect(labels(view)).toEqual(['AI agent Writer for Ann is working on line 2. You can still edit it.']);
  });

  it('in another file do not show here', () => {
    const { view, place, publish } = openFile();
    publish({ claimedRanges: [place('two', 'four', 'document-2')], agentCursor: place('two', 'two', 'document-2') });
    expect(bandOf(view)).toEqual([]);
    expect(view.dom.querySelector('.cm-agent-caret')).toBeNull();
  });

  it('show whose they are when several agents work here', () => {
    const { view, place, publish } = openFile();
    publish({ claimedRanges: [place('one', 'one')] });
    publish({ sessionId: 'session-2', user: { kind: 'agent', agentName: 'Checker', onBehalfOf: 'Bo', color: 'red' }, claimedRanges: [place('three', 'three'), place('five', 'five')] });
    expect(bandOf(view)).toHaveLength(3);
    expect(labels(view).map((label) => label.slice(9, 24))).toEqual(['Writer for Ann ', 'Checker for Bo ', 'Checker for Bo ']);
  });

  it('name characters in the agent’s name that nobody sees', () => {
    const { view, place, publish } = openFile();
    publish({ user: { kind: 'agent', agentName: 'Wri\u202Eter', onBehalfOf: 'Ann', color: 'red' }, claimedRanges: [place('one', 'one')] });
    expect(labels(view)[0]).not.toContain('\u202E');
    expect(view.dom.querySelector('.cm-agent-claim-label')?.textContent).not.toContain('\u202E');
  });

  it('are left out when their entry is malformed or their text is unknown', () => {
    const { view, publish } = openFile();
    publish({ claimedRanges: [{ yjsStateId: HERE, relPos: 'AAEC' }], agentCursor: { yjsStateId: HERE, relPos: '%%' } });
    expect(bandOf(view)).toEqual([]);
    expect(view.dom.querySelector('.cm-agent-caret')).toBeNull();
  });
});

describe('an agent’s cursor', () => {
  it('stands behind the text it changed last, with its name', () => {
    const { view, place, publish } = openFile();
    publish({ agentCursor: place('two', 'two') });
    const caret = view.dom.querySelector('.cm-agent-caret');
    expect(caret?.getAttribute('aria-label')).toBe('Cursor of AI agent Writer for Ann');
    expect(caret?.closest('.cm-line')?.textContent).toContain('two');
    expect(view.dom.querySelectorAll('.cm-remoteCaret')).toHaveLength(0);
  });
});
