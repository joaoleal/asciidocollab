import { randomUUID } from 'node:crypto';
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
  FileNodeId,
  DocumentId,
  PendingAction,
  PendingActionId,
  ProjectAgentPolicy,
  ProjectId,
  Timestamps,
  UserId,
} from '../../../src';
import type { AgentClientData } from '../../../src';
import { InMemoryAgentChangeMarkerRepository } from './in-memory-agent-change-marker.repository';
import { InMemoryAgentClientRepository } from './in-memory-agent-client.repository';
import { InMemoryAgentGrantRepository } from './in-memory-agent-grant.repository';
import { InMemoryAgentUsageRepository } from './in-memory-agent-usage.repository';
import { InMemoryPendingActionRepository } from './in-memory-pending-action.repository';
import { InMemoryProjectAgentPolicyRepository } from './in-memory-project-agent-policy.repository';
import { describeAgentEditIntentRepositoryContract } from './agent-edit-intent-repository.contract';
import { InMemoryAgentEditIntentRepository } from './in-memory-agent-edit-intent.repository';
import { InMemoryAuditLogRepository } from '../admin/in-memory-audit-log.repository';
import { describeAgentChangeMarkerRepositoryContract } from './agent-change-marker-repository.contract';
import { describeAgentClientRepositoryContract } from './agent-client-repository.contract';
import type { ClientSnapshot, PageSnapshot } from './agent-client-repository.contract';
import { describeAgentGrantRepositoryContract } from './agent-grant-repository.contract';
import type { GrantContractProject, GrantContractUser, GrantSnapshot } from './agent-grant-repository.contract';
import { describeAgentUsageRepositoryContract } from './agent-usage-repository.contract';
import { describePendingActionRepositoryContract } from './pending-action-repository.contract';
import type { PendingInput } from './pending-action-repository.contract';
import { describeProjectAgentPolicyRepositoryContract } from './project-agent-policy-repository.contract';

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

/**
 * Names the contract project a project id stands for.
 *
 * @param projectId - A project id from `PROJECTS`.
 * @returns The contract's name for it.
 */
function projectName(projectId: ProjectId): GrantContractProject {
  const entry = Object.entries(PROJECTS).find(([, id]) => id.equals(projectId));
  if (entry === undefined) throw new Error(`Unknown project ${projectId.value}`);
  const [name] = entry;
  if (name !== 'first' && name !== 'second' && name !== 'third') throw new Error(`Unknown project name ${name}`);
  return name;
}

/**
 * Snapshots a client for the contract.
 *
 * @param client - The stored client, or null.
 * @returns Its fields in contract form.
 */
function clientSnapshot(client: AgentClient | null): ClientSnapshot | null {
  if (client === null) return null;
  return {
    id: client.id.value,
    clientId: client.clientId,
    name: client.name,
    state: client.state,
    redirectUris: client.redirectUris,
    grantTypes: client.grantTypes,
    secretHash: client.secretHash,
    createdVia: client.createdVia,
    createdAt: client.createdAt,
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
 * @param grant - The stored grant, or null.
 * @returns Its fields in contract form.
 */
function grantSnapshot(grant: AgentGrant | null): GrantSnapshot | null {
  if (grant === null) return null;
  return {
    state: grant.state,
    pauseReason: grant.pauseReason,
    revokedReason: grant.revokedReason,
    scopes: grant.scopes,
    pathPatterns: grant.pathPatterns.map((pattern) => pattern.value),
    allowRequestsFromEditors: grant.allowRequestsFromEditors,
    expiresAt: grant.expiresAt,
    lastUsedAt: grant.lastUsedAt,
    createdAt: grant.createdAt,
    quotas: { ...grant.quotas },
    projects: grant.projects.map((row) => ({ project: projectName(row.projectId), removedReason: row.removedReason })),
  };
}

const ids = (grants: AgentGrant[]): string[] => grants.map((grant) => grant.id.value).toSorted((a, b) => a.localeCompare(b));
const clientIds = (clients: AgentClient[]): string[] => clients.map((client) => client.clientId);
const stateOf = (action: PendingAction | null): string | null => action?.state ?? null;
const idsInOrder = (items: ReadonlyArray<{ id: { value: string } }>): string[] => items.map((item) => item.id.value);

describeAgentClientRepositoryContract(async () => {
  const repository = new InMemoryAgentClientRepository();
  return {
    async register(input) {
      const client = AgentClient.create(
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
      await repository.save(client);
      return client.id.value;
    },
    async approve(id, at) {
      const client = await repository.findById(AgentClientId.create(id));
      if (client === null) throw new Error('missing client');
      await repository.save(client.approve(at));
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
      Promise.all(names.map((name) => repository.add(pageClient(address, { name, state: 'APPROVED', createdVia: 'PRECONFIGURED', redirectUris: ['http://127.0.0.1/cb'] })))),
    request: (requests, limits) =>
      Promise.all(requests.map(({ address, user }) => repository.addRequest(pageClient(address, { requestedByUserId: USERS[user] }), limits))),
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
  const repository = new InMemoryAgentGrantRepository();
  const load = async (id: string): Promise<AgentGrant> => {
    const grant = await repository.findById(AgentGrantId.create(id));
    if (grant === null) throw new Error('missing grant');
    return grant;
  };
  return {
    async issue(input) {
      const grant = AgentGrant.create(
        {
          id: AgentGrantId.create(randomUUID()),
          userId: USERS[input.user],
          agentClientId: input.client === 'other' ? POLICY_CLIENTS.a : CLIENT,
          scopes: ['files:read', 'review:write'],
          pathPatterns: ['docs/**'],
          allowRequestsFromEditors: true,
          expiresAt: input.expiresAt,
          lastUsedAt: input.lastUsedAt,
          state: 'ACTIVE',
          pauseReason: null,
          pausedAt: null,
          revokedReason: null,
          quotas: { editsPerDay: 10, openSuggestionsPerProject: 20, suggestionsPerProposal: 30 },
          projects: input.projects.map((project) => ({ projectId: PROJECTS[project], removedAt: null, removedReason: null })),
        },
        new Timestamps(input.createdAt, input.createdAt),
      );
      await repository.save(grant);
      return grant.id.value;
    },
    async change(id, change, at) {
      const grant = await load(id);
      if (change === 'pause') await repository.save(grant.pause('USER', at));
      if (change === 'use') await repository.save(grant.recordUse(at));
      if (change === 'narrow') await repository.save(grant.changeAccess({ projectIds: grant.liveProjectIds().slice(0, 1) }, at));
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
      const grant = await load(id);
      await repository.save(grant.pause('QUOTA', at));
    },
    resumeQuotaPausedBefore: async (before, at) => ids(await repository.resumeQuotaPausedBefore(before, at)),
    listForClient: async (key) => ids(await repository.listForClient(key === 'other' ? POLICY_CLIENTS.a : CLIENT)),
    find: async (id) => grantSnapshot(await repository.findById(AgentGrantId.create(id))),
    listForUser: async (user) => idsInOrder(await repository.listForUser(USERS[user])),
    findActiveForProject: async (project) => ids(await repository.findActiveForProject(PROJECTS[project])),
    listLiveForProject: async (project) => idsInOrder(await repository.listLiveForProject(PROJECTS[project])),
    revokeAllForUser: async (user, at) => ids(await repository.revokeAllForUser(USERS[user], 'PASSWORD_CHANGED', at)),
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
      return revoked === null ? null : ids(revoked);
    },
    markProjectRemoved: async (user, project, at) =>
      ids(await repository.markProjectRemoved(user === null ? null : USERS[user], PROJECTS[project], 'MEMBER_REMOVED', at)),
    expireBefore: async (at) => ids(await repository.expireBefore(at)),
    idleBefore: async (before, at) => ids(await repository.idleBefore(before, at)),
  };
});

describeProjectAgentPolicyRepositoryContract(async () => {
  const repository = new InMemoryProjectAgentPolicyRepository();
  return {
    async save(project, policy) {
      await repository.save(
        ProjectAgentPolicy.create({
          ...policy,
          projectId: PROJECTS[project],
          allowedClientIds: policy.allowedClients?.map((key) => (key === 'a' ? POLICY_CLIENTS.a : POLICY_CLIENTS.b)) ?? null,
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

/** Builds the action the contract asks for. */
const actionOf = (input: PendingInput) =>
  PendingAction.create({
    id: PendingActionId.create(randomUUID()),
    projectId: PROJECTS[input.project],
    grantId: GRANTS[input.agent ?? 'first'],
    requestedById: null,
    kind: 'DELETE',
    payload: input.names === undefined ? { fileNodeId: '550e8400-e29b-41d4-a716-446655440061' } : { ...input.names },
    effects: [input.effect ?? 'Deletes docs/a.adoc'],
    state: 'PENDING',
    decidedById: null,
    decidedAt: null,
    failureReason: null,
    expiresAt: input.expiresAt,
    createdAt: input.createdAt,
  });

describePendingActionRepositoryContract(async () => {
  const repository = new InMemoryPendingActionRepository();
  return {
    async createPending(input) {
      const action = actionOf(input);
      await repository.save(action);
      return action.id.value;
    },
    async createWithin(input, openLimit, byteLimit = 1_000_000) {
      const action = actionOf(input);
      return (await repository.create(action, { count: openLimit, bytes: byteLimit })) ? action.id.value : null;
    },
    failUnsettled: async (approvedBefore, reason) => idsInOrder(await repository.failUnsettled(approvedBefore, reason)),
    async claim(name, id, state, at) {
      const decided = await repository.claimForDecision(PROJECTS[name], PendingActionId.create(id), {
        state,
        by: USERS.alice,
        at,
      });
      return decided?.state ?? null;
    },
    cancelForProject: async (name) =>
      idsInOrder(await repository.cancelPendingForProject(PROJECTS[name])),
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
  const repository = new InMemoryAgentUsageRepository();
  return {
    consume: (grant, day, limit) => repository.consume(GRANTS[grant], day, limit),
    reserve: (grant, day, limit) => repository.reserve(GRANTS[grant], day, limit),
    settle: (grant, day) => repository.settle(GRANTS[grant], day),
    usedOn: (grant, day) => repository.usedOn(GRANTS[grant], day),
    release: (grant, day) => repository.release(GRANTS[grant], day),
  };
});

/** An audit entry of an edit that ended in a certain way. */
const editEntry = (outcome: string, at?: Date): AuditLog =>
  new AuditLog(AuditLogId.create(randomUUID()), USERS.alice, PROJECTS.first, 'agent.edited', 'FileNode', 'f1', at, { outcome });

describeAgentEditIntentRepositoryContract(async () => {
  const auditLog = new InMemoryAuditLogRepository();
  const repository = new InMemoryAgentEditIntentRepository(auditLog);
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
  const documents = { first: DocumentId.create(randomUUID()), second: DocumentId.create(randomUUID()), elsewhere: DocumentId.create(randomUUID()) };
  const repository = new InMemoryAgentChangeMarkerRepository((id) => (id.equals(documents.elsewhere) ? PROJECTS.second : PROJECTS.first));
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
