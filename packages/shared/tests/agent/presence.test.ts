import { claimsToBeAgent, readAgentAwareness } from '../../src';
import type { AgentAwarenessState } from '../../src';

const STATE: AgentAwarenessState = {
  sessionId: 's1',
  user: { kind: 'agent', agentName: 'Claude', onBehalfOf: 'Alice', color: 'hsl(var(--agent))' },
  activity: 'EDITING',
  openFileNodeId: 'f1',
  claimedRanges: [{ yjsStateId: 'd1', relPos: 'AQID' }],
  agentCursor: { yjsStateId: 'd1', relPos: 'AQID' },
};

describe('readAgentAwareness', () => {
  it('reads what the server publishes about an agent', () => {
    expect(readAgentAwareness(STATE)).toEqual(STATE);
    expect(readAgentAwareness({ ...STATE, agentCursor: null, claimedRanges: [] })).toEqual({ ...STATE, agentCursor: null, claimedRanges: [] });
  });

  it.each([
    ['a person', { user: { userId: 'u1', name: 'Alice' } }],
    ['nothing', null],
    ['no user', { ...STATE, user: undefined }],
    ['an agent without a name', { ...STATE, user: { kind: 'agent', onBehalfOf: 'Alice', color: '' } }],
    ['an activity nobody knows', { ...STATE, activity: 'SLEEPING' }],
    ['a claim without its place', { ...STATE, claimedRanges: [{ yjsStateId: 'd1' }] }],
    ['claims that are no list', { ...STATE, claimedRanges: 'all' }],
    ['no session', { ...STATE, sessionId: 4 }],
    ['a cursor without its place', { ...STATE, agentCursor: {} }],
  ])('reads no agent from %s', (_name, state) => {
    expect(readAgentAwareness(state)).toBeNull();
  });
});

describe('claimsToBeAgent', () => {
  it('tells an entry that says it is an agent, however broken, from a person’s', () => {
    expect(claimsToBeAgent(STATE)).toBe(true);
    expect(claimsToBeAgent({ user: { kind: 'agent' } })).toBe(true);
    expect(claimsToBeAgent({ user: { userId: 'u1' } })).toBe(false);
    expect(claimsToBeAgent({ user: null })).toBe(false);
    expect(claimsToBeAgent(null)).toBe(false);
  });
});
