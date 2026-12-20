import type { AgentRefusalReason } from '@asciidocollab/primitives';
import {
  AgentClient,
  AgentClientId,
  AgentGrant,
  AgentGrantId,
  AgentGrantNotFoundError,
  AgentStateTransitionError,
  AUDIT_AGENT_GRANT_PAUSED,
  AUDIT_AGENT_GRANT_REVOKED,
  EndAgentGrant,
  NotifyUsersUseCase,
  ProjectId,
  Timestamps,
  UserId,
} from '../../src';
import type { AgentGrantData, AgentTokenRecord } from '../../src';
import { InMemoryAgentClientRepository } from '../ports/agent/in-memory-agent-client.repository';
import { InMemoryAgentGrantRepository } from '../ports/agent/in-memory-agent-grant.repository';
import { InMemoryAgentTokenRepository } from '../ports/agent/in-memory-agent-token.repository';
import { InMemoryAuditLogRepository } from '../ports/admin/in-memory-audit-log.repository';
import { InMemoryStreamRegistry } from '../ports/events/in-memory-stream-registry';
import { InMemoryNotificationRepository } from '../ports/notification/in-memory-notification.repository';
import { InMemoryClock } from '../ports/time/in-memory-clock';

const NOW = new Date('2026-12-10T10:00:00Z');
const GRANTED = new Date('2026-12-01T10:00:00Z');
const USER = UserId.create('550e8400-e29b-41d4-a716-446655440001');
const OTHER_USER = UserId.create('550e8400-e29b-41d4-a716-446655440002');
const PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440011');
const CLIENT = AgentClientId.create('550e8400-e29b-41d4-a716-446655440021');
const GRANT = AgentGrantId.create('550e8400-e29b-41d4-a716-446655440031');
const SECOND_GRANT = AgentGrantId.create('550e8400-e29b-41d4-a716-446655440032');
const MISSING = AgentGrantId.create('550e8400-e29b-41d4-a716-446655440039');

function grant(overrides: Partial<AgentGrantData> = {}): AgentGrant {
  return AgentGrant.create(
    {
      id: GRANT,
      userId: USER,
      agentClientId: CLIENT,
      scopes: ['files:read'],
      pathPatterns: [],
      allowRequestsFromEditors: false,
      expiresAt: new Date('2027-01-01T00:00:00Z'),
      lastUsedAt: GRANTED,
      state: 'ACTIVE',
      pauseReason: null,
      revokedReason: null,
      quotas: { editsPerDay: 25, openSuggestionsPerProject: 10, suggestionsPerProposal: 10 },
      projects: [{ projectId: PROJECT, removedAt: null, removedReason: null }],
      ...overrides,
    },
    new Timestamps(GRANTED, GRANTED),
  );
}

/**
 * Builds a stored token of a grant.
 *
 * @param id - Its row id, also used as its hash.
 * @param grantId - The grant it belongs to.
 * @returns The token's record.
 */
function storedToken(id: string, grantId: AgentGrantId): AgentTokenRecord {
  return {
    id,
    tokenHash: id,
    grantId,
    kind: 'ACCESS',
    audience: 'AGENT_API',
    jkt: 'thumbprint',
    familyId: id,
    expiresAt: NOW,
    usedAt: null,
    subjectTokenId: null,
  };
}

async function world() {
  const grants = new InMemoryAgentGrantRepository();
  const clients = new InMemoryAgentClientRepository();
  const tokens = new InMemoryAgentTokenRepository();
  const streams = new InMemoryStreamRegistry();
  const notifications = new InMemoryNotificationRepository();
  const audit = new InMemoryAuditLogRepository();
  const clock = new InMemoryClock(NOW);
  await grants.save(grant());
  await grants.save(grant({ id: SECOND_GRANT }));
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
  await tokens.save(storedToken('access-1', GRANT));
  await tokens.save(storedToken('refresh-1', GRANT));
  await tokens.save(storedToken('other', SECOND_GRANT));
  const closed: { id: string; reason: AgentRefusalReason }[] = [];
  for (const [id, grantId] of [['stream-1', GRANT], ['stream-2', SECOND_GRANT]] as const) {
    streams.tryRegister(
      {
        id,
        grantId,
        userId: USER,
        projectId: PROJECT,
        agentClientId: CLIENT,
        close: (reason) => closed.push({ id, reason }),
      },
      4,
    );
  }
  const service = new EndAgentGrant({
    grants,
    clients,
    tokens,
    streams,
    notifyUsers: new NotifyUsersUseCase(notifications, clock),
    auditLogs: audit,
    clock,
  });
  return { service, grants, tokens, streams, notifications, audit, closed };
}

describe('EndAgentGrant', () => {
  it('revokes the grant, its tokens and its streams, and audits who did it', async () => {
    const { service, grants, tokens, closed, audit, notifications } = await world();
    const result = await service.revoke(GRANT, 'USER', { actorId: USER });
    expect(result).toMatchObject({ success: true, value: { state: 'REVOKED', revokedReason: 'USER' } });
    expect(await grants.findById(GRANT)).toMatchObject({ state: 'REVOKED' });
    expect(tokens.all().map((token) => token.id)).toEqual(['other']);
    expect(closed).toEqual([{ id: 'stream-1', reason: 'grant_state' }]);
    const logs = await audit.findAll();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ action: AUDIT_AGENT_GRANT_REVOKED, resourceType: 'AgentGrant', resourceId: GRANT.value });
    expect(logs[0].userId?.equals(USER)).toBe(true);
    expect(logs[0].metadata).toMatchObject({ reason: 'USER' });
    expect(notifications.all()).toEqual([]);
  });

  it.each([
    ['CODE_REUSE', 'Writer lost access: one of its sign-in codes was used twice, so it may have leaked.'],
    ['REFRESH_REUSE', 'Writer lost access: one of its refresh tokens was used twice, so it may have leaked.'],
    ['KEY_MISMATCH', 'Writer lost access: one of its tokens was presented with the wrong key, so it may have leaked.'],
    ['NO_PROJECTS', 'Writer lost access: your rights changed.'],
    ['PASSWORD_CHANGED', 'Writer lost access: your password was changed.'],
    ['PASSWORD_RESET', 'Writer lost access: your password was reset.'],
  ] as const)('tells the user when the grant ends because of %s', async (reason, text) => {
    const { service, notifications } = await world();
    await service.revoke(GRANT, reason, { actorId: null });
    expect(notifications.all()).toHaveLength(1);
    expect(notifications.all()[0]).toMatchObject({ kind: 'AGENT_REVOKED', text, subjectType: 'AgentGrant', subjectId: GRANT.value });
    expect(notifications.all()[0].userId.equals(USER)).toBe(true);
  });

  it('tells the user how long an idle grant went unused', async () => {
    const { service, notifications } = await world();
    await service.revoke(GRANT, 'IDLE', { actorId: null, idleDays: 30 });
    expect(notifications.all()[0]).toMatchObject({ kind: 'AGENT_IDLE_REVOKED', text: 'Writer lost access after 30 days without use.' });
  });

  it.each(['USER', 'REVOKE_ALL', 'TOKEN_REVOKED', 'EXPIRED', 'ACCOUNT_DELETED'] as const)(
    'does not notify for %s',
    async (reason) => {
      const { service, notifications } = await world();
      await service.revoke(GRANT, reason, { actorId: null });
      expect(notifications.all()).toEqual([]);
    },
  );

  it('does nothing more for a grant already revoked', async () => {
    const { service, audit, closed } = await world();
    await service.revoke(GRANT, 'USER', { actorId: USER });
    const again = await service.revoke(GRANT, 'REFRESH_REUSE', { actorId: null });
    expect(again).toMatchObject({ success: true, value: { revokedReason: 'USER' } });
    expect(await audit.findAll()).toHaveLength(1);
    expect(closed).toHaveLength(1);
  });

  it('answers not found for an unknown grant', async () => {
    const { service } = await world();
    const result = await service.revoke(MISSING, 'USER', { actorId: USER });
    expect(result.success ? null : result.error).toBeInstanceOf(AgentGrantNotFoundError);
  });

  it('pauses a grant at its quota, closes its streams and tells the user, keeping its tokens', async () => {
    const { service, tokens, closed, notifications, audit } = await world();
    const result = await service.pause(GRANT, 'QUOTA', { actorId: null });
    expect(result).toMatchObject({ success: true, value: { state: 'PAUSED', pauseReason: 'QUOTA' } });
    expect(tokens.all()).toHaveLength(3);
    expect(closed).toEqual([{ id: 'stream-1', reason: 'quota' }]);
    expect(notifications.all()[0]).toMatchObject({
      kind: 'AGENT_PAUSED_QUOTA',
      text: "Writer was paused: it used today's 25 changes. It resumes when the day ends (UTC).",
    });
    expect(await audit.findAll()).toMatchObject([{ action: AUDIT_AGENT_GRANT_PAUSED, metadata: { reason: 'QUOTA' } }]);
  });

  it('pauses at the user’s request without a notice', async () => {
    const { service, notifications, closed } = await world();
    await service.pause(GRANT, 'USER', { actorId: USER });
    expect(notifications.all()).toEqual([]);
    expect(closed).toEqual([{ id: 'stream-1', reason: 'grant_state' }]);
  });

  it('refuses to pause a grant that is not active', async () => {
    const { service } = await world();
    await service.revoke(GRANT, 'USER', { actorId: USER });
    const result = await service.pause(GRANT, 'QUOTA', { actorId: null });
    expect(result.success ? null : result.error).toBeInstanceOf(AgentStateTransitionError);
  });

  it("revokes every grant of a user at once, each with its tokens, streams and notice", async () => {
    const { service, tokens, closed, notifications, audit } = await world();
    const revoked = await service.revokeAllForUser(USER, 'PASSWORD_RESET', { actorId: USER });
    expect(revoked.map((each) => each.id.value).toSorted()).toEqual([GRANT.value, SECOND_GRANT.value].toSorted());
    expect(tokens.all()).toEqual([]);
    expect(closed.map((each) => each.id).toSorted()).toEqual(['stream-1', 'stream-2']);
    expect(notifications.all()).toHaveLength(2);
    expect(await audit.findAll()).toHaveLength(2);
    expect(await service.revokeAllForUser(OTHER_USER, 'PASSWORD_RESET', { actorId: OTHER_USER })).toEqual([]);
  });

  it('settles grants a sweep already revoked in bulk', async () => {
    const { service, grants, tokens, notifications } = await world();
    const swept = await grants.idleBefore(NOW, NOW);
    await service.settleRevoked(swept, { actorId: null, idleDays: 30 });
    expect(tokens.all()).toEqual([]);
    expect(notifications.all().map((each) => each.kind)).toEqual(['AGENT_IDLE_REVOKED', 'AGENT_IDLE_REVOKED']);
  });
});
