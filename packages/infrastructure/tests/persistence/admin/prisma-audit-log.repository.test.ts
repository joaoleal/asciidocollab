import { AuditLog, AuditLogRepository, UserRepository, ProjectRepository, Email } from '@asciidocollab/domain';
import { PrismaClient } from '@prisma/client';
import { PrismaAuditLogRepository } from '../../../src/persistence/admin/prisma-audit-log.repository';
import { PrismaUserRepository } from '../../../src/persistence/user/prisma-user.repository';
import { PrismaProjectRepository } from '../../../src/persistence/project/prisma-project.repository';
import { startTestContainer, stopTestContainer, TestContainer } from '../../helpers/prisma-test-container';
import { createTestUser, createTestProject, createTestAuditLog } from '../../helpers/test-data';

describe('PrismaAuditLogRepository', () => {
  let container: TestContainer;
  let client: PrismaClient;
  let repo: AuditLogRepository;
  let userRepo: UserRepository;
  let projectRepo: ProjectRepository;

  beforeAll(async () => {
    container = await startTestContainer();
    client = container.client;
    repo = new PrismaAuditLogRepository(client);
    userRepo = new PrismaUserRepository(client);
    projectRepo = new PrismaProjectRepository(client);
  });

  afterAll(async () => {
    await stopTestContainer(container);
  });

  beforeEach(async () => {
    await client.auditLog.deleteMany();
    await client.project.deleteMany();
    await client.user.deleteMany();
  });

  it('should save and find audit log entries', async () => {
    const user = createTestUser();
    await userRepo.save(user);
    const entry = createTestAuditLog(user.id, { action: 'test.action' });
    await repo.save(entry);

    const all = await repo.findAll();
    expect(all).toHaveLength(1);
    expect(all[0].action).toBe('test.action');
  });

  it('an audit record survives deletion of its actor (userId becomes null, still retrievable)', async () => {
    const user = createTestUser();
    await userRepo.save(user);
    const entry = createTestAuditLog(user.id, { action: 'project.deleted' });
    await repo.save(entry);

    await client.user.delete({ where: { id: user.id.value } });

    const all = await repo.findAll();
    expect(all).toHaveLength(1);
    expect(all[0].action).toBe('project.deleted');
    expect(all[0].userId).toBeNull();
  });

  it('should find audit logs by project id', async () => {
    const user = createTestUser();
    await userRepo.save(user);
    const project = createTestProject();
    await projectRepo.save(project);
    const entry = createTestAuditLog(user.id, { projectId: project.id });
    await repo.save(entry);

    const found = await repo.findByProjectId(project.id);
    expect(found).toHaveLength(1);
  });

  it('should find audit logs by user id', async () => {
    const user = createTestUser();
    await userRepo.save(user);
    const entry = createTestAuditLog(user.id);
    await repo.save(entry);

    const found = await repo.findByUserId(user.id);
    expect(found).toHaveLength(1);
  });

  it('should handle nullable projectId', async () => {
    const user = createTestUser();
    await userRepo.save(user);
    const entry = createTestAuditLog(user.id, { projectId: null });
    await repo.save(entry);

    const all = await repo.findAll();
    expect(all).toHaveLength(1);
    expect(all[0].projectId).toBeNull();
  });

  it('should handle JSON metadata edge cases: null and empty object', async () => {
    const user = createTestUser();
    await userRepo.save(user);

    const entryEmpty = createTestAuditLog(user.id, { metadata: {} });
    await repo.save(entryEmpty);

    const entryWithData = createTestAuditLog(user.id, { metadata: { key: 'value', count: 42 } });
    await repo.save(entryWithData);

    const all = await repo.findAll();
    expect(all).toHaveLength(2);
  });

  it('round-trips nested metadata: arrays, nested objects, nulls and primitives', async () => {
    const user = createTestUser();
    await userRepo.save(user);

    // Exercises every arm of the metadata serializer: arrays, nested objects, null, and the
    // string/number/boolean primitives, then verifies the value survives the save/load round-trip.
    const metadata = {
      tags: ['a', 1, true],
      nested: { level: { deeper: 'x' } },
      missing: null,
      count: 42,
      enabled: false,
      label: 'audit',
    };
    await repo.save(createTestAuditLog(user.id, { action: 'rich.metadata', metadata }));

    const all = await repo.findAll();
    const entry = all.find((a) => a.action === 'rich.metadata');
    expect(entry).toBeDefined();
    expect(entry!.metadata).toEqual(metadata);
  });

  describe('findWithFilters', () => {
    it('returns all entries when no filters applied', async () => {
      const user = createTestUser();
      await userRepo.save(user);
      await repo.save(createTestAuditLog(user.id, { action: 'A' }));
      await repo.save(createTestAuditLog(user.id, { action: 'B' }));

      const result = await repo.findWithFilters({}, { page: 1, limit: 50 });
      expect(result.total).toBe(2);
      expect(result.items).toHaveLength(2);
      expect(result.page).toBe(1);
      expect(result.limit).toBe(50);
    });

    it('filters by userId', async () => {
      const userA = createTestUser({ email: Email.create('filter-a@example.com') });
      const userB = createTestUser({ email: Email.create('filter-b@example.com') });
      await userRepo.save(userA);
      await userRepo.save(userB);
      await repo.save(createTestAuditLog(userA.id, { action: 'LOGIN' }));
      await repo.save(createTestAuditLog(userB.id, { action: 'LOGIN' }));

      const result = await repo.findWithFilters({ userId: userA.id.value }, { page: 1, limit: 50 });
      expect(result.total).toBe(1);
      expect(result.items[0].userId?.value).toBe(userA.id.value);
    });

    it('filters by actionType', async () => {
      const user = createTestUser();
      await userRepo.save(user);
      await repo.save(createTestAuditLog(user.id, { action: 'USER_LOGIN' }));
      await repo.save(createTestAuditLog(user.id, { action: 'FILE_CREATED' }));

      const result = await repo.findWithFilters({ actionType: 'USER_LOGIN' }, { page: 1, limit: 50 });
      expect(result.total).toBe(1);
      expect(result.items[0].action).toBe('USER_LOGIN');
    });

    it('filters by agent: what is recorded on its grant and what names the grant as its origin', async () => {
      const user = createTestUser();
      await userRepo.save(user);
      const grantId = '550e8400-e29b-41d4-a716-446655440901';
      const another = '550e8400-e29b-41d4-a716-446655440902';
      await repo.save(createTestAuditLog(user.id, { action: 'agent.read', resourceType: 'AgentGrant', resourceId: grantId }));
      await repo.save(createTestAuditLog(user.id, { action: 'agent.proposed', metadata: { grantId } }));
      await repo.save(createTestAuditLog(user.id, { action: 'agent.read', resourceType: 'AgentGrant', resourceId: another }));
      await repo.save(createTestAuditLog(user.id, { action: 'agent.proposed', metadata: { grantId: another } }));
      await repo.save(createTestAuditLog(user.id, { action: 'file.created', resourceId: grantId }));

      const found = await repo.findWithFilters({ agentGrantId: grantId }, { page: 1, limit: 10 });
      expect(found.total).toBe(2);
      expect(found.items.map(({ action }) => action).toSorted()).toEqual(['agent.proposed', 'agent.read']);
    });

    it('filters by project and by several actions together', async () => {
      const user = createTestUser();
      await userRepo.save(user);
      const project = createTestProject();
      await projectRepo.save(project);
      const inProject = (action: string) => {
        const { id, timestamp } = createTestAuditLog(user.id);
        return new AuditLog(id, user.id, project.id, action, 'ReviewItem', id.value, timestamp);
      };
      for (const action of ['accepted', 'rejected', 'withdrawn']) await repo.save(inProject(action));
      await repo.save(createTestAuditLog(user.id, { action: 'accepted' }));

      const found = await repo.findWithFilters({ projectId: project.id.value, actionTypes: ['accepted', 'rejected'] }, { page: 1, limit: 10 });
      expect(found.items.map(({ action }) => action).toSorted()).toEqual(['accepted', 'rejected']);
    });

    it('leaves out several actions', async () => {
      const user = createTestUser();
      await userRepo.save(user);
      for (const action of ['read', 'signed_in', 'edited']) await repo.save(createTestAuditLog(user.id, { action }));

      const found = await repo.findWithFilters({ userId: user.id.value, excludedActionTypes: ['read', 'signed_in'] }, { page: 1, limit: 10 });
      expect(found.total).toBe(1);
      expect(found.items.map(({ action }) => action)).toEqual(['edited']);
    });

    it('adds entries no person made to those of a user, only when asked', async () => {
      const user = createTestUser();
      const other = createTestUser();
      await userRepo.save(user);
      await userRepo.save(other);
      const grantId = '550e8400-e29b-41d4-a716-446655440901';
      const metadata = { grantId };
      await repo.save(createTestAuditLog(user.id, { action: 'own', metadata }));
      await repo.save(createTestAuditLog(other.id, { action: 'another', metadata }));
      const system = createTestAuditLog(user.id, { action: 'system', metadata });
      await repo.save(new AuditLog(system.id, null, null, 'system', 'AgentGrant', grantId, system.timestamp, metadata));
      const filters = { userId: user.id.value, agentGrantId: grantId };
      const own = await repo.findWithFilters(filters, { page: 1, limit: 10 });
      expect(own.items.map(({ action }) => action)).toEqual(['own']);
      const all = await repo.findWithFilters({ ...filters, includeSystem: true }, { page: 1, limit: 10 });
      expect(all.items.map(({ action }) => action).toSorted()).toEqual(['own', 'system']);
    });

    it('pages entries of one instant without repeating or losing any', async () => {
      const user = createTestUser();
      await userRepo.save(user);
      const timestamp = new Date('2027-01-01T00:00:00.000Z');
      for (let index = 0; index < 6; index += 1) await repo.save(createTestAuditLog(user.id, { timestamp }));
      const seen = new Set<string>();
      for (const page of [1, 2, 3]) {
        const { items } = await repo.findWithFilters({}, { page, limit: 2 });
        for (const { id } of items) seen.add(id.value);
      }
      expect(seen.size).toBe(6);
    });

    it('filters by date range', async () => {
      const user = createTestUser();
      await userRepo.save(user);
      const past = new Date('2020-01-01T00:00:00Z');
      const recent = new Date('2024-06-01T00:00:00Z');
      await repo.save(createTestAuditLog(user.id, { action: 'OLD', timestamp: past }));
      await repo.save(createTestAuditLog(user.id, { action: 'RECENT', timestamp: recent }));

      const result = await repo.findWithFilters(
        { fromDate: new Date('2023-01-01T00:00:00Z') },
        { page: 1, limit: 50 },
      );
      expect(result.total).toBe(1);
      expect(result.items[0].action).toBe('RECENT');
    });

    it('paginates correctly', async () => {
      const user = createTestUser();
      await userRepo.save(user);
      for (let index = 0; index < 5; index++) {
        await repo.save(createTestAuditLog(user.id, { action: `ACTION_${index}` }));
      }

      const page1 = await repo.findWithFilters({}, { page: 1, limit: 2 });
      expect(page1.total).toBe(5);
      expect(page1.items).toHaveLength(2);

      const page3 = await repo.findWithFilters({}, { page: 3, limit: 2 });
      expect(page3.items).toHaveLength(1);
    });
  });

  describe('findDistinctActionTypes', () => {
    it('returns only action types present in the database', async () => {
      const user = createTestUser();
      await userRepo.save(user);
      await repo.save(createTestAuditLog(user.id, { action: 'USER_LOGIN' }));
      await repo.save(createTestAuditLog(user.id, { action: 'USER_LOGIN' }));
      await repo.save(createTestAuditLog(user.id, { action: 'FILE_CREATED' }));

      const types = await repo.findDistinctActionTypes();
      expect(types).toHaveLength(2);
      expect(types).toContain('USER_LOGIN');
      expect(types).toContain('FILE_CREATED');
    });

    it('returns empty array when no audit logs exist', async () => {
      const types = await repo.findDistinctActionTypes();
      expect(types).toHaveLength(0);
    });
  });
});
