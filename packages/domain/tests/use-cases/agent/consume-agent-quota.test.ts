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
      pausedAt: null,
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
  const warnings: string[] = [];
  const useCase = new ConsumeAgentQuotaUseCase(usage, endAgentGrant, clock, { warn: (message) => warnings.push(message) });
  return { useCase, grant, grants, usage, notifications, closed, clock, warnings };
}

/**
 * Reads whether a write in these tests changed anything.
 *
 * @param outcome - What the write answered.
 * @returns True for `applied`.
 */
function applied(outcome: string): boolean {
  return outcome === 'applied';
}

/**
 * Starts a write that holds the day's last charge until it is let go.
 *
 * @param useCase - The quota the write is charged to.
 * @param grant - The grant it is made under.
 * @param outcome - What the write answers once let go.
 * @returns The running write and the function that lets it finish.
 */
async function holdLastCharge(useCase: ConsumeAgentQuotaUseCase, grant: AgentGrant, outcome: string) {
  const { promise: gate, resolve: letGo } = Promise.withResolvers<void>();
  const running = useCase.charge(
    { grant },
    async () => {
      await gate;
      return outcome;
    },
    applied,
  );
  await new Promise((resolve) => setImmediate(resolve));
  return { running, letGo };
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

  describe('charging a write', () => {
    it('keeps the charge of a write that applied and gives it back when the write applied nothing', async () => {
      const { useCase, grant, usage } = await world(2);
      expect(await useCase.charge({ grant }, async () => 'applied', applied)).toEqual({ success: true, value: 'applied' });
      expect(await useCase.charge({ grant }, async () => 'conflict', applied)).toEqual({ success: true, value: 'conflict' });
      expect(await usage.usedOn(GRANT, utcDay(NOW))).toBe(1);
    });

    it('does not run the write once the day is used up, refuses it with the quota reason and pauses the grant', async () => {
      const { useCase, grant, grants } = await world(1);
      await useCase.charge({ grant }, async () => 'applied', applied);
      let ran = false;
      const refused = await useCase.charge(
        { grant },
        async () => {
          ran = true;
          return 'applied';
        },
        applied,
      );
      expect(ran).toBe(false);
      expect(refused.success ? null : refused.error.refusal.reason).toBe('quota');
      expect(await grants.findById(GRANT)).toMatchObject({ state: 'PAUSED', pauseReason: 'QUOTA' });
    });

    it('lets writes that applied nothing leave the day untouched, so they never pause the grant', async () => {
      const { useCase, grant, grants, usage } = await world(1);
      for (let attempt = 0; attempt < 5; attempt += 1) {
        expect(await useCase.charge({ grant }, async () => 'conflict', applied)).toEqual({ success: true, value: 'conflict' });
      }
      expect(await usage.usedOn(GRANT, utcDay(NOW))).toBe(0);
      expect(await grants.findById(GRANT)).toMatchObject({ state: 'ACTIVE' });
      expect(await useCase.charge({ grant }, async () => 'applied', applied)).toEqual({ success: true, value: 'applied' });
    });

    it('holds the limit for writes running at once', async () => {
      const { useCase, grant, usage } = await world(3);
      const { promise: gate, resolve: release } = Promise.withResolvers<void>();
      const running = Array.from({ length: 6 }, () =>
        useCase.charge(
          { grant },
          async () => {
            await gate;
            return 'applied';
          },
          applied,
        ),
      );
      await new Promise((resolve) => setImmediate(resolve));
      release();
      const results = await Promise.all(running);
      expect(results.filter((result) => result.success)).toHaveLength(3);
      expect(await usage.usedOn(GRANT, utcDay(NOW))).toBe(3);
    });

    describe('when the last write of the day is still running', () => {
      it('refuses another write with the quota reason but leaves the grant active, since the running one may give its charge back', async () => {
        const { useCase, grant, grants, usage, notifications, closed } = await world(1);
        const { running, letGo } = await holdLastCharge(useCase, grant, 'conflict');
        const refused = await useCase.charge({ grant }, async () => 'applied', applied);
        expect(refused.success ? null : refused.error.refusal.reason).toBe('quota');
        expect(await grants.findById(GRANT)).toMatchObject({ state: 'ACTIVE' });
        expect(notifications.all()).toEqual([]);
        expect(closed).toEqual([]);

        letGo();
        expect(await running).toEqual({ success: true, value: 'conflict' });
        expect(await usage.usedOn(GRANT, utcDay(NOW))).toBe(0);
        expect(await useCase.charge({ grant }, async () => 'applied', applied)).toEqual({ success: true, value: 'applied' });
      });

      it('pauses the grant at the next refused write once the running one applied', async () => {
        const { useCase, grant, grants } = await world(1);
        const { running, letGo } = await holdLastCharge(useCase, grant, 'applied');
        await useCase.charge({ grant }, async () => 'applied', applied);
        expect(await grants.findById(GRANT)).toMatchObject({ state: 'ACTIVE' });

        letGo();
        await running;
        const refused = await useCase.charge({ grant }, async () => 'applied', applied);
        expect(refused.success ? null : refused.error.refusal.reason).toBe('quota');
        expect(await grants.findById(GRANT)).toMatchObject({ state: 'PAUSED', pauseReason: 'QUOTA' });
      });

      it('lets a write that threw keep its charge and no longer count as running', async () => {
        const { useCase, grant, grants } = await world(1);
        await expect(
          useCase.charge(
            { grant },
            async () => {
              throw new Error('database away');
            },
            applied,
          ),
        ).rejects.toThrow('database away');
        await useCase.charge({ grant }, async () => 'applied', applied);
        expect(await grants.findById(GRANT)).toMatchObject({ state: 'PAUSED', pauseReason: 'QUOTA' });
      });
    });

    it('gives the charge back to the day it was taken from, when the write ends after midnight', async () => {
      const { useCase, grant, usage, clock } = await world(2);
      await useCase.charge(
        { grant },
        async () => {
          clock.set(new Date('2026-12-11T00:00:05Z'));
          return 'conflict';
        },
        applied,
      );
      expect(await usage.usedOn(GRANT, '2026-12-10')).toBe(0);
      expect(await usage.usedOn(GRANT, '2026-12-11')).toBe(0);
    });

    it('keeps the charge of a write that threw, since it may have applied', async () => {
      const { useCase, grant, usage } = await world(2);
      await expect(
        useCase.charge(
          { grant },
          async () => {
            throw new Error('database away');
          },
          applied,
        ),
      ).rejects.toThrow('database away');
      expect(await usage.usedOn(GRANT, utcDay(NOW))).toBe(1);
    });

    describe('when ending the charge fails', () => {
      it('answers what the write did when keeping its charge fails, and reports the failure', async () => {
        const { useCase, grant, usage, warnings } = await world(2);
        usage.settle = async () => {
          throw new Error('database away');
        };
        expect(await useCase.charge({ grant }, async () => 'applied', applied)).toEqual({ success: true, value: 'applied' });
        expect(warnings).toHaveLength(1);
      });

      it('answers what the write did when giving its charge back fails, and reports the failure', async () => {
        const { useCase, grant, usage, warnings } = await world(2);
        usage.release = async () => {
          throw new Error('database away');
        };
        expect(await useCase.charge({ grant }, async () => 'conflict', applied)).toEqual({ success: true, value: 'conflict' });
        expect(warnings).toHaveLength(1);
      });

      it('rethrows what the write threw, not the failure to keep its charge', async () => {
        const { useCase, grant, usage, warnings } = await world(2);
        usage.settle = async () => {
          throw new Error('database away');
        };
        await expect(
          useCase.charge(
            { grant },
            async () => {
              throw new Error('the write failed');
            },
            applied,
          ),
        ).rejects.toThrow('the write failed');
        expect(warnings).toHaveLength(1);
      });
    });
  });

  describe('counting a write a person approved', () => {
    it('counts it against the agent’s day', async () => {
      const { useCase, grant, usage } = await world(2);
      await useCase.countApproved(grant);
      expect(await usage.usedOn(GRANT, utcDay(NOW))).toBe(1);
    });

    it('neither refuses nor pauses at the limit, since a person decided', async () => {
      const { useCase, grant, grants, usage, notifications } = await world(1);
      await useCase.countApproved(grant);
      await useCase.countApproved(grant);
      expect(await usage.usedOn(GRANT, utcDay(NOW))).toBe(1);
      expect(await grants.findById(GRANT)).toMatchObject({ state: 'ACTIVE' });
      expect(notifications.all()).toEqual([]);
    });
  });
});
