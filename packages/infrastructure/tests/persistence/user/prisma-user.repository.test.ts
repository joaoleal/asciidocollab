import { UserRepository } from '@asciidocollab/domain';
import { PrismaClient } from '@prisma/client';
import { PrismaUserRepository } from '../../../src/persistence/user/prisma-user.repository';
import { startTestContainer, stopTestContainer, TestContainer } from '../../helpers/prisma-test-container';
import { createTestUser } from '../../helpers/test-data';
import { User, UserId, Email, ProjectId } from '@asciidocollab/domain';

/** The same user with some fields replaced, the way a use case builds it. */
function withFields(user: User, fields: Partial<Record<'displayName' | 'passwordHash', string>> & { isAdmin?: boolean }): User {
  return new User(
    user.id, user.email, fields.displayName ?? user.displayName, fields.passwordHash ?? user.passwordHash,
    user.passwordHistory, user.samlSubject, user.mfaSecret, fields.isAdmin ?? user.isAdmin, user.timestamps,
    user.emailVerified, user.registrationMethod, user.avatarKey, user.appTheme,
  );
}

describe('PrismaUserRepository', () => {
  let container: TestContainer;
  let client: PrismaClient;
  let repo: UserRepository;

  beforeAll(async () => {
    container = await startTestContainer();
    client = container.client;
    repo = new PrismaUserRepository(client);
  });

  afterAll(async () => {
    await stopTestContainer(container);
  });

  beforeEach(async () => {
    await client.user.deleteMany();
  });

  async function storedUser(isAdmin: boolean): Promise<User> {
    const user = withFields(createTestUser(), { isAdmin, passwordHash: 'old-hash' });
    await repo.save(user);
    return user;
  }

  it('should save and find a user by id', async () => {
    const user = createTestUser();
    await repo.save(user);
    const found = await repo.findById(user.id);
    expect(found).not.toBeNull();
    expect(found!.id.value).toBe(user.id.value);
    expect(found!.email.value).toBe(user.email.value);
    expect(found!.displayName).toBe(user.displayName);
  });

  it('should return null when finding by non-existent id', async () => {
    const result = await repo.findById(UserId.create('00000000-0000-4000-8000-000000000001'));
    expect(result).toBeNull();
  });

  it('should find a user by email', async () => {
    const user = createTestUser();
    await repo.save(user);
    const found = await repo.findByEmail(user.email);
    expect(found).not.toBeNull();
    expect(found!.id.value).toBe(user.id.value);
  });

  it('should return null when finding by non-existent email', async () => {
    const result = await repo.findByEmail(Email.create('nonexistent@example.com'));
    expect(result).toBeNull();
  });

  it('should update an existing user on save', async () => {
    const user = createTestUser();
    await repo.save(user);

    const updatedUser = createTestUser({ id: user.id, displayName: 'Updated Name' });
    await repo.save(updatedUser);

    const found = await repo.findById(user.id);
    expect(found).not.toBeNull();
    expect(found!.displayName).toBe('Updated Name');
  });

  it('should handle null optional fields', async () => {
    const user = createTestUser({ passwordHash: null, samlSubject: 'saml|user', mfaSecret: null });
    await repo.save(user);
    const found = await repo.findById(user.id);
    expect(found).not.toBeNull();
    expect(found!.passwordHash).toBeNull();
    expect(found!.samlSubject).toBe('saml|user');
    expect(found!.mfaSecret).toBeNull();
  });

  it('hasAny reflects whether any users exist', async () => {
    expect(await repo.hasAny()).toBe(false);
    await repo.save(createTestUser({ email: Email.create('hasany@example.com') }));
    expect(await repo.hasAny()).toBe(true);
  });

  it('findAll returns every saved user', async () => {
    await repo.save(createTestUser({ email: Email.create('all1@example.com') }));
    await repo.save(createTestUser({ email: Email.create('all2@example.com') }));
    const all = await repo.findAll();
    expect(all).toHaveLength(2);
  });

  it('delete hard-removes a user', async () => {
    const user = createTestUser({ email: Email.create('delete-me@example.com') });
    await repo.save(user);
    await repo.delete(user.id);
    expect(await repo.findById(user.id)).toBeNull();
  });

  it('countAdmins counts only users with the admin flag', async () => {
    await repo.save(createTestUser({ email: Email.create('admin1@example.com'), isAdmin: true }));
    await repo.save(createTestUser({ email: Email.create('regular@example.com'), isAdmin: false }));
    expect(await repo.countAdmins()).toBe(1);
  });

  it('search matches by display name or email', async () => {
    await repo.save(createTestUser({ email: Email.create('alice@example.com'), displayName: 'Alice Cooper' }));
    await repo.save(createTestUser({ email: Email.create('bob@example.com'), displayName: 'Bob Dylan' }));

    const byName = await repo.search('cooper');
    expect(byName.map((u) => u.email.value)).toContain('alice@example.com');

    const byEmail = await repo.search('bob@example.com');
    expect(byEmail.map((u) => u.email.value)).toContain('bob@example.com');
  });

  it('search can exclude members of a given project', async () => {
    await repo.save(createTestUser({ email: Email.create('searchexclude@example.com'), displayName: 'Searchable' }));
    // No memberships exist for this throwaway project id, so nothing is excluded —
    // this exercises the excludeProjectId branch of the query builder.
    const results = await repo.search('searchable', ProjectId.create('00000000-0000-4000-8000-0000000000aa'));
    expect(results.map((u) => u.email.value)).toContain('searchexclude@example.com');
  });

  describe('saveChanges', () => {
    it('keeps what was changed since the user was loaded', async () => {
      const loaded = await storedUser(true);
      expect(await repo.saveChanges(loaded, withFields(loaded, { isAdmin: false }))).toBe(true);
      expect(await repo.saveChanges(loaded, withFields(loaded, { passwordHash: 'new-hash' }))).toBe(true);

      expect(await repo.saveChanges(loaded, withFields(loaded, { displayName: 'Renamed' }))).toBe(true);

      expect(await repo.findById(loaded.id)).toMatchObject({
        displayName: 'Renamed', passwordHash: 'new-hash', isAdmin: false,
      });
    });

    it('refuses a password that replaces another one than the loaded', async () => {
      const loaded = await storedUser(false);
      expect(await repo.saveChanges(loaded, withFields(loaded, { passwordHash: 'reset-hash' }))).toBe(true);

      expect(await repo.saveChanges(loaded, withFields(loaded, { passwordHash: 'late-hash' }))).toBe(false);

      expect(await repo.findById(loaded.id)).toMatchObject({ passwordHash: 'reset-hash' });
    });

    it('does not bring back a user who was removed', async () => {
      const loaded = await storedUser(false);
      await repo.delete(loaded.id);

      expect(await repo.saveChanges(loaded, withFields(loaded, { displayName: 'Back' }))).toBe(false);

      expect(await repo.findById(loaded.id)).toBeNull();
    });

    it('touches no other user and accepts an update that changes nothing', async () => {
      const loaded = await storedUser(false);
      const other = createTestUser({ email: Email.create('somebody-else@example.com') });
      await repo.save(other);

      expect(await repo.saveChanges(loaded, loaded)).toBe(true);
      expect(await repo.saveChanges(loaded, withFields(loaded, { displayName: 'Renamed' }))).toBe(true);

      expect(await repo.findById(other.id)).toMatchObject({ displayName: other.displayName });
    });
  });
});
