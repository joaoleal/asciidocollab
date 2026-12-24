import { randomUUID } from 'node:crypto';
import * as domain from '@asciidocollab/domain';
import { PrismaClient } from '@prisma/client';
import {
  AgentChangeMarker,
  AgentChangeMarkerId,
  AgentClient,
  AgentClientId,
  AgentGrant,
  AgentGrantId,
  AgentStateTransitionError,
  AuditLog,
  AuditLogId,
  DocumentId,
  FileNodeId,
  FileNodeType,
  FilePath,
  PendingAction,
  PendingActionId,
  ProjectAgentPolicy,
  ProjectId,
  Timestamps,
  UserId,
} from '@asciidocollab/domain';
import type { AgentClientData } from '@asciidocollab/domain';
import { serializable } from '../../../src/persistence/serializable-transaction';
import { PrismaAgentChangeMarkerRepository } from '../../../src/persistence/agent/prisma-agent-change-marker.repository';
import { PrismaAgentClientRepository } from '../../../src/persistence/agent/prisma-agent-client.repository';
import { PrismaAgentEditSessionRepository } from '../../../src/persistence/agent/prisma-agent-edit-session.repository';
import { PrismaAgentGrantRepository } from '../../../src/persistence/agent/prisma-agent-grant.repository';
import { PrismaAgentUsageRepository } from '../../../src/persistence/agent/prisma-agent-usage.repository';
import { PrismaPendingActionRepository } from '../../../src/persistence/agent/prisma-pending-action.repository';
import { PrismaProjectAgentPolicyRepository } from '../../../src/persistence/agent/prisma-project-agent-policy.repository';
import { PrismaDocumentRepository } from '../../../src/persistence/file-tree/prisma-document.repository';
import { PrismaFileNodeRepository } from '../../../src/persistence/file-tree/prisma-file-node.repository';
import { PrismaProjectRepository } from '../../../src/persistence/project/prisma-project.repository';
import { PrismaUserRepository } from '../../../src/persistence/user/prisma-user.repository';
import { startTestContainer, stopTestContainer, TestContainer } from '../../helpers/prisma-test-container';
import { closeApiInstances, inTurn, openApiInstances } from '../../helpers/api-instances';
import { createTestDocument, createTestFileNode, createTestProject, createTestUser } from '../../helpers/test-data';
import { PrismaAuditLogRepository } from '../../../src/persistence/admin/prisma-audit-log.repository';
import { PrismaAgentEditIntentRepository } from '../../../src/persistence/agent/prisma-agent-edit-intent.repository';
import { describeAgentEditIntentRepositoryContract } from '../../../../domain/tests/ports/agent/agent-edit-intent-repository.contract';
import { describeAgentChangeMarkerRepositoryContract } from '../../../../domain/tests/ports/agent/agent-change-marker-repository.contract';
import { agentEditSessionDriver } from '../../helpers/agent-edit-session-driver';
import { describeAgentEditSessionRepositoryContract } from '../../../../domain/tests/ports/agent/agent-edit-session-repository.contract';
import { describeAgentClientRepositoryContract } from '../../../../domain/tests/ports/agent/agent-client-repository.contract';
import type { ClientSnapshot, PageSnapshot } from '../../../../domain/tests/ports/agent/agent-client-repository.contract';
import { describeAgentGrantRepositoryContract } from '../../../../domain/tests/ports/agent/agent-grant-repository.contract';
import type {
  GrantContractProject,
  GrantContractUser,
  GrantSnapshot,
} from '../../../../domain/tests/ports/agent/agent-grant-repository.contract';
import { describeAgentUsageRepositoryContract } from '../../../../domain/tests/ports/agent/agent-usage-repository.contract';
import { describePendingActionRepositoryContract } from '../../../../domain/tests/ports/agent/pending-action-repository.contract';
import type { PendingInput } from '../../../../domain/tests/ports/agent/pending-action-repository.contract';
import { describeProjectAgentPolicyRepositoryContract } from '../../../../domain/tests/ports/agent/project-agent-policy-repository.contract';

const PROJECTS: Record<GrantContractProject, ProjectId> = {
  first: ProjectId.create('550e8400-e29b-41d4-a716-446655440011'),
  second: ProjectId.create('550e8400-e29b-41d4-a716-446655440012'),
  third: ProjectId.create('550e8400-e29b-41d4-a716-446655440013'),
};
const USERS: Record<GrantContractUser, UserId> = {
  alice: UserId.create('550e8400-e29b-41d4-a716-446655440021'),
  bob: UserId.create('550e8400-e29b-41d4-a716-446655440022'),
};
const CLIENT = AgentClientId.create('550e8400-e29b-41d4-a716-446655440031');
const GRANTS = {
  first: AgentGrantId.create('550e8400-e29b-41d4-a716-446655440041'),
  second: AgentGrantId.create('550e8400-e29b-41d4-a716-446655440042'),
};
const POLICY_CLIENTS = {
  a: AgentClientId.create('550e8400-e29b-41d4-a716-446655440051'),
  b: AgentClientId.create('550e8400-e29b-41d4-a716-446655440052'),
};
const SEEDED = new Date('2026-11-01T00:00:00Z');

let container: TestContainer;
let prisma: PrismaClient;
/** Separate API processes on the same database, for the creations that race against a limit. */
let instances: PrismaClient[];

beforeAll(async () => {
  container = await startTestContainer();
  prisma = container.client;
  instances = openApiInstances(container);
});

afterAll(async () => {
  await closeApiInstances(instances);
  await stopTestContainer(container);
});

/** A session store whose creations go to several API processes in turn, the rest to the main client. */
class SessionsAcrossInstances extends PrismaAgentEditSessionRepository {
  private readonly next = inTurn(instances.map((instance) => new PrismaAgentEditSessionRepository(instance)));

  override create(session: domain.AgentEditSession, openLimit: number): Promise<boolean> {
    return this.next().create(session, openLimit);
  }
}

/**
 * Builds a client for the seed or the contract.
 *
 * @param id - Its internal id.
 * @param clientId - Its public id.
 * @param createdAt - Its registration time.
 * @returns A pending client.
 */
function client(id: AgentClientId, clientId: string, createdAt: Date): AgentClient {
  return AgentClient.create(
    {
      id,
      clientId,
      name: 'Contract agent',
      ownerUserId: null,
      redirectUris: ['https://agent.example.com/callback', 'http://127.0.0.1/cb'],
      grantTypes: ['authorization_code', 'refresh_token'],
      secretHash: null,
      state: 'PENDING',
      createdVia: 'ADMIN',
    },
    new Timestamps(createdAt, createdAt),
  );
}

/**
 * Builds an active grant.
 *
 * @param id - Its id.
 * @param user - The delegating user.
 * @param projects - The covered projects.
 * @param times - Creation, expiry and last use.
 * @param times.createdAt - When consent was given.
 * @param times.expiresAt - When it expires.
 * @param times.lastUsedAt - When it was last used.
 * @param agentClientId - The client it is for.
 * @returns The grant.
 */
function grant(
  id: AgentGrantId,
  user: UserId,
  projects: readonly ProjectId[],
  times: { createdAt: Date; expiresAt: Date; lastUsedAt: Date },
  agentClientId: AgentClientId = CLIENT,
): AgentGrant {
  return AgentGrant.create(
    {
      id,
      userId: user,
      agentClientId,
      scopes: ['files:read', 'review:write'],
      pathPatterns: ['docs/**'],
      allowRequestsFromEditors: true,
      expiresAt: times.expiresAt,
      lastUsedAt: times.lastUsedAt,
      state: 'ACTIVE',
      pauseReason: null,
      pausedAt: null,
      revokedReason: null,
      quotas: { editsPerDay: 10, openSuggestionsPerProject: 20, suggestionsPerProposal: 30 },
      projects: projects.map((projectId) => ({ projectId, removedAt: null, removedReason: null })),
    },
    new Timestamps(times.createdAt, times.createdAt),
  );
}

/**
 * Empties every table the contracts touch and seeds the users, projects, the client every grant
 * references and two grants for the actions and the usage counter.
 *
 * @param seedClient - Whether to store the shared client (the client contract starts from none).
 */
async function reset(seedClient = true): Promise<void> {
  await prisma.agentUsageDay.deleteMany();
  await prisma.pendingAction.deleteMany();
  await prisma.projectAgentPolicy.deleteMany();
  await prisma.agentGrantProject.deleteMany();
  await prisma.agentGrant.deleteMany();
  await prisma.agentClient.deleteMany();
  await prisma.project.deleteMany();
  await prisma.user.deleteMany();
  const users = new PrismaUserRepository(prisma);
  for (const id of Object.values(USERS)) await users.save(createTestUser({ id }));
  const projects = new PrismaProjectRepository(prisma);
  for (const id of Object.values(PROJECTS)) await projects.save(createTestProject({ id }));
  if (!seedClient) return;
  await new PrismaAgentClientRepository(prisma).save(client(CLIENT, 'contract-agent', SEEDED));
  const grants = new PrismaAgentGrantRepository(prisma);
  const times = { createdAt: SEEDED, expiresAt: new Date('2027-01-01T00:00:00Z'), lastUsedAt: SEEDED };
  await grants.save(grant(GRANTS.first, USERS.alice, [PROJECTS.first, PROJECTS.second], times));
  await grants.save(grant(GRANTS.second, USERS.alice, [PROJECTS.first], times));
}

/**
 * Names the contract project a project id stands for.
 *
 * @param projectId - A project id from `PROJECTS`.
 * @returns The contract's name for it.
 */
function projectName(projectId: ProjectId): GrantContractProject {
  if (projectId.equals(PROJECTS.first)) return 'first';
  if (projectId.equals(PROJECTS.second)) return 'second';
  if (projectId.equals(PROJECTS.third)) return 'third';
  throw new Error(`Unknown project ${projectId.value}`);
}

/**
 * Snapshots a client for the contract.
 *
 * @param stored - The stored client, or null.
 * @returns Its fields in contract form.
 */
function clientSnapshot(stored: AgentClient | null): ClientSnapshot | null {
  if (stored === null) return null;
  return {
    id: stored.id.value,
    clientId: stored.clientId,
    name: stored.name,
    state: stored.state,
    redirectUris: stored.redirectUris,
    grantTypes: stored.grantTypes,
    secretHash: stored.secretHash,
    createdVia: stored.createdVia,
    createdAt: stored.createdAt,
  };
}

/**
 * Builds a client with an ID page, by default one that somebody asked for and nobody reviewed.
 *
 * @param address - The page's address.
 * @param overrides - Fields to replace.
 * @returns The client.
 */
function pageClient(address: string, overrides: Partial<AgentClientData>): AgentClient {
  const createdAt = new Date('2026-11-01T00:00:00Z');
  return AgentClient.create({
    id: AgentClientId.create(randomUUID()),
    clientId: address,
    name: 'agent.example.com',
    ownerUserId: null,
    redirectUris: [],
    grantTypes: ['authorization_code', 'refresh_token'],
    secretHash: null,
    state: 'PENDING',
    createdVia: 'METADATA_DOCUMENT',
    ...overrides,
  }, new Timestamps(createdAt, createdAt));
}

/**
 * Snapshots what an ID page adds to a client.
 *
 * @param stored - The stored client, or null.
 * @returns Its fields in contract form.
 */
function pageSnapshot(stored: AgentClient | null): PageSnapshot | null {
  if (stored === null) return null;
  const { state, createdVia, redirectUris, requestedByUserId, reviewedAt, fetchedAt, fetchTriedAt, changedSinceReview } = stored;
  const requestedBy = Object.entries(USERS).find(([, id]) => id.equals(requestedByUserId))?.[0] ?? null;
  return { state, createdVia, redirectUris, requestedBy, reviewedAt, fetchedAt, fetchTriedAt, changedSinceReview };
}

/**
 * Snapshots a grant for the contract.
 *
 * @param stored - The stored grant, or null.
 * @returns Its fields in contract form.
 */
function grantSnapshot(stored: AgentGrant | null): GrantSnapshot | null {
  if (stored === null) return null;
  return {
    state: stored.state,
    pauseReason: stored.pauseReason,
    revokedReason: stored.revokedReason,
    scopes: stored.scopes,
    pathPatterns: stored.pathPatterns.map((pattern) => pattern.value),
    allowRequestsFromEditors: stored.allowRequestsFromEditors,
    expiresAt: stored.expiresAt,
    lastUsedAt: stored.lastUsedAt,
    createdAt: stored.createdAt,
    quotas: { ...stored.quotas },
    projects: stored.projects.map((row) => ({ project: projectName(row.projectId), removedReason: row.removedReason })),
  };
}

const sortedIds = (grants: AgentGrant[]): string[] =>
  grants.map((stored) => stored.id.value).toSorted((a, b) => a.localeCompare(b));
const idsInOrder = (items: ReadonlyArray<{ id: { value: string } }>): string[] => items.map((item) => item.id.value);
const clientIds = (clients: AgentClient[]): string[] => clients.map((stored) => stored.clientId);
const stateOf = (action: PendingAction | null): string | null => action?.state ?? null;

/** Builds the action the contract asks for. */
const actionOf = (input: PendingInput) =>
  PendingAction.create({
    id: PendingActionId.create(randomUUID()),
    projectId: PROJECTS[input.project],
    grantId: GRANTS[input.agent ?? 'first'],
    requestedById: null,
    kind: 'DELETE',
    payload: { ...(input.names ?? { fileNodeId: '550e8400-e29b-41d4-a716-446655440061' }), versions: [1, 2], note: null },
    effects: [input.effect ?? 'Deletes docs/a.adoc'],
    state: 'PENDING',
    decidedById: null,
    decidedAt: null,
    failureReason: null,
    expiresAt: input.expiresAt,
    createdAt: input.createdAt,
  });

describe('Prisma agent repositories', () => {
  describeAgentClientRepositoryContract(async () => {
    await reset(false);
    const repository = new PrismaAgentClientRepository(prisma);
    const inTurnRepository = inTurn(instances.map((instance) => new PrismaAgentClientRepository(instance)));
    return {
      async register(input) {
        const registered = AgentClient.create(
          {
            id: AgentClientId.create(randomUUID()),
            clientId: input.clientId,
            name: input.name,
            ownerUserId: null,
            redirectUris: ['https://agent.example.com/callback', 'http://127.0.0.1/cb'],
            grantTypes: ['authorization_code', 'refresh_token'],
            secretHash: input.secretHash,
            state: 'PENDING',
            createdVia: 'ADMIN',
          },
          new Timestamps(input.createdAt, input.createdAt),
        );
        await repository.save(registered);
        return registered.id.value;
      },
      async approve(id, at) {
        const stored = await repository.findById(AgentClientId.create(id));
        if (stored === null) throw new Error('missing client');
        await repository.save(stored.approve(at));
      },
      changeAtomically: (id, changes, at) =>
        Promise.all(
          changes.map(async (change) => {
            try {
              const done = await repository.change(AgentClientId.create(id), (stored) => (change === 'approve' ? stored.approve(at) : stored.remove(at)));
              return done === null ? 'missing' : 'changed';
            } catch (error) {
              if (error instanceof AgentStateTransitionError) return 'refused';
              throw error;
            }
          }),
        ),
      findById: async (id) => clientSnapshot(await repository.findById(AgentClientId.create(id))),
      findByClientId: async (clientId) => clientSnapshot(await repository.findByClientId(clientId)),
      listAll: async () => clientIds(await repository.listAll()),
      addPreconfigured: (address, names) =>
        Promise.all(names.map((name) => inTurnRepository().add(pageClient(address, { name, state: 'APPROVED', createdVia: 'PRECONFIGURED', redirectUris: ['http://127.0.0.1/cb'] })))),
      request: (requests, limits) =>
        Promise.all(requests.map(({ address, user }) => inTurnRepository().addRequest(pageClient(address, { requestedByUserId: USERS[user] }), limits))),
      async readTwice(address, times) {
        const stored = await repository.findByClientId(address);
        if (stored === null) throw new Error('missing client');
        const redirectUris = ['http://127.0.0.1/cb'];
        await repository.change(stored.id, (client) => client.review({ name: 'Agent', redirectUris }, times.reviewed).approve(times.reviewed));
        await repository.change(stored.id, (client) => client.claimPageRead(times.readAgain) ?? client);
        await repository.change(stored.id, (client) => client.refresh({ name: 'Renamed', redirectUris }, times.readAgain));
      },
      findPage: async (address) => pageSnapshot(await repository.findByClientId(address)),
    };
  });

  describeAgentGrantRepositoryContract(async () => {
    await reset();
    await prisma.agentGrant.deleteMany();
    await new PrismaAgentClientRepository(prisma).save(client(POLICY_CLIENTS.a, 'policy-agent-a', SEEDED));
    const repository = new PrismaAgentGrantRepository(prisma);
    const load = async (id: string): Promise<AgentGrant> => {
      const stored = await repository.findById(AgentGrantId.create(id));
      if (stored === null) throw new Error('missing grant');
      return stored;
    };
    return {
      async issue(input) {
        const issued = grant(
          AgentGrantId.create(randomUUID()),
          USERS[input.user],
          input.projects.map((project) => PROJECTS[project]),
          input,
          input.client === 'other' ? POLICY_CLIENTS.a : CLIENT,
        );
        await repository.save(issued);
        return issued.id.value;
      },
      async change(id, change, at) {
        const stored = await load(id);
        if (change === 'pause') await repository.save(stored.pause('USER', at));
        if (change === 'use') await repository.save(stored.recordUse(at));
        if (change === 'narrow') await repository.save(stored.changeAccess({ projectIds: stored.liveProjectIds().slice(0, 1) }, at));
      },
      changeAtomically: (id, changes, at) =>
        Promise.all(
          changes.map(async (change) => {
            try {
              const changed = await repository.change(AgentGrantId.create(id), (stored) => {
                if (change === 'pause') return stored.pause('USER', at);
                if (change === 'scopes') return stored.changeAccess({ scopes: ['files:read'] }, at);
                if (change === 'restore') return stored.changeAccess({ projectIds: stored.projects.map((row) => row.projectId) }, at);
                if (change === 'narrow') return stored.changeAccess({ projectIds: stored.liveProjectIds().slice(0, 1) }, at);
                if (change === 'throw') throw new Error('refused');
                return stored;
              });
              return changed === null ? 'missing' : 'changed';
            } catch (error) {
              if (error instanceof Error && error.message === 'refused') return 'refused';
              throw error;
            }
          }),
        ),
      async saveStaleAfterRevocation(id, user, change, at) {
        const stale = await load(id);
        await repository.revokeAllForUser(USERS[user], 'PASSWORD_CHANGED', at);
        const changed = { use: () => stale.recordUse(at), pause: () => stale.pause('USER', at), revoke: () => stale.revoke('USER', at) };
        await repository.save(changed[change]());
      },
      async saveStaleAfterProjectRemoval(id, user, project, at) {
        const stale = await load(id);
        await repository.markProjectRemoved(USERS[user], PROJECTS[project], 'MEMBER_REMOVED', at);
        await repository.save(stale.pause('USER', at));
      },
      recordUse: (id, at) => repository.recordUse(AgentGrantId.create(id), at),
      async pauseForQuota(id, at) {
        const loaded = await load(id);
        await repository.save(loaded.pause('QUOTA', at));
      },
      resumeQuotaPausedBefore: async (before, at) => sortedIds(await repository.resumeQuotaPausedBefore(before, at)),
      listForClient: async (key) => sortedIds(await repository.listForClient(key === 'other' ? POLICY_CLIENTS.a : CLIENT)),
      find: async (id) => grantSnapshot(await repository.findById(AgentGrantId.create(id))),
      listForUser: async (user) => idsInOrder(await repository.listForUser(USERS[user])),
      findActiveForProject: async (project) => sortedIds(await repository.findActiveForProject(PROJECTS[project])),
      listLiveForProject: async (project) => idsInOrder(await repository.listLiveForProject(PROJECTS[project])),
      revokeAllForUser: async (user, at) => sortedIds(await repository.revokeAllForUser(USERS[user], 'PASSWORD_CHANGED', at)),
      async listLive(user) {
        const listed = await repository.listForUser(USERS[user]);
        return listed.filter((grant) => grant.state !== 'REVOKED').map((grant) => ({ id: grant.id.value, updatedAt: grant.updatedAt }));
      },
      async revokeListedForUser(user, listed, at) {
        const revoked = await repository.revokeListedForUser(
          USERS[user],
          listed.map((item) => ({ id: AgentGrantId.create(item.id), updatedAt: item.updatedAt })),
          'REVOKE_ALL',
          at,
        );
        return revoked === null ? null : sortedIds(revoked);
      },
      markProjectRemoved: async (user, project, at) =>
        sortedIds(await repository.markProjectRemoved(user === null ? null : USERS[user], PROJECTS[project], 'MEMBER_REMOVED', at)),
      expireBefore: async (at) => sortedIds(await repository.expireBefore(at)),
      idleBefore: async (before, at) => sortedIds(await repository.idleBefore(before, at)),
    };
  });

  it('leaves a grant alone that its agent uses while the idle sweep is about to revoke it', async () => {
    await reset();
    await prisma.agentGrant.deleteMany();
    await new PrismaAgentClientRepository(prisma).save(client(POLICY_CLIENTS.a, 'policy-agent-a', SEEDED));
    const repository = new PrismaAgentGrantRepository(prisma);
    const id = AgentGrantId.create(randomUUID());
    const issued = new Date('2026-12-01T10:00:00Z');
    await repository.save(
      AgentGrant.create(
        {
          id,
          userId: USERS.alice,
          agentClientId: POLICY_CLIENTS.a,
          scopes: ['files:read'],
          pathPatterns: [],
          allowRequestsFromEditors: false,
          expiresAt: new Date('2027-02-01T10:00:00Z'),
          lastUsedAt: issued,
          state: 'ACTIVE',
          pauseReason: null,
          pausedAt: null,
          revokedReason: null,
          quotas: { editsPerDay: 2000, openSuggestionsPerProject: 500, suggestionsPerProposal: 200 },
          projects: [{ projectId: PROJECTS.first, removedAt: null, removedReason: null }],
        },
        new Timestamps(issued, issued),
      ),
    );
    const used = new Date('2026-12-20T10:00:00Z');
    const sweeping = await prisma.$transaction(async (transaction) => {
      // The use holds the row, so the sweep has read the grant as idle and waits to revoke it.
      await transaction.agentGrant.update({ where: { id: id.value }, data: { lastUsedAt: used } });
      const sweep = repository.idleBefore(new Date('2026-12-10T10:00:00Z'), used);
      for (;;) {
        const waiting = await transaction.$queryRaw<unknown[]>`SELECT 1 FROM pg_locks WHERE NOT granted`;
        if (waiting.length > 0) return { sweep };
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    });

    expect(await sweeping.sweep).toEqual([]);
    expect(await repository.findById(id)).toMatchObject({ state: 'ACTIVE', lastUsedAt: used });
  });

  describeProjectAgentPolicyRepositoryContract(async () => {
    await reset();
    const clients = new PrismaAgentClientRepository(prisma);
    await clients.save(client(POLICY_CLIENTS.a, 'policy-agent-a', SEEDED));
    await clients.save(client(POLICY_CLIENTS.b, 'policy-agent-b', SEEDED));
    const repository = new PrismaProjectAgentPolicyRepository(prisma);
    return {
      async save(project, policy) {
        await repository.save(
          ProjectAgentPolicy.create({
            ...policy,
            projectId: PROJECTS[project],
            allowedClientIds:
              policy.allowedClients?.map((key) => (key === 'a' ? POLICY_CLIENTS.a : POLICY_CLIENTS.b)) ?? null,
            updatedById: USERS.alice,
            updatedAt: new Date('2026-12-01T10:00:00Z'),
          }),
        );
      },
      changeAtomically: (project, changes) =>
        Promise.all(
          changes.map(async (change) => {
            try {
              await repository.change(PROJECTS[project], (stored) => {
                if (stored === null) throw new Error('the project has no stored policy');
                if (change === 'throw') throw new Error('refused');
                if (change === 'none') return stored;
                return stored.change(change === 'disable' ? { mode: 'DISABLED' } : { allowNewFiles: false }, {
                  gitConnected: true,
                  by: USERS.alice,
                  at: new Date('2026-12-02T10:00:00Z'),
                });
              });
              return 'changed';
            } catch (error) {
              if (error instanceof Error && error.message === 'refused') return 'refused';
              throw error;
            }
          }),
        ),
      async changeNothing(project) {
        const { before, after } = await repository.change(PROJECTS[project], () => null);
        return before === null && after === null;
      },
      async find(project) {
        const policy = await repository.findByProject(PROJECTS[project]);
        if (policy === null) return null;
        return {
          mode: policy.mode,
          allowDirectEdits: policy.allowDirectEdits,
          allowNewFiles: policy.allowNewFiles,
          allowGitCommits: policy.allowGitCommits,
          allowPushRequests: policy.allowPushRequests,
          deleteMove: policy.deleteMove,
          deletionThresholdPercent: policy.deletionThresholdPercent,
          deletionThresholdChars: policy.deletionThresholdChars,
          allowedClients: policy.allowedClientIds?.map((id) => (id.equals(POLICY_CLIENTS.a) ? 'a' : 'b')) ?? null,
        };
      },
    };
  });

  describePendingActionRepositoryContract(async () => {
    await reset();
    const repository = new PrismaPendingActionRepository(prisma);
    const creator = inTurn(instances.map((instance) => new PrismaPendingActionRepository(instance)));
    return {
      async createPending(input) {
        const action = actionOf(input);
        await repository.save(action);
        return action.id.value;
      },
      async createWithin(input, openLimit, byteLimit = 1_000_000) {
        const action = actionOf(input);
        return (await creator().create(action, { count: openLimit, bytes: byteLimit })) ? action.id.value : null;
      },
      failUnsettled: async (approvedBefore, reason) => idsInOrder(await repository.failUnsettled(approvedBefore, reason)),
      async claim(name, id, state, at) {
        const decided = await repository.claimForDecision(PROJECTS[name], PendingActionId.create(id), {
          state,
          by: USERS.alice,
          at,
        });
        return stateOf(decided);
      },
      cancelForProject: async (name) => idsInOrder(await repository.cancelPendingForProject(PROJECTS[name])),
      expireBefore: async (at) => idsInOrder(await repository.expireBefore(at)),
      listOpen: async (name, { agent, fileNodeId } = {}) =>
      idsInOrder(
        await repository.listOpenKeys(PROJECTS[name], {
          grantId: agent === undefined ? null : GRANTS[agent],
          fileNodeId: fileNodeId === undefined ? null : FileNodeId.create(fileNodeId),
        }),
      ),
    countOpen: (name) => repository.countOpenForProject(PROJECTS[name]),
    summaries: async (name, ids) => {
      const found = await repository.findSummaries(PROJECTS[name], ids.map((id) => PendingActionId.create(id)));
      return found.map((summary) => ({ id: summary.id.value, effects: summary.effects, fields: Object.keys(summary).toSorted() }));
    },
      stateOf: async (name, id) => stateOf(await repository.findById(PROJECTS[name], PendingActionId.create(id))),
      async applyAndSave(name, id) {
        const action = await repository.findById(PROJECTS[name], PendingActionId.create(id));
        if (action === null) throw new Error('missing action');
        await repository.save(action.markApplied());
      },
    };
  });

  describeAgentUsageRepositoryContract(async () => {
    await reset();
    const repository = new PrismaAgentUsageRepository(prisma);
    return {
      consume: (which, day, limit) => repository.consume(GRANTS[which], day, limit),
      reserve: (which, day, limit) => repository.reserve(GRANTS[which], day, limit),
      settle: (which, day) => repository.settle(GRANTS[which], day),
      usedOn: (which, day) => repository.usedOn(GRANTS[which], day),
      release: (which, day) => repository.release(GRANTS[which], day),
    };
  });

  describe('a grant whose project was deleted', () => {
    const later = new Date('2026-12-05T10:00:00Z');

    it('keeps its other projects, or ends with no projects, when the project was taken out first', async () => {
      await reset();
      const repository = new PrismaAgentGrantRepository(prisma);
      await repository.markProjectRemoved(null, PROJECTS.first, 'OWNER_DISCONNECTED', later);
      await new PrismaProjectRepository(prisma).delete(PROJECTS.first);
      const kept = await repository.findById(GRANTS.first);
      expect(kept?.state).toBe('ACTIVE');
      expect(kept?.projects.map((row) => row.projectId.value)).toEqual([PROJECTS.second.value]);
      expect(await repository.findById(GRANTS.second)).toMatchObject({ state: 'REVOKED', revokedReason: 'NO_PROJECTS', projects: [] });
      expect(await repository.listForUser(USERS.alice)).toHaveLength(2);
    });

    it('reads as revoked when the deletion took its last project from underneath it', async () => {
      await reset();
      const repository = new PrismaAgentGrantRepository(prisma);
      await new PrismaProjectRepository(prisma).delete(PROJECTS.first);
      expect(await repository.findById(GRANTS.second)).toMatchObject({ state: 'REVOKED', revokedReason: 'NO_PROJECTS', projects: [] });
      const listed = await repository.listForUser(USERS.alice);
      expect(listed.map((stored) => stored.state).toSorted((a, b) => a.localeCompare(b))).toEqual(['ACTIVE', 'REVOKED']);
      expect(sortedIds(await repository.listForClient(CLIENT))).toEqual([GRANTS.first.value]);
      const live = listed.filter((stored) => stored.state === 'ACTIVE');
      const revoked = await repository.revokeListedForUser(USERS.alice, live, 'REVOKE_ALL', later);
      expect(revoked === null ? null : sortedIds(revoked)).toEqual([GRANTS.first.value]);
    });
  });

  describe('a grant paused before its pause time was stored', () => {
    const yesterday = new Date('2026-12-04T23:00:00Z');
    const midnight = new Date('2026-12-05T00:00:00Z');
    const today = new Date('2026-12-05T08:00:00Z');

    it('loads as paused at its last change, and the sweep resumes it once that day is over', async () => {
      await reset();
      const repository = new PrismaAgentGrantRepository(prisma);
      await prisma.agentGrant.update({
        where: { id: GRANTS.first.value },
        data: { state: 'PAUSED', pauseReason: 'QUOTA', pausedAt: null, updatedAt: yesterday },
      });
      await prisma.agentGrant.update({
        where: { id: GRANTS.second.value },
        data: { state: 'PAUSED', pauseReason: 'QUOTA', pausedAt: null, updatedAt: today },
      });
      expect(await repository.findById(GRANTS.first)).toMatchObject({ state: 'PAUSED', pauseReason: 'QUOTA', pausedAt: yesterday });
      const resumed = await repository.resumeQuotaPausedBefore(midnight, today);
      expect(resumed.map((stored) => stored.id.value)).toEqual([GRANTS.first.value]);
      expect(await repository.findById(GRANTS.first)).toMatchObject({ state: 'ACTIVE', pauseReason: null, pausedAt: null });
      expect(await repository.findById(GRANTS.second)).toMatchObject({ state: 'PAUSED', pausedAt: today });
    });
  });

  it('keeps a pending action’s payload exactly as stored', async () => {
    await reset();
    const repository = new PrismaPendingActionRepository(prisma);
    const payload = { edits: [{ from: 1, to: 4, text: 'x' }], target: 'docs/b.adoc', overwrite: false, note: null };
    const action = PendingAction.create({
      id: PendingActionId.create(randomUUID()),
      projectId: PROJECTS.first,
      grantId: GRANTS.first,
      requestedById: USERS.bob,
      kind: 'MOVE',
      payload,
      effects: ['Moves docs/a.adoc to docs/b.adoc'],
      state: 'PENDING',
      decidedById: null,
      decidedAt: null,
      failureReason: null,
      expiresAt: new Date('2026-12-02T10:00:00Z'),
      createdAt: new Date('2026-12-01T10:00:00Z'),
    });
    await repository.save(action);
    const stored = await repository.findById(PROJECTS.first, action.id);
    expect(stored?.payload).toEqual(payload);
    expect(stored?.requestedById?.equals(USERS.bob)).toBe(true);
  });
});

/** An audit entry of an edit that ended in a certain way. */
const editEntry = (outcome: string, at?: Date): AuditLog =>
  new AuditLog(AuditLogId.create(randomUUID()), USERS.alice, PROJECTS.first, 'agent.edited', 'FileNode', 'f1', at, { outcome });

describeAgentEditIntentRepositoryContract(async () => {
  await reset();
  await prisma.auditLog.deleteMany();
  await prisma.agentEditIntent.deleteMany();
  const auditLog = new PrismaAuditLogRepository(prisma);
  const repository = new PrismaAgentEditIntentRepository(prisma);
  return {
    async begin(startedAt) {
      const kept = editEntry('unknown', startedAt);
      await repository.begin(kept);
      return kept.id.value;
    },
    settle: (id, outcome) => repository.settle(AuditLogId.create(id), outcome === null ? null : editEntry(outcome)),
    recordAbandoned: (startedBefore) => repository.recordAbandoned(startedBefore),
    async recorded() {
      const entries = await auditLog.findAll();
      return entries
        .map(({ id, metadata, timestamp }) => ({ id: id.value, outcome: String(metadata.outcome), timestamp }))
        .toSorted((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
    },
  };
});

describeAgentChangeMarkerRepositoryContract(async () => {
  await reset();
  const repository = new PrismaAgentChangeMarkerRepository(prisma);
  const rootOf = async (projectId: ProjectId): Promise<FileNodeId> => {
    const root = createTestFileNode(projectId, { name: 'root', type: FileNodeType.create('folder'), path: FilePath.create('/') });
    await new PrismaFileNodeRepository(prisma).save(root);
    return root.id;
  };
  const documentIn = async (projectId: ProjectId, parentId: FileNodeId, name: string): Promise<DocumentId> => {
    const file = createTestFileNode(projectId, { name, parentId, path: FilePath.create(`/${name}`) });
    const document = createTestDocument(file.id);
    await new PrismaFileNodeRepository(prisma).save(file);
    await new PrismaDocumentRepository(prisma).save(document);
    return document.id;
  };
  const root = await rootOf(PROJECTS.first);
  const documents = {
    first: await documentIn(PROJECTS.first, root, 'one.adoc'),
    second: await documentIn(PROJECTS.first, root, 'two.adoc'),
    elsewhere: await documentIn(PROJECTS.second, await rootOf(PROJECTS.second), 'three.adoc'),
  };
  return {
    save: (name, marks, by = 'first') =>
      repository.saveAll(
        marks.map(({ agentName, anchor, appliedAt }) =>
          AgentChangeMarker.create({
            id: AgentChangeMarkerId.create(randomUUID()),
            documentId: documents[name],
            anchorRelPos: new Uint8Array(anchor),
            grantId: GRANTS[by],
            agentName,
            userId: USERS.alice,
            appliedAt,
          }),
        ),
      ),
    list: async (name, limit) => {
      const found = await repository.listForDocument(documents[name], limit);
      return found.map((marker) => ({ agentName: marker.agentName, anchor: [...marker.anchorRelPos], appliedAt: marker.appliedAt }));
    },
    lastChanges: async (since) => {
      const found = await repository.listLastChanges(PROJECTS.first, since);
      return Object.fromEntries(found.map(({ grantId, appliedAt }) => [grantId.equals(GRANTS.first) ? 'first' : 'second', appliedAt]));
    },
    expireBefore: (cutoff) => repository.expireBefore(cutoff),
  };
});

describeAgentEditSessionRepositoryContract(async () => {
  await reset();
  await prisma.agentGrant.update({ where: { id: GRANTS.second.value }, data: { userId: USERS.bob.value } });
  return agentEditSessionDriver(domain, new SessionsAcrossInstances(prisma), {
    grants: { first: GRANTS.first.value, second: GRANTS.second.value },
    users: { first: USERS.alice.value, second: USERS.bob.value },
    projects: { first: PROJECTS.first.value, second: PROJECTS.second.value },
    client: CLIENT.value,
  });
});

describe('a serializable transaction that ends in a deadlock', () => {
  it('runs again and succeeds, as after any other conflict', async () => {
    await reset();
    const attempts = { first: 0, second: 0 };
    let arrived = 0;
    const bothHoldTheirs = Promise.withResolvers<void>();
    const rename = (own: UserId, other: UserId, name: keyof typeof attempts) =>
      serializable(prisma, async (transaction) => {
        attempts[name] += 1;
        await transaction.user.update({ where: { id: own.value }, data: { displayName: name } });
        arrived += 1;
        if (arrived === 2) bothHoldTheirs.resolve();
        await bothHoldTheirs.promise;
        await transaction.user.update({ where: { id: other.value }, data: { displayName: name } });
        return name;
      });

    const done = await Promise.all([rename(USERS.alice, USERS.bob, 'first'), rename(USERS.bob, USERS.alice, 'second')]);

    expect(done).toEqual(['first', 'second']);
    expect(attempts.first + attempts.second).toBeGreaterThan(2);
  });
});
