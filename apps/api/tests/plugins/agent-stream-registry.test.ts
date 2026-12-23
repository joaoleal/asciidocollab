import Fastify from 'fastify';
import { AgentClientId, AgentGrantId, ProjectId, UserId } from '@asciidocollab/domain';
import type { AgentStreamEntry, AgentStreamSelector } from '@asciidocollab/domain';
import type { AgentRefusalReason } from '@asciidocollab/primitives';
import { describeStreamRegistryContract } from '../../../../packages/domain/tests/ports/events/stream-registry.contract';
import type { StreamContractGrant, StreamContractSelector } from '../../../../packages/domain/tests/ports/events/stream-registry.contract';
import { agentStreamRegistryPlugin, InMemoryAgentStreamRegistry } from '../../src/plugins/agent-stream-registry';
import { fileTreeEventBusPlugin } from '../../src/plugins/file-tree-event-bus';
import { projectEventPublisherPlugin } from '../../src/plugins/project-event-publisher';

const GRANT = AgentGrantId.create('550e8400-e29b-41d4-a716-446655440001');
const OTHER_GRANT = AgentGrantId.create('550e8400-e29b-41d4-a716-446655440002');
const USER = UserId.create('550e8400-e29b-41d4-a716-446655440011');
const PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440021');
const OTHER_PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440022');
const CLIENT = AgentClientId.create('550e8400-e29b-41d4-a716-446655440031');

function entry(
  id: string,
  closed: AgentRefusalReason[],
  overrides: Partial<Pick<AgentStreamEntry, 'grantId' | 'projectId'>> = {},
): AgentStreamEntry {
  return {
    id,
    grantId: overrides.grantId ?? GRANT,
    userId: USER,
    projectId: overrides.projectId ?? PROJECT,
    agentClientId: CLIENT,
    credentials: [],
    close: (reason) => closed.push(reason),
  };
}

describe('InMemoryAgentStreamRegistry', () => {
  it('holds each grant to its cap, and frees a place when a stream ends', () => {
    const registry = new InMemoryAgentStreamRegistry();
    const closed: AgentRefusalReason[] = [];
    expect(registry.tryRegister(entry('a', closed), 2)).toBe(true);
    expect(registry.tryRegister(entry('b', closed), 2)).toBe(true);
    expect(registry.tryRegister(entry('c', closed), 2)).toBe(false);
    expect(registry.tryRegister(entry('d', closed, { grantId: OTHER_GRANT }), 2)).toBe(true);
    registry.unregister('a');
    expect(registry.tryRegister(entry('e', closed), 2)).toBe(true);
    expect(closed).toEqual([]);
  });

  it('closes the selected streams with the reason and forgets them', () => {
    const registry = new InMemoryAgentStreamRegistry();
    const inProject: AgentRefusalReason[] = [];
    const elsewhere: AgentRefusalReason[] = [];
    registry.tryRegister(entry('a', inProject), 4);
    registry.tryRegister(entry('b', elsewhere, { projectId: OTHER_PROJECT }), 4);
    expect(registry.close({ kind: 'member', userId: USER, projectId: PROJECT }, 'project_policy')).toBe(1);
    expect(inProject).toEqual(['project_policy']);
    expect(elsewhere).toEqual([]);
    expect(registry.close({ kind: 'member', userId: USER, projectId: PROJECT }, 'project_policy')).toBe(0);
  });

  it('closes the other streams even when one fails to close', () => {
    const registry = new InMemoryAgentStreamRegistry();
    const closed: AgentRefusalReason[] = [];
    registry.tryRegister({ ...entry('a', closed), close: () => { throw new Error('socket gone'); } }, 4);
    registry.tryRegister(entry('b', closed), 4);
    expect(registry.close({ kind: 'grant', grantId: GRANT }, 'grant_state')).toBe(2);
    expect(closed).toEqual(['grant_state']);
    expect(registry.close({ kind: 'all' }, 'grant_state')).toBe(0);
  });

  it('tells its listener which project gained or lost a listening agent, once per change', () => {
    const changed: string[] = [];
    const registry = new InMemoryAgentStreamRegistry((projectId) => changed.push(projectId.value));
    const closed: AgentRefusalReason[] = [];
    registry.tryRegister(entry('a', closed), 4);
    registry.tryRegister(entry('b', closed, { projectId: OTHER_PROJECT }), 4);
    registry.tryRegister(entry('c', closed), 1);
    registry.unregister('a');
    registry.unregister('a');
    registry.close({ kind: 'all' }, 'grant_state');
    expect(changed).toEqual([PROJECT.value, OTHER_PROJECT.value, PROJECT.value, OTHER_PROJECT.value]);
  });

  it('publishes a change to the active agents on the project stream when the publisher is there', async () => {
    const app = Fastify();
    await app.register(fileTreeEventBusPlugin);
    await app.register(projectEventPublisherPlugin);
    await app.register(agentStreamRegistryPlugin);
    await app.ready();
    const received: unknown[] = [];
    app.fileTreeEventBus.subscribe(PROJECT.value, (event) => received.push(event));
    app.agentStreams.tryRegister(entry('a', []), 2);
    expect(received).toEqual([{ type: 'agents-changed' }]);
    await app.close();
  });

  it('is decorated on the app', async () => {
    const app = Fastify();
    await app.register(agentStreamRegistryPlugin);
    await app.ready();
    expect(app.agentStreams).toBeInstanceOf(InMemoryAgentStreamRegistry);
    await app.close();
  });
});

describeStreamRegistryContract(() => {
  const registry = new InMemoryAgentStreamRegistry();
  const grants = {
    first: { grantId: GRANT, userId: USER, agentClientId: CLIENT },
    second: {
      grantId: OTHER_GRANT,
      userId: UserId.create('550e8400-e29b-41d4-a716-446655440012'),
      agentClientId: AgentClientId.create('550e8400-e29b-41d4-a716-446655440032'),
    },
  };
  const projects = { one: PROJECT, two: OTHER_PROJECT };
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
