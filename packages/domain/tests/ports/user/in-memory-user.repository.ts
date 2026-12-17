import { User } from '../../../src/entities/user';
import { UserId } from '../../../src/value-objects/ids/user-id';
import { Email } from '../../../src/value-objects/identity/email';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { UserRepository } from '../../../src/ports/user/user.repository';

/** In-memory implementation of UserRepository for use in tests. */
export class InMemoryUserRepository implements UserRepository {
  private readonly storage = new Map<string, User>();

  /** Returns the user with the given ID, or null if not found. */
  async findById(id: UserId): Promise<User | null> {
    return this.storage.get(id.value) ?? null;
  }

  /** Returns the user with the given email address, or null if not found. */
  async findByEmail(email: Email): Promise<User | null> {
    for (const user of this.storage.values()) {
      if (user.email.value === email.value) {
        return user;
      }
    }
    return null;
  }

  /** Stores a user in memory, overwriting any existing entry with the same ID. */
  async save(user: User): Promise<void> {
    this.storage.set(user.id.value, user);
  }

  /** Applies the change when the user is still there and the guarded fields are as they were loaded. */
  async saveChanges(loaded: User, updated: User): Promise<boolean> {
    const current = this.storage.get(loaded.id.value);
    if (!current) return false;
    const passwordChanges = updated.passwordHash !== loaded.passwordHash;
    const adminChanges = updated.isAdmin !== loaded.isAdmin;
    const emailChanges = updated.email.value !== loaded.email.value;
    const verificationChanges = updated.emailVerified !== loaded.emailVerified;
    if (
      (passwordChanges && current.passwordHash !== loaded.passwordHash) ||
      (adminChanges && current.isAdmin !== loaded.isAdmin) ||
      (emailChanges && current.email.value !== loaded.email.value) ||
      (verificationChanges && current.emailVerified !== loaded.emailVerified)
    ) {
      return false;
    }
    this.storage.set(current.id.value, new User(
      current.id,
      emailChanges ? updated.email : current.email,
      updated.displayName === loaded.displayName ? current.displayName : updated.displayName,
      passwordChanges ? updated.passwordHash : current.passwordHash,
      passwordChanges ? updated.passwordHistory : current.passwordHistory,
      current.samlSubject,
      current.mfaSecret,
      adminChanges ? updated.isAdmin : current.isAdmin,
      current.timestamps,
      verificationChanges ? updated.emailVerified : current.emailVerified,
      current.registrationMethod,
      updated.avatarKey === loaded.avatarKey ? current.avatarKey : updated.avatarKey,
      updated.appTheme === loaded.appTheme ? current.appTheme : updated.appTheme,
    ));
    return true;
  }

  /**
   * @returns True when the in-memory store contains at least one user.
   */
  async hasAny(): Promise<boolean> {
    return this.storage.size > 0;
  }

  async search(query: string, _excludeProjectId?: ProjectId): Promise<User[]> {
    const lower = query.toLowerCase();
    return [...this.storage.values()]
      .filter(
        (u) =>
          u.displayName.toLowerCase().includes(lower) ||
          u.email.value.toLowerCase().includes(lower),
      )
      .slice(0, 10);
  }

  async findAll(): Promise<User[]> {
    return [...this.storage.values()];
  }

  async delete(id: UserId): Promise<void> {
    this.storage.delete(id.value);
  }

  async countAdmins(): Promise<number> {
    return [...this.storage.values()].filter((u) => u.isAdmin).length;
  }
}
