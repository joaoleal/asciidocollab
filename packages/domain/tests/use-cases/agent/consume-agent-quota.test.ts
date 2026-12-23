import type { AgentRefusalReason } from '@asciidocollab/primitives';
import {
  AgentClient,
  AgentClientId,
  AgentGrant,
  AgentGrantId,
  AgentRefusedError,
  ConsumeAgentQuotaUseCase,
  EndAgentGrant,
  NotifyUsersUseCase,
  ProjectId,
  Timestamps,
  UserId,
  utcDay,
} from '../../../src';
import { InMemoryAgentClientRepository } from '../../ports/agent/in-memory-agent-client.repository';
import { InMemoryAgentGrantRepository } from '../../ports/agent/in-memory-agent-grant.repository';
import { InMemoryAgentTokenRepository } from '../../ports/agent/in-memory-agent-token.repository';
import { InMemoryAgentUsageRepository } from '../../ports/agent/in-memory-agent-usage.repository';
import { InMemoryAuditLogRepository } from '../../ports/admin/in-memory-audit-log.repository';
import { InMemoryProjectEventPublisher } from '../../ports/events/in-memory-project-event-publisher';
import { InMemoryStreamRegistry } from '../../ports/events/in-memory-stream-registry';
import { InMemoryNotificationRepository } from '../../ports/notification/in-memory-notification.repository';
import { InMemoryClock } from '../../ports/time/in-memory-clock';
import { agentWorkWorld } from '../../services/agent-work-world';

const NOW = new Date('2026-12-10T23:59:00Z');
const GRANTED = new Date('2026-12-01T10:00:00Z');
const USER = UserId.create('550e8400-e29b-41d4-a716-446655440001');
const PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440011');
const CLIENT = AgentClientId.create('550e8400-e29b-41d4-a716-446655440021');
const GRANT = AgentGrantId.create('550e8400-e29b-41d4-a716-446655440031');

async function world(editsPerDay = 2) {
  const grants = new InMemoryAgentGrantRepository();
  const clients = new InMemoryAgentClientRepository();
  const usage = new InMemoryAgentUsageRepository();
  const streams = new InMemoryStreamRegistry();
  const notifications = new InMemoryNotificationRepository();
  const clock = new InMemoryClock(NOW);
  const grant = AgentGrant.create(
    {
      id: GRANT,
      userId: USER,
      agentClientId: CLIENT,
      scopes: ['files:write'],
      pathPatterns: [],
      allowRequestsFromEditors: false,
      expiresAt: new Date('2027-01-01T00:00:00Z'),
      lastUsedAt: GRANTED,
      state: 'ACTIVE',
      pauseReason: null,
      revokedReason: null,
      quotas: { editsPerDay, openSuggestionsPerProject: 10, suggestionsPerProposal: 10 },
      projects: [{ projectId: PROJECT, removedAt: null, removedReason: null }],
    },
    new Timestamps(GRANTED, GRANTED),
  );
  await grants.save(grant);
  await clients.save(
    AgentClient.create(
      {
        id: CLIENT,
        clientId: 'writer-agent',
        name: 'Writer',
        ownerUserId: null,
        redirectUris: ['https://agent.example.com/cb'],
        grantTypes: ['authorization_code'],
        secretHash: null,
        state: 'APPROVED',
        createdVia: 'ADMIN',
      },
      new Timestamps(GRANTED, GRANTED),
    ),
  );
  const closed: AgentRefusalReason[] = [];
  streams.tryRegister(
    { id: 's', grantId: GRANT, userId: USER, projectId: PROJECT, agentClientId: CLIENT, credentials: [], close: (reason) => closed.push(reason) },
    4,
  );
  const endAgentGrant = new EndAgentGrant({
    grants,
    clients,
    tokens: new InMemoryAgentTokenRepository(),
    work: agentWorkWorld({ streams, grants, clock }).work,
    events: new InMemoryProjectEventPublisher(),
    notifyUsers: new NotifyUsersUseCase(notifications, clock),
    auditLogs: new InMemoryAuditLogRepository(),
    clock,
  });
  const useCase = new ConsumeAgentQuotaUseCase(usage, endAgentGrant, clock);
  return { useCase, grant, grants, usage, notifications, closed, clock };
}

describe('ConsumeAgentQuotaUseCase', () => {
  it('counts each applied write and reports what is left today', async () => {
    const { useCase, grant, usage } = await world();
    expect(await useCase.execute({ grant })).toEqual({ success: true, value: { used: 1, left: 1 } });
    expect(await useCase.execute({ grant })).toEqual({ success: true, value: { used: 2, left: 0 } });
    expect(await usage.usedOn(GRANT, utcDay(NOW))).toBe(2);
  });

  it('refuses the write past the allowance with the quota reason, pauses the grant and tells its user', async () => {
    const { useCase, grant, grants, notifications, closed } = await world(1);
    await useCase.execute({ grant });
    const refused = await useCase.execute({ grant });
    expect(refused.success).toBe(false);
    const error = refused.success ? null : refused.error;
    expect(error).toBeInstanceOf(AgentRefusedError);
    expect(error?.refusal.reason).toBe('quota');
    expect(await grants.findById(GRANT)).toMatchObject({ state: 'PAUSED', pauseReason: 'QUOTA' });
    expect(closed).toEqual(['quota']);
    expect(notifications.all().map((notice) => notice.kind)).toEqual(['AGENT_PAUSED_QUOTA']);
  });

  it('counts against the UTC day, so a new day has a fresh allowance', async () => {
    const { useCase, grant, clock } = await world(1);
    await useCase.execute({ grant });
    clock.set(new Date('2026-12-11T00:00:01Z'));
    expect(await useCase.execute({ grant })).toEqual({ success: true, value: { used: 1, left: 0 } });
  });

  it('refuses without a second notice when the grant is already paused', async () => {
    const { useCase, grant, notifications } = await world(1);
    await useCase.execute({ grant });
    await useCase.execute({ grant });
    const again = await useCase.execute({ grant });
    expect(again.success).toBe(false);
    expect(notifications.all()).toHaveLength(1);
  });
});
