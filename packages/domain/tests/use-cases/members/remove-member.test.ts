import { InMemoryProjectEventPublisher } from '../../ports/events/in-memory-project-event-publisher';
import { agentRevocationWorld } from '../../services/agent-revocation-world';
import { RemoveMemberUseCase } from '../../../src/use-cases/members/remove-member';
import { InMemoryProjectMemberRepository } from '../../ports/project/in-memory-project-member.repository';
import { InMemoryAuditLogRepository } from '../../ports/admin/in-memory-audit-log.repository';
import { InMemoryProjectRepository } from '../../ports/project/in-memory-project.repository';
import { Project } from '../../../src/entities/project';
import { ProjectMember } from '../../../src/entities/project-member';
import { UserId } from '../../../src/value-objects/ids/user-id';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { ProjectName } from '../../../src/value-objects/project/project-name';
import { Role } from '../../../src/value-objects/identity/role';
import { CannotRemoveLastOwnerError } from '../../../src/errors/members/cannot-remove-last-owner';
import { PermissionDeniedError } from '../../../src/errors/common/permission-denied';
import { MemberNotFoundError } from '../../../src/errors/members/member-not-found';

describe('RemoveMemberUseCase', () => {
  let projectRepo: InMemoryProjectRepository;
  let projectMemberRepo: InMemoryProjectMemberRepository;
  let auditLogRepo: InMemoryAuditLogRepository;
  let useCase: RemoveMemberUseCase;

  const ownerId = UserId.create('550e8400-e29b-41d4-a716-446655440000');
  const editorId = UserId.create('550e8400-e29b-41d4-a716-446655440001');
  const viewerId = UserId.create('550e8400-e29b-41d4-a716-446655440002');
  const secondOwnerId = UserId.create('550e8400-e29b-41d4-a716-446655440003');
  const nonMemberId = UserId.create('550e8400-e29b-41d4-a716-446655440004');
  const projectId = ProjectId.create('660e8400-e29b-41d4-a716-446655440001');
  const otherProjectId = ProjectId.create('660e8400-e29b-41d4-a716-446655440002');
  let events: InMemoryProjectEventPublisher;
  let agents: Awaited<ReturnType<typeof agentRevocationWorld>>;

  beforeEach(async () => {
    agents = await agentRevocationWorld();
    events = new InMemoryProjectEventPublisher();
    projectRepo = new InMemoryProjectRepository();
    projectMemberRepo = new InMemoryProjectMemberRepository();
    auditLogRepo = new InMemoryAuditLogRepository();
    useCase = new RemoveMemberUseCase(projectRepo, projectMemberRepo, auditLogRepo, agents.endAgentGrant, events);

    const project = new Project(
      projectId, ProjectName.create('Test Project'), null, [], null,
    );
    await projectRepo.save(project);

    await projectMemberRepo.addMember(new ProjectMember(projectId, ownerId, Role.create('owner')));
    await projectMemberRepo.addMember(new ProjectMember(projectId, editorId, Role.create('editor')));
    await projectMemberRepo.addMember(new ProjectMember(projectId, viewerId, Role.create('viewer')));
  });

  /** The actions audited against the project, in order. */
  async function auditActions(): Promise<string[]> {
    const logs = await auditLogRepo.findByProjectId(projectId);
    return logs.map((log) => log.action);
  }

  /** The projects a stored grant still covers. */
  async function liveProjectsOf(grant: { id: Parameters<typeof agents.grants.findById>[0] }): Promise<ProjectId[] | undefined> {
    const stored = await agents.grants.findById(grant.id);
    return stored?.liveProjectIds();
  }

  test('owner removes an editor - member removed, audit log created', async () => {
    const result = await useCase.execute(ownerId, projectId, editorId);
    expect(result.success).toBe(true);
    const member = await projectMemberRepo.findByCompositeKey(projectId, editorId);
    expect(member).toBeNull();
    const logs = await auditLogRepo.findByProjectId(projectId);
    expect(logs.some((l) => l.action === 'member.removed')).toBe(true);
  });

  test('tells the project its members changed, once the membership is gone, and only when it is', async () => {
    let membersWhenTold: number | undefined;
    const publish = events.publish.bind(events);
    events.publish = (id, event) => {
      void projectMemberRepo.findByProjectId(id).then((members) => (membersWhenTold = members.length));
      publish(id, event);
    };
    await useCase.execute(editorId, projectId, viewerId);
    expect(events.published).toEqual([]);
    await useCase.execute(ownerId, projectId, editorId);
    expect(events.published).toEqual([{ projectId: projectId.value, event: { type: 'members-changed' } }]);
    expect(membersWhenTold).toBe(2);
  });

  test('member.removed records request origin in audit metadata when context is provided', async () => {
    await useCase.execute(ownerId, projectId, editorId, {
      ipAddress: '203.0.113.7',
      userAgent: 'jest-agent',
    });
    const logs = await auditLogRepo.findByProjectId(projectId);
    const log = logs.find((l) => l.action === 'member.removed');
    expect(log!.metadata.origin).toEqual({ ipAddress: '203.0.113.7', userAgent: 'jest-agent' });
  });

  test('removing last owner records an authz.denied audit log with reason last_owner', async () => {
    const result = await useCase.execute(ownerId, projectId, ownerId, {
      ipAddress: '203.0.113.7',
      userAgent: 'jest-agent',
    });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(CannotRemoveLastOwnerError);
    const logs = await auditLogRepo.findByProjectId(projectId);
    const log = logs.find((l) => l.action === 'authz.denied');
    expect(log).toBeDefined();
    expect(log!.resourceType).toBe('ProjectMember');
    expect(log!.resourceId).toBe(ownerId.value);
    expect(log!.metadata.reason).toBe('last_owner');
  });

  test('takes the project out of the removed member’s grants for good and closes their agent streams there', async () => {
    const both = await agents.grant('550e8400-e29b-41d4-a716-446655440081', editorId, [projectId, otherProjectId]);
    const owners = await agents.grant('550e8400-e29b-41d4-a716-446655440082', ownerId, [projectId]);

    await useCase.execute(ownerId, projectId, editorId);

    const stored = await agents.grants.findById(both.id);
    expect(stored).toMatchObject({ state: 'ACTIVE' });
    expect(stored?.liveProjectIds()).toEqual([otherProjectId]);
    expect(stored?.projects.find((row) => row.projectId.equals(projectId))?.removedReason).toBe('MEMBER_REMOVED');
    expect(agents.closed).toEqual([{ id: `${both.id.value}:${projectId.value}`, reason: 'role' }]);
    expect(await agents.grants.findById(owners.id)).toMatchObject({ state: 'ACTIVE' });

    await projectMemberRepo.addMember(new ProjectMember(projectId, editorId, Role.create('editor')));
    const readded = await agents.grants.findById(both.id);
    expect(readded?.liveProjectIds()).toEqual([otherProjectId]);
  });

  test('revokes a grant left with no project and tells its user', async () => {
    const only = await agents.grant('550e8400-e29b-41d4-a716-446655440083', editorId, [projectId]);

    await useCase.execute(ownerId, projectId, editorId);

    expect(await agents.grants.findById(only.id)).toMatchObject({ state: 'REVOKED', revokedReason: 'NO_PROJECTS' });
    const notices = await agents.notifications.listForUser(editorId, { unreadOnly: false, limit: 10 });
    expect(notices.map((notice) => notice.kind)).toEqual(['AGENT_REVOKED']);
  });

  test('keeps the member, untold and unaudited, when their agents cannot lose the project, and a retry finishes the removal', async () => {
    const grant = await agents.grant('550e8400-e29b-41d4-a716-446655440085', editorId, [projectId, otherProjectId]);
    const markProjectRemoved = agents.grants.markProjectRemoved.bind(agents.grants);
    agents.grants.markProjectRemoved = async () => {
      throw new Error('grant store unavailable');
    };

    await expect(useCase.execute(ownerId, projectId, editorId)).rejects.toThrow('grant store unavailable');

    expect(await projectMemberRepo.findByCompositeKey(projectId, editorId)).not.toBeNull();
    expect(events.published).toEqual([]);
    expect(await auditActions()).toEqual([]);
    expect(await liveProjectsOf(grant)).toEqual([projectId, otherProjectId]);

    agents.grants.markProjectRemoved = markProjectRemoved;
    const retried = await useCase.execute(ownerId, projectId, editorId);

    expect(retried.success).toBe(true);
    expect(await projectMemberRepo.findByCompositeKey(projectId, editorId)).toBeNull();
    expect(await liveProjectsOf(grant)).toEqual([otherProjectId]);
    expect(events.published).toEqual([{ projectId: projectId.value, event: { type: 'members-changed' } }]);
    expect(await auditActions()).toEqual(['member.removed']);
  });

  test('ends the member’s agents’ hold on the project while they are still a member, then removes them', async () => {
    const grant = await agents.grant('550e8400-e29b-41d4-a716-446655440086', editorId, [projectId]);
    let memberWhenGrantsEnded: ProjectMember | null | undefined;
    const markProjectRemoved = agents.grants.markProjectRemoved.bind(agents.grants);
    agents.grants.markProjectRemoved = async (...arguments_) => {
      // The first pass, before the membership goes; the second runs after it.
      memberWhenGrantsEnded ??= await projectMemberRepo.findByCompositeKey(projectId, editorId);
      return markProjectRemoved(...arguments_);
    };

    const result = await useCase.execute(ownerId, projectId, editorId);

    expect(result.success).toBe(true);
    expect(memberWhenGrantsEnded).not.toBeNull();
    expect(await projectMemberRepo.findByCompositeKey(projectId, editorId)).toBeNull();
    expect(await agents.grants.findById(grant.id)).toMatchObject({ state: 'REVOKED', revokedReason: 'NO_PROJECTS' });
    expect(events.published).toEqual([{ projectId: projectId.value, event: { type: 'members-changed' } }]);
    expect(await auditActions()).toEqual(['member.removed']);
  });

  test('takes the project out of a grant the member approved while their agents were losing it', async () => {
    const markProjectRemoved = agents.grants.markProjectRemoved.bind(agents.grants);
    let approvedMeanwhile: { id: Parameters<typeof agents.grants.findById>[0] } | undefined;
    agents.grants.markProjectRemoved = async (...arguments_) => {
      const changed = await markProjectRemoved(...arguments_);
      // The first pass is done and the member is still one: they approve a new agent for the project.
      approvedMeanwhile ??= await agents.grant('550e8400-e29b-41d4-a716-446655440087', editorId, [projectId, otherProjectId]);
      return changed;
    };

    const result = await useCase.execute(ownerId, projectId, editorId);

    expect(result.success).toBe(true);
    expect(approvedMeanwhile).toBeDefined();
    if (approvedMeanwhile !== undefined) expect(await liveProjectsOf(approvedMeanwhile)).toEqual([otherProjectId]);
  });

  test('removes the member, announces and audits it, and logs, when the second pass over their agents fails', async () => {
    const warnings: string[] = [];
    useCase = new RemoveMemberUseCase(projectRepo, projectMemberRepo, auditLogRepo, agents.endAgentGrant, events, { warn: (message) => warnings.push(message) });
    const markProjectRemoved = agents.grants.markProjectRemoved.bind(agents.grants);
    let passes = 0;
    agents.grants.markProjectRemoved = async (...arguments_) => {
      passes += 1;
      if (passes === 2) throw new Error('grant store unavailable');
      return markProjectRemoved(...arguments_);
    };

    const result = await useCase.execute(ownerId, projectId, editorId);

    expect(result.success).toBe(true);
    expect(await projectMemberRepo.findByCompositeKey(projectId, editorId)).toBeNull();
    expect(events.published).toEqual([{ projectId: projectId.value, event: { type: 'members-changed' } }]);
    expect(await auditActions()).toEqual(['member.removed']);
    expect(warnings).toEqual([expect.stringContaining('agents')]);
  });

  test('leaves agent grants alone when the removal is refused', async () => {
    const grant = await agents.grant('550e8400-e29b-41d4-a716-446655440084', editorId, [projectId]);

    await useCase.execute(viewerId, projectId, editorId);

    expect(await agents.grants.findById(grant.id)).toMatchObject({ state: 'ACTIVE' });
  });

  test('owner removes a viewer - succeeds', async () => {
    const result = await useCase.execute(ownerId, projectId, viewerId);
    expect(result.success).toBe(true);
    const member = await projectMemberRepo.findByCompositeKey(projectId, viewerId);
    expect(member).toBeNull();
  });

  test('removing last owner returns CannotRemoveLastOwnerError', async () => {
    const result = await useCase.execute(ownerId, projectId, ownerId);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(CannotRemoveLastOwnerError);
  });

  test('owner can remove themselves when another owner exists', async () => {
    await projectMemberRepo.addMember(new ProjectMember(projectId, secondOwnerId, Role.create('owner')));
    const result = await useCase.execute(ownerId, projectId, ownerId);
    expect(result.success).toBe(true);
  });

  test('non-owner (editor) cannot remove members - returns PermissionDeniedError', async () => {
    const result = await useCase.execute(editorId, projectId, viewerId);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(PermissionDeniedError);
  });

  test('viewer cannot remove members - returns PermissionDeniedError', async () => {
    const result = await useCase.execute(viewerId, projectId, viewerId);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(PermissionDeniedError);
  });

  test('non-member cannot remove members - returns PermissionDeniedError', async () => {
    const result = await useCase.execute(nonMemberId, projectId, viewerId);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(PermissionDeniedError);
  });

  test('non-owner denial records an authz.denied audit log', async () => {
    const result = await useCase.execute(editorId, projectId, viewerId, {
      ipAddress: '203.0.113.7',
      userAgent: 'jest-agent',
    });
    expect(result.success).toBe(false);
    const logs = await auditLogRepo.findByProjectId(projectId);
    const log = logs.find((l) => l.action === 'authz.denied');
    expect(log).toBeDefined();
    expect(log!.resourceType).toBe('ProjectMember');
    expect(log!.resourceId).toBe(viewerId.value);
    expect(log!.metadata.reason).toBe('not_an_owner');
  });

  test('target not a member returns MemberNotFoundError', async () => {
    const result = await useCase.execute(ownerId, projectId, nonMemberId);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(MemberNotFoundError);
  });

  test('a failed audit write does NOT fail the operation and is logged', async () => {
    const throwingAudit = { save: jest.fn().mockRejectedValue(new Error('audit db down')) } as never;
    const logger = { warn: jest.fn() };
    useCase = new RemoveMemberUseCase(projectRepo, projectMemberRepo, throwingAudit, agents.endAgentGrant, events, logger);
    const result = await useCase.execute(ownerId, projectId, editorId);
    expect(result.success).toBe(true);
    expect(logger.warn).toHaveBeenCalled();
  });
});
