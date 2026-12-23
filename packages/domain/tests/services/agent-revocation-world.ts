/**
 * @file An `EndAgentGrant` over in-memory stores, for use cases that end a user's agent access as a
 * side effect (a password change, a reset, an account removal, a member's removal).
 */
import {
  AgentClient,
  AgentClientId,
  AgentGrant,
  AgentGrantId,
  EndAgentGrant,
  NotifyUsersUseCase,
  Timestamps,
} from '../../src';
import type { ProjectId, UserId } from '../../src';
import type { AgentRefusalReason } from '@asciidocollab/primitives';
import { InMemoryAgentClientRepository } from '../ports/agent/in-memory-agent-client.repository';
import { InMemoryAgentGrantRepository } from '../ports/agent/in-memory-agent-grant.repository';
import { InMemoryAgentTokenRepository } from '../ports/agent/in-memory-agent-token.repository';
import { InMemoryAuditLogRepository } from '../ports/admin/in-memory-audit-log.repository';
import { InMemoryProjectEventPublisher } from '../ports/events/in-memory-project-event-publisher';
import { InMemoryStreamRegistry } from '../ports/events/in-memory-stream-registry';
import { InMemoryNotificationRepository } from '../ports/notification/in-memory-notification.repository';
import { InMemoryClock } from '../ports/time/in-memory-clock';
import { agentWorkWorld } from './agent-work-world';

export const AGENT_CLIENT = AgentClientId.create('550e8400-e29b-41d4-a716-446655440f21');

/**
 * Builds an `EndAgentGrant` with an approved client and empty grant, token, stream and notice stores.
 *
 * @returns The service and its stores.
 */
export async function agentRevocationWorld() {
  const clock = new InMemoryClock(new Date('2026-12-20T12:00:00Z'));
  const grants = new InMemoryAgentGrantRepository();
  const clients = new InMemoryAgentClientRepository();
  const tokens = new InMemoryAgentTokenRepository();
  const streams = new InMemoryStreamRegistry();
  const notifications = new InMemoryNotificationRepository();
  const auditLogs = new InMemoryAuditLogRepository();
  await clients.save(
    AgentClient.create({
      id: AGENT_CLIENT,
      clientId: 'revocation-agent',
      name: 'Helper',
      ownerUserId: null,
      redirectUris: ['https://agent.example.com/cb'],
      grantTypes: ['authorization_code'],
      secretHash: null,
      state: 'APPROVED',
      createdVia: 'ADMIN',
    }),
  );
  const { work, openSession, open } = agentWorkWorld({ streams, grants, clock });
  const endAgentGrant = new EndAgentGrant({
    grants,
    clients,
    tokens,
    work,
    events: new InMemoryProjectEventPublisher(),
    notifyUsers: new NotifyUsersUseCase(notifications, clock),
    auditLogs,
    clock,
  });
  const closed: { id: string; reason: AgentRefusalReason }[] = [];
  return {
    endAgentGrant,
    grants,
    tokens,
    streams,
    openSession,
    open,
    notifications,
    closed,
    /**
     * Stores an active grant of the user over the projects, with one open stream per project.
     *
     * @param id - The grant id.
     * @param userId - The user who delegated.
     * @param projectIds - The projects it covers.
     * @returns The grant.
     */
    async grant(id: string, userId: UserId, projectIds: readonly ProjectId[]): Promise<AgentGrant> {
      const created = new Date('2026-12-01T00:00:00Z');
      const grant = AgentGrant.create(
        {
          id: AgentGrantId.create(id),
          userId,
          agentClientId: AGENT_CLIENT,
          scopes: ['files:read'],
          pathPatterns: [],
          allowRequestsFromEditors: false,
          expiresAt: new Date('2027-03-01T00:00:00Z'),
          lastUsedAt: created,
          state: 'ACTIVE',
          pauseReason: null,
          pausedAt: null,
          revokedReason: null,
          quotas: { editsPerDay: 10, openSuggestionsPerProject: 10, suggestionsPerProposal: 10 },
          projects: projectIds.map((projectId) => ({ projectId, removedAt: null, removedReason: null })),
        },
        new Timestamps(created, created),
      );
      await grants.save(grant);
      for (const projectId of projectIds) {
        const streamId = `${id}:${projectId.value}`;
        streams.tryRegister(
          {
            id: streamId,
            grantId: grant.id,
            userId,
            projectId,
            agentClientId: AGENT_CLIENT,
            credentials: [],
            close: (reason) => closed.push({ id: streamId, reason }),
          },
          4,
        );
      }
      return grant;
    },
  };
}
