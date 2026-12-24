import { AgentClientId, AgentGrantId, ProjectId, UserId, streamMatches } from '../../../src';
import type { AgentStreamEntry, AgentStreamSelector } from '../../../src';
import type { AgentRefusalReason } from '@asciidocollab/primitives';
import { InMemoryProjectEventPublisher } from './in-memory-project-event-publisher';
import { InMemoryStreamRegistry } from './in-memory-stream-registry';
import { describeStreamRegistryContract } from './stream-registry.contract';
import type { StreamContractGrant, StreamContractSelector } from './stream-registry.contract';

const GRANT_A = AgentGrantId.create('550e8400-e29b-41d4-a716-446655440001');
const GRANT_B = AgentGrantId.create('550e8400-e29b-41d4-a716-446655440002');
const ALICE = UserId.create('550e8400-e29b-41d4-a716-446655440011');
const BOB = UserId.create('550e8400-e29b-41d4-a716-446655440012');
const P1 = ProjectId.create('550e8400-e29b-41d4-a716-446655440021');
const P2 = ProjectId.create('550e8400-e29b-41d4-a716-446655440022');
const CLIENT_A = AgentClientId.create('550e8400-e29b-41d4-a716-446655440031');
const CLIENT_B = AgentClientId.create('550e8400-e29b-41d4-a716-446655440032');

interface Recorded {
  entry: AgentStreamEntry;
  reasons: AgentRefusalReason[];
}

function stream(id: string, grantId: AgentGrantId, userId: UserId, projectId: ProjectId, agentClientId: AgentClientId): Recorded {
  const reasons: AgentRefusalReason[] = [];
  return {
    reasons,
    entry: { id, grantId, userId, projectId, agentClientId, credentials: [], close: (reason) => reasons.push(reason) },
  };
}

describe('streamMatches', () => {
  const { entry } = stream('s', GRANT_A, ALICE, P1, CLIENT_A);

  it.each<[string, AgentStreamSelector, boolean]>([
    ['its grant', { kind: 'grant', grantId: GRANT_A }, true],
    ['another grant', { kind: 'grant', grantId: GRANT_B }, false],
    ['its user', { kind: 'user', userId: ALICE }, true],
    ['another user', { kind: 'user', userId: BOB }, false],
    ['its project', { kind: 'project', projectId: P1 }, true],
    ['another project', { kind: 'project', projectId: P2 }, false],
    ['its user in its project', { kind: 'member', userId: ALICE, projectId: P1 }, true],
    ['its user in another project', { kind: 'member', userId: ALICE, projectId: P2 }, false],
    ['its grant in its project', { kind: 'grantInProject', grantId: GRANT_A, projectId: P1 }, true],
    ['its grant in another project', { kind: 'grantInProject', grantId: GRANT_A, projectId: P2 }, false],
    ['its client', { kind: 'client', agentClientId: CLIENT_A }, true],
    ['another client', { kind: 'client', agentClientId: CLIENT_B }, false],
    ['every stream', { kind: 'all' }, true],
  ])('matching %s is %s', (_case, selector, expected) => {
    expect(streamMatches(entry, selector)).toBe(expected);
  });
});

describe('InMemoryStreamRegistry', () => {
  it('holds a grant to its cap', () => {
    const registry = new InMemoryStreamRegistry();
    expect(registry.tryRegister(stream('1', GRANT_A, ALICE, P1, CLIENT_A).entry, 2)).toBe(true);
    expect(registry.tryRegister(stream('2', GRANT_A, ALICE, P2, CLIENT_A).entry, 2)).toBe(true);
    expect(registry.tryRegister(stream('3', GRANT_A, ALICE, P1, CLIENT_A).entry, 2)).toBe(false);
    expect(registry.tryRegister(stream('4', GRANT_B, BOB, P1, CLIENT_B).entry, 2)).toBe(true);
    registry.unregister('1');
    expect(registry.tryRegister(stream('5', GRANT_A, ALICE, P1, CLIENT_A).entry, 2)).toBe(true);
  });

  it('closes the selected streams once, with the reason', () => {
    const registry = new InMemoryStreamRegistry();
    const first = stream('1', GRANT_A, ALICE, P1, CLIENT_A);
    const second = stream('2', GRANT_B, BOB, P1, CLIENT_B);
    registry.tryRegister(first.entry, 4);
    registry.tryRegister(second.entry, 4);
    expect(registry.close({ kind: 'user', userId: ALICE }, 'grant_state')).toBe(1);
    expect(registry.close({ kind: 'user', userId: ALICE }, 'grant_state')).toBe(0);
    expect(first.reasons).toEqual(['grant_state']);
    expect(second.reasons).toEqual([]);
    expect(registry.openIds()).toEqual(['2']);
  });
});

describe('InMemoryProjectEventPublisher', () => {
  it('keeps what was published, in order', () => {
    const publisher = new InMemoryProjectEventPublisher();
    publisher.publish(P1, { type: 'agent-policy-changed' });
    publisher.publish(P2, { type: 'content-changed', fileNodeId: 'f' });
    expect(publisher.published).toEqual([
      { projectId: P1.value, event: { type: 'agent-policy-changed' } },
      { projectId: P2.value, event: { type: 'content-changed', fileNodeId: 'f' } },
    ]);
  });
});

describeStreamRegistryContract(() => {
  const registry = new InMemoryStreamRegistry();
  const grants = { first: { grantId: GRANT_A, userId: ALICE, agentClientId: CLIENT_A }, second: { grantId: GRANT_B, userId: BOB, agentClientId: CLIENT_B } };
  const projects = { one: P1, two: P2 };
  const closed = new Map<string, string[]>();
  const selectorFor = (selector: StreamContractSelector): AgentStreamSelector => {
    switch (selector.kind) {
      case 'grant': {
        return { kind: 'grant', grantId: grants[selector.grant].grantId };
      }
      case 'user': {
        return { kind: 'user', userId: grants[selector.grant].userId };
      }
      case 'project': {
        return { kind: 'project', projectId: projects[selector.project] };
      }
      case 'member': {
        return { kind: 'member', userId: grants[selector.grant].userId, projectId: projects[selector.project] };
      }
      case 'grantInProject': {
        return { kind: 'grantInProject', grantId: grants[selector.grant].grantId, projectId: projects[selector.project] };
      }
      case 'client': {
        return { kind: 'client', agentClientId: grants[selector.grant].agentClientId };
      }
      case 'token': {
        return { kind: 'token', tokenId: selector.token };
      }
      case 'all': {
        return { kind: 'all' };
      }
    }
  };
  return {
    register(id, grant, project, cap, tokens = []) {
      const reasons: string[] = [];
      closed.set(id, reasons);
      const credentials = tokens.map((tokenId) => ({ tokenId, expiresAt: new Date('2099-01-01T00:00:00.000Z') }));
      return registry.tryRegister({ id, ...grants[grant], projectId: projects[project], credentials, close: (reason) => reasons.push(reason) }, cap);
    },
    unregister: (id) => registry.unregister(id),
    close: (selector, reason) => registry.close(selectorFor(selector), reason),
    closedWith: (id) => closed.get(id) ?? [],
    streamingGrants: (project) =>
      registry
        .grantsStreaming(projects[project])
        .map((grantId): StreamContractGrant => (grantId.equals(grants.first.grantId) ? 'first' : 'second')),
  };
});
