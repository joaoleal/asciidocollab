import {
  AgentAuthorizer,
  AgentClient,
  AgentClientId,
  AgentGrant,
  AgentGrantId,
  GitProvider,
  GitRepository,
  GitRepositoryId,
  InstanceAgentSettings,
  ProjectAgentPolicy,
  ProjectId,
  ProjectMember,
  Role,
  Timestamps,
  UserId,
} from '../../src';
import type {
  AgentAuthorization,
  AgentGrantData,
  AgentInstanceDefaults,
  ProjectAgentPolicyChange,
} from '../../src';
import type { AgentCapability, AgentInstanceMode } from '@asciidocollab/primitives';
import { InMemoryAgentClientRepository } from '../ports/agent/in-memory-agent-client.repository';
import { InMemoryAgentGrantRepository } from '../ports/agent/in-memory-agent-grant.repository';
import { InMemoryProjectAgentPolicyRepository } from '../ports/agent/in-memory-project-agent-policy.repository';
import { InMemoryAuditLogRepository } from '../ports/admin/in-memory-audit-log.repository';
import { InMemorySystemSettingRepository } from '../ports/admin/in-memory-system-setting.repository';
import { InMemoryGitRepositoryRepository } from '../ports/project/in-memory-git-repository.repository';
import { InMemoryProjectMemberRepository } from '../ports/project/in-memory-project-member.repository';
import { InMemoryClock } from '../ports/time/in-memory-clock';

const NOW = new Date('2026-12-10T10:00:00Z');
const GRANTED = new Date('2026-12-01T10:00:00Z');
const USER = UserId.create('550e8400-e29b-41d4-a716-446655440001');
const OWNER = UserId.create('550e8400-e29b-41d4-a716-446655440002');
const PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440011');
const OTHER_PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440012');
const CLIENT = AgentClientId.create('550e8400-e29b-41d4-a716-446655440021');
const OTHER_CLIENT = AgentClientId.create('550e8400-e29b-41d4-a716-446655440022');
const GRANT = AgentGrantId.create('550e8400-e29b-41d4-a716-446655440031');
const ALL_SCOPES = [
  'projects:read',
  'files:read',
  'review:read',
  'review:write',
  'files:write',
  'files:create',
  'files:delete',
  'git:read',
  'git:commit',
];
const DEFAULTS: AgentInstanceDefaults = {
  readMaxBytes: 1_048_576,
  batchMaxChanges: 100,
  batchMaxBytes: 262_144,
  searchMaxResults: 200,
  editsPerDay: 2000,
  openSuggestionsPerProject: 500,
  suggestionsPerProposal: 200,
  maxGrantLifetimeDays: 90,
  idleRevokeDays: 30,
  deletionThresholdPercent: 20,
  deletionThresholdChars: 2000,
};
const ALLOW_EVERYTHING: ProjectAgentPolicyChange = {
  mode: 'ALLOWED',
  allowDirectEdits: true,
  allowNewFiles: true,
  allowGitCommits: true,
  allowPushRequests: true,
  deleteMove: 'WITHOUT_APPROVAL',
};

interface World {
  authorizer: AgentAuthorizer;
  grants: InMemoryAgentGrantRepository;
  clients: InMemoryAgentClientRepository;
  members: InMemoryProjectMemberRepository;
  policies: InMemoryProjectAgentPolicyRepository;
  gitRepositories: InMemoryGitRepositoryRepository;
  settings: InstanceAgentSettings;
  audit: InMemoryAuditLogRepository;
}

interface Setup {
  grant?: Partial<AgentGrantData>;
  clientState?: string;
  role?: string | null;
  policy?: ProjectAgentPolicyChange | null;
  git?: boolean;
  mode?: AgentInstanceMode;
}

async function world(setup: Setup = {}): Promise<World> {
  const grants = new InMemoryAgentGrantRepository();
  const clients = new InMemoryAgentClientRepository();
  const members = new InMemoryProjectMemberRepository();
  const policies = new InMemoryProjectAgentPolicyRepository();
  const gitRepositories = new InMemoryGitRepositoryRepository();
  const settings = new InstanceAgentSettings(new InMemorySystemSettingRepository(), DEFAULTS);
  const audit = new InMemoryAuditLogRepository();
  await grants.save(
    AgentGrant.create(
      {
        id: GRANT,
        userId: USER,
        agentClientId: CLIENT,
        scopes: ALL_SCOPES,
        pathPatterns: [],
        allowRequestsFromEditors: false,
        expiresAt: new Date('2027-01-01T00:00:00Z'),
        lastUsedAt: GRANTED,
        state: 'ACTIVE',
        pauseReason: null,
        pausedAt: null,
        revokedReason: null,
        quotas: { editsPerDay: 10, openSuggestionsPerProject: 10, suggestionsPerProposal: 10 },
        projects: [{ projectId: PROJECT, removedAt: null, removedReason: null }],
        ...setup.grant,
      },
      new Timestamps(GRANTED, GRANTED),
    ),
  );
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
        state: setup.clientState ?? 'APPROVED',
        createdVia: 'ADMIN',
      },
      new Timestamps(GRANTED, GRANTED),
    ),
  );
  const role = setup.role === undefined ? 'owner' : setup.role;
  if (role !== null) await members.addMember(new ProjectMember(PROJECT, USER, Role.create(role)));
  const policy = setup.policy === undefined ? ALLOW_EVERYTHING : setup.policy;
  if (policy !== null) {
    await policies.save(
      ProjectAgentPolicy.defaultFor(PROJECT, DEFAULTS).change(policy, { gitConnected: true, by: OWNER, at: GRANTED }),
    );
  }
  if (setup.git ?? true) {
    await gitRepositories.save(
      new GitRepository(
        GitRepositoryId.create('550e8400-e29b-41d4-a716-446655440041'),
        PROJECT,
        GitProvider.create('github'),
        'https://github.com/example/book',
        'cred-1',
      ),
    );
  }
  await settings.setMode(setup.mode ?? 'on');
  const authorizer = new AgentAuthorizer({
    grants,
    clients,
    members,
    policies,
    gitRepositories,
    settings,
    auditLog: audit,
    clock: new InMemoryClock(NOW),
  });
  return { authorizer, grants, clients, members, policies, gitRepositories, settings, audit };
}

function refusalOf(decision: AgentAuthorization): string | null {
  return decision.allowed ? null : decision.refusal.reason;
}

async function evaluate(
  setup: Setup,
  capability: AgentCapability,
  paths: readonly string[] = [],
  projectId: ProjectId = PROJECT,
): Promise<{ decision: AgentAuthorization; world: World }> {
  const w = await world(setup);
  const decision = await w.authorizer.evaluate({ grantId: GRANT }, projectId, capability, paths);
  return { decision, world: w };
}

async function refusal(
  setup: Setup,
  capability: AgentCapability,
  paths: readonly string[] = [],
  projectId: ProjectId = PROJECT,
): Promise<string | null> {
  const { decision } = await evaluate(setup, capability, paths, projectId);
  return refusalOf(decision);
}

async function allowed(setup: Setup, capability: AgentCapability, paths: readonly string[] = []): Promise<boolean> {
  const { decision } = await evaluate(setup, capability, paths);
  return decision.allowed;
}

async function effective(setup: Setup): Promise<string[]> {
  const { decision, world: w } = await evaluate(setup, 'read');
  if (!decision.allowed) throw new Error('expected an allowed read');
  return w.authorizer.effectiveCapabilities(decision, PROJECT);
}

describe('AgentAuthorizer', () => {
  it('allows what every layer allows, without approval', async () => {
    const { decision } = await evaluate({}, 'edit', ['docs/a.adoc']);
    expect(decision.allowed).toBe(true);
    if (decision.allowed) {
      expect(decision.needsApproval).toBe(false);
      expect(decision.role).toBe('owner');
      expect(decision.grant.id.equals(GRANT)).toBe(true);
    }
  });

  describe('the grant', () => {
    it.each([
      ['paused', { state: 'PAUSED', pauseReason: 'USER', pausedAt: new Date(0) }],
      ['revoked', { state: 'REVOKED', revokedReason: 'USER' }],
      ['expired', { expiresAt: NOW }],
    ])('refuses a %s grant as grant_state', async (_case, grant) => {
      expect(await refusal({ grant }, 'read')).toBe('grant_state');
    });

    it('refuses an unknown grant as grant_state', async () => {
      const w = await world();
      const decision = await w.authorizer.evaluate(
        { grantId: AgentGrantId.create('550e8400-e29b-41d4-a716-446655449999') },
        PROJECT,
        'read',
        [],
      );
      expect(refusalOf(decision)).toBe('grant_state');
    });

    it('answers a project outside the grant as not found', async () => {
      const { decision } = await evaluate({}, 'read', [], OTHER_PROJECT);
      expect(refusalOf(decision)).toBe('not_in_grant');
      if (!decision.allowed) expect(decision.refusal.isNotInGrant()).toBe(true);
    });

    it('answers a project removed from the grant as not found', async () => {
      const grant = {
        projects: [
          { projectId: PROJECT, removedAt: GRANTED, removedReason: 'MEMBER_REMOVED' },
          { projectId: OTHER_PROJECT, removedAt: null, removedReason: null },
        ],
      };
      expect(await refusal({ grant }, 'read')).toBe('not_in_grant');
    });

    it('answers a path outside the grant’s patterns as not found, checking every path', async () => {
      const grant = { pathPatterns: ['docs/**'] };
      expect(await allowed({ grant }, 'delete_move', ['docs/a.adoc', 'docs/b.adoc'])).toBe(true);
      expect(await refusal({ grant }, 'delete_move', ['docs/a.adoc', 'secret/b.adoc'])).toBe(
        'not_in_grant',
      );
      expect(await refusal({}, 'read', ['../outside.adoc'])).toBe('not_in_grant');
    });

    it('gives a refused operation the same reason on a hidden path as on no path at all', async () => {
      const patterns = { pathPatterns: ['docs/**'] };
      const refused: [Setup, AgentCapability, string][] = [
        [{ grant: { ...patterns, scopes: ['projects:read'] } }, 'edit', 'scope'],
        [{ grant: patterns, role: 'viewer' }, 'edit', 'role'],
        [{ grant: patterns, policy: { mode: 'DISABLED' } }, 'read', 'project_policy'],
        [{ grant: patterns, policy: { ...ALLOW_EVERYTHING, allowedClientIds: [OTHER_CLIENT] } }, 'read', 'client_not_allowed'],
      ];
      for (const [setup, capability, reason] of refused) {
        expect(await refusal(setup, capability, ['secret/a.adoc'])).toBe(reason);
        expect(await refusal(setup, capability, [])).toBe(reason);
      }
    });

    it('refuses a capability no granted scope carries as scope', async () => {
      const grant = { scopes: ['projects:read', 'files:read'] };
      expect(await refusal({ grant }, 'edit')).toBe('scope');
      expect(await allowed({ grant }, 'read')).toBe(true);
    });

    it('requires the exact scope a read names', async () => {
      const w = await world({ grant: { scopes: ['projects:read', 'review:read'] } });
      const files = await w.authorizer.evaluate({ grantId: GRANT }, PROJECT, 'read', [], { scope: 'files:read' });
      expect(refusalOf(files)).toBe('scope');
      const review = await w.authorizer.evaluate({ grantId: GRANT }, PROJECT, 'read', [], { scope: 'review:read' });
      expect(review.allowed).toBe(true);
    });
  });

  describe('the client', () => {
    it.each(['SUSPENDED', 'REMOVED', 'PENDING'])('refuses a %s client as client_not_allowed', async (clientState) => {
      expect(await refusal({ clientState }, 'read')).toBe('client_not_allowed');
    });

    it('refuses a client the project does not list', async () => {
      const policy = { ...ALLOW_EVERYTHING, allowedClientIds: [OTHER_CLIENT] };
      expect(await refusal({ policy }, 'read')).toBe('client_not_allowed');
    });
  });

  describe('the user’s current role', () => {
    it('answers a user no longer in the project as not found', async () => {
      expect(await refusal({ role: null }, 'read')).toBe('not_in_grant');
    });

    it('lets a viewer read but not write or read git', async () => {
      expect(await allowed({ role: 'viewer' }, 'read')).toBe(true);
      expect(await refusal({ role: 'viewer' }, 'edit')).toBe('role');
      expect(await refusal({ role: 'viewer' }, 'review.write')).toBe('role');
      expect(await refusal({ role: 'viewer' }, 'git.read')).toBe('role');
    });

    it('lets an editor write', async () => {
      expect(await allowed({ role: 'editor' }, 'edit')).toBe(true);
    });
  });

  describe('the project policy', () => {
    it('reads a project with no stored policy as disabled', async () => {
      expect(await refusal({ policy: null }, 'read')).toBe('project_policy');
    });

    it('refuses everything while disabled', async () => {
      expect(await refusal({ policy: { mode: 'DISABLED' } }, 'read')).toBe('project_policy');
    });

    it('allows only reading and review activity while suggest-only', async () => {
      const policy = { ...ALLOW_EVERYTHING, mode: 'SUGGEST_ONLY' };
      for (const capability of ['read', 'review.write', 'git.read'] as const) {
        expect(await allowed({ policy }, capability)).toBe(true);
      }
      for (const capability of ['edit', 'create', 'delete_move', 'git.commit', 'git.push_request'] as const) {
        expect(await refusal({ policy }, capability)).toBe('project_policy');
      }
    });

    it.each([
      ['edit', { allowDirectEdits: false }],
      ['create', { allowNewFiles: false }],
      ['git.commit', { allowGitCommits: false }],
      ['git.push_request', { allowPushRequests: false }],
      ['delete_move', { deleteMove: 'NEVER' }],
    ] as const)('refuses %s when its switch is off as project_switch', async (capability, change) => {
      const policy = { ...ALLOW_EVERYTHING, ...change };
      expect(await refusal({ policy }, capability)).toBe('project_switch');
    });

    it('needs approval for deletes and moves with approval, and for every push request', async () => {
      const withApproval = await evaluate({ policy: { ...ALLOW_EVERYTHING, deleteMove: 'WITH_APPROVAL' } }, 'delete_move');
      expect(withApproval.decision.allowed && withApproval.decision.needsApproval).toBe(true);
      const push = await evaluate({}, 'git.push_request');
      expect(push.decision.allowed && push.decision.needsApproval).toBe(true);
    });

    it('treats direct edits as off and deletes as needing approval once the git repository is gone', async () => {
      expect(await refusal({ git: false }, 'edit')).toBe('project_switch');
      const deletion = await evaluate({ git: false }, 'delete_move');
      expect(deletion.decision.allowed && deletion.decision.needsApproval).toBe(true);
    });
  });

  describe('the instance setting', () => {
    it('refuses everything while agents are off', async () => {
      expect(await refusal({ mode: 'off' }, 'read')).toBe('instance_setting');
    });

    it('turns writes, creations, deletes, moves and commits into requests for approval', async () => {
      for (const capability of ['edit', 'create', 'delete_move', 'git.commit'] as const) {
        const { decision } = await evaluate({ mode: 'approval_required' }, capability);
        expect(decision.allowed && decision.needsApproval).toBe(true);
      }
      const read = await evaluate({ mode: 'approval_required' }, 'read');
      expect(read.decision.allowed && !read.decision.needsApproval).toBe(true);
    });
  });

  it('never lets global administrator rights stand in for project membership', async () => {
    expect(await refusal({ role: null }, 'read')).toBe('not_in_grant');
  });

  it('records every refusal as an authorization denial with its reason', async () => {
    const { world: w } = await evaluate({ role: 'viewer' }, 'edit');
    const entries = await w.audit.findAll();
    expect(entries).toHaveLength(1);
    expect(entries[0]?.action).toBe('authz.denied');
    expect(entries[0]?.userId?.equals(USER)).toBe(true);
    expect(entries[0]?.metadata).toMatchObject({ reason: 'role' });
    const { world: notFound } = await evaluate({}, 'read', [], OTHER_PROJECT);
    const [denial] = await notFound.audit.findAll();
    expect(denial?.metadata).toMatchObject({ reason: 'not_in_grant' });
  });

  it('records nothing when it allows', async () => {
    const { world: w } = await evaluate({}, 'read');
    expect(await w.audit.findAll()).toEqual([]);
  });

  it('reads the role afresh on every call', async () => {
    const w = await world({ role: 'editor' });
    const before = await w.authorizer.evaluate({ grantId: GRANT }, PROJECT, 'edit', []);
    expect(before.allowed).toBe(true);
    await w.members.removeMember(PROJECT, USER);
    await w.members.addMember(new ProjectMember(PROJECT, USER, Role.create('viewer')));
    expect(refusalOf(await w.authorizer.evaluate({ grantId: GRANT }, PROJECT, 'edit', []))).toBe('role');
  });

  describe('effective capabilities', () => {
    it('lists every capability the scopes, the role and the policy all allow', async () => {
      expect(await effective({})).toEqual([
        'read',
        'review.write',
        'edit',
        'create',
        'delete_move',
        'git.read',
        'git.commit',
        'git.push_request',
      ]);
    });

    it('leaves out what the role does not reach', async () => {
      expect(await effective({ role: 'viewer' })).toEqual(['read']);
    });

    it('leaves out what the project policy refuses', async () => {
      const suggestOnly: ProjectAgentPolicyChange = { ...ALLOW_EVERYTHING, mode: 'SUGGEST_ONLY' };
      expect(await effective({ policy: suggestOnly })).toEqual(['read', 'review.write', 'git.read']);
    });

    it('leaves out what the grant has no scope for', async () => {
      expect(await effective({ grant: { scopes: ['projects:read', 'files:read'] } })).toEqual(['read']);
    });

    it('records nothing', async () => {
      const { decision, world: w } = await evaluate({}, 'read');
      if (!decision.allowed) throw new Error('expected an allowed read');
      const recorded = await w.audit.findAll();
      const before = recorded.length;
      await w.authorizer.effectiveCapabilities(decision, PROJECT);
      expect(await w.audit.findAll()).toHaveLength(before);
    });

    it('is empty once the instance turns agents off', async () => {
      const { decision, world: w } = await evaluate({}, 'read');
      if (!decision.allowed) throw new Error('expected an allowed read');
      await w.settings.setMode('off');
      expect(await w.authorizer.effectiveCapabilities(decision, PROJECT)).toEqual([]);
    });
  });
});
