import { act, renderHook } from '@testing-library/react';
import { useAgentsAtWork } from '@/hooks/use-agents-at-work';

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
  const handlers = new Set<() => void>();
  return {
    clientID: 1,
    getStates: () => states,
    on: (_event: string, handler: () => void) => void handlers.add(handler),
    off: (_event: string, handler: () => void) => void handlers.delete(handler),
    change: () => {
      for (const handler of handlers) handler();
    },
    handlers,
  };
}

describe('useAgentsAtWork', () => {
  it('lists the agents and leaves people and malformed entries out', () => {
    const awareness = fakeAwareness(
      new Map<number, object>([
        [2, { user: { userId: 'u-bea', name: 'Bea' } }],
        [3, agent('Writer')],
        [4, { user: { kind: 'agent' } }],
      ]),
    );
    const { result } = renderHook(() => useAgentsAtWork(awareness));
    expect(result.current.map(({ user }) => user.agentName)).toEqual(['Writer']);
  });

  it('follows agents as they come and go, and stays the same object while nothing about them changes', () => {
    const states = new Map<number, object>();
    const awareness = fakeAwareness(states);
    const { result, unmount } = renderHook(() => useAgentsAtWork(awareness));
    states.set(3, agent('Writer'));
    act(() => awareness.change());
    const before = result.current;
    expect(before).toHaveLength(1);
    states.set(2, { user: { userId: 'u-bea', name: 'Bea' } });
    act(() => awareness.change());
    expect(result.current).toBe(before);
    states.set(3, agent('Writer', { activity: 'READING' }));
    act(() => awareness.change());
    expect(result.current[0].activity).toBe('READING');
    states.delete(3);
    act(() => awareness.change());
    expect(result.current).toEqual([]);
    unmount();
    expect(awareness.handlers.size).toBe(0);
  });

  it('has nobody without a shared document', () => {
    const { result } = renderHook(() => useAgentsAtWork(null));
    expect(result.current).toEqual([]);
  });
});
