import * as domain from '../../../src';
import { AgentGrant, AgentClientId, AgentGrantId, ProjectId, Timestamps, UserId } from '../../../src';
import { agentEditSessionDriver, type SessionWorld } from './agent-edit-session-driver';
import { describeAgentEditSessionRepositoryContract } from './agent-edit-session-repository.contract';
import { InMemoryAgentEditSessionRepository } from './in-memory-agent-edit-session.repository';
import { InMemoryAgentGrantRepository } from './in-memory-agent-grant.repository';

const id = (seq: number): string => `550e8400-e29b-41d4-a716-${String(446_655_440_000 + seq).padStart(12, '0')}`;
const WORLD: SessionWorld = {
  grants: { first: id(1), second: id(2) },
  users: { first: id(3), second: id(4) },
  projects: { first: id(5), second: id(6) },
  client: id(7),
};
const T0 = new Date('2026-12-01T00:00:00Z');

describeAgentEditSessionRepositoryContract(async () => {
  const grants = new InMemoryAgentGrantRepository();
  for (const name of ['first', 'second'] as const) {
    await grants.save(
      AgentGrant.create(
        {
          id: AgentGrantId.create(WORLD.grants[name]),
          userId: UserId.create(WORLD.users[name]),
          agentClientId: AgentClientId.create(WORLD.client),
          scopes: ['files:read'],
          pathPatterns: [],
          allowRequestsFromEditors: false,
          expiresAt: new Date('2027-01-01T00:00:00Z'),
          lastUsedAt: T0,
          state: 'ACTIVE',
          pauseReason: null,
          pausedAt: null,
          revokedReason: null,
          quotas: { editsPerDay: 1, openSuggestionsPerProject: 1, suggestionsPerProposal: 1 },
          projects: Object.values(WORLD.projects).map((project) => ({ projectId: ProjectId.create(project), removedAt: null, removedReason: null })),
        },
        new Timestamps(T0, T0),
      ),
    );
  }
  return agentEditSessionDriver(domain, new InMemoryAgentEditSessionRepository(grants), WORLD);
});
