import { act, render, screen } from '@testing-library/react';
import { AgentAnnouncements } from '@/components/editor/agent-announcements';
import { CollabPresenceBar } from '@/components/editor/collab-presence-bar';

// Real avatars need `structuredClone`, which jsdom has not.
jest.mock('@/lib/avatar-svg', () => ({ buildAvatarSvg: () => '<svg></svg>', isAvatarStyleAnimated: () => false }));

const place = { yjsStateId: 'document-1', relPos: 'AAEC' };

function agent(agentName: string, change: object = {}) {
  return {
    sessionId: `session-${agentName}`,
    user: { kind: 'agent', agentName, onBehalfOf: 'Ann', color: 'red' },
    activity: 'EDITING',
    openFileNodeId: 'file-1',
    claimedRanges: [],
    agentCursor: null,
    ...change,
  };
}

function fakeAwareness(states: Map<number, object>) {
  const handlers: (() => void)[] = [];
  return {
    clientID: 1,
    getStates: () => states,
    on: (_event: string, handler: () => void) => void handlers.push(handler),
    off: () => undefined,
    change: () => {
      for (const handler of handlers) handler();
    },
  };
}

describe('agents in the presence bar', () => {
  it('shows each agent once with a badge that says what it does, and counts it', () => {
    const awareness = fakeAwareness(
      new Map<number, object>([
        [2, { user: { userId: 'u-bea', name: 'Bea', color: '#30bced', colorLight: '#30bced33' } }],
        [3, agent('Writer')],
        [4, agent('Writer', { sessionId: 'session-2' })],
      ]),
    );
    render(<CollabPresenceBar awareness={awareness} />);
    expect(screen.getAllByRole('img', { name: 'AI agent Writer for Ann, editing' })).toHaveLength(1);
    expect(screen.getAllByTestId('collab-presence-participant')).toHaveLength(1);
    expect(screen.getByTestId('collab-presence-count')).toHaveTextContent('2');
  });

  it('shows the bar when only an agent is there', () => {
    render(<CollabPresenceBar awareness={fakeAwareness(new Map([[3, agent('Writer', { activity: 'WAITING_APPROVAL' })]]))} />);
    expect(screen.getByRole('img', { name: 'AI agent Writer for Ann, waiting for approval' })).toBeInTheDocument();
  });
});

describe('AgentAnnouncements', () => {
  it('says politely when an agent comes, claims a part of the file and leaves', () => {
    const states = new Map<number, object>();
    const awareness = fakeAwareness(states);
    render(<AgentAnnouncements awareness={awareness} yjsStateId="document-1" />);
    const status = screen.getByRole('status');
    expect(status).toBeEmptyDOMElement();
    states.set(3, agent('Writer'));
    act(() => awareness.change());
    expect(status).toHaveTextContent('AI agent Writer for Ann is working in this file.');
    states.set(3, agent('Writer', { claimedRanges: [place] }));
    act(() => awareness.change());
    expect(status).toHaveTextContent('AI agent Writer for Ann marked a part of this file it works on. You can still edit it.');
    states.set(3, agent('Writer', { claimedRanges: [place], agentCursor: place }));
    act(() => awareness.change());
    expect(status).toHaveTextContent('marked a part');
    states.delete(3);
    act(() => awareness.change());
    expect(status).toHaveTextContent('AI agent Writer for Ann left this file.');
  });

  it('says nothing of agents that were there when the file was opened beyond that they are, nor of claims in other files', () => {
    const states = new Map<number, object>([[3, agent('Writer', { claimedRanges: [{ ...place, yjsStateId: 'document-2' }] })]]);
    render(<AgentAnnouncements awareness={fakeAwareness(states)} yjsStateId="document-1" />);
    expect(screen.getByRole('status')).toHaveTextContent('AI agent Writer for Ann is working in this file.');
  });
});
