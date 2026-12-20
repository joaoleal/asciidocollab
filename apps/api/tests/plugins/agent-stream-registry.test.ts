import Fastify from 'fastify';
import { AgentClientId, AgentGrantId, ProjectId, UserId } from '@asciidocollab/domain';
import type { AgentStreamEntry } from '@asciidocollab/domain';
import type { AgentRefusalReason } from '@asciidocollab/primitives';
import { agentStreamRegistryPlugin, InMemoryAgentStreamRegistry } from '../../src/plugins/agent-stream-registry';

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

  it('is decorated on the app', async () => {
    const app = Fastify();
    await app.register(agentStreamRegistryPlugin);
    await app.ready();
    expect(app.agentStreams).toBeInstanceOf(InMemoryAgentStreamRegistry);
    await app.close();
  });
});
