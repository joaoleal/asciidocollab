import {
  Email,
  User,
  type EditorPreferences,
  type EditorPreferencesRepository,
  type UserId,
  type UserRepository,
} from '@asciidocollab/domain';

/** The member a test's commits are attributed to. */
export const COMMIT_AUTHOR = { name: 'Ada Editor', email: 'ada@example.com' };

/** A user table in which every id belongs to {@link COMMIT_AUTHOR}. */
class SingleUserRepository implements UserRepository {
  async findById(id: UserId): Promise<User | null> {
    return new User(id, Email.create(COMMIT_AUTHOR.email), COMMIT_AUTHOR.name, 'argon2-hash', [], null, null);
  }

  async findByEmail(): Promise<User | null> {
    return null;
  }

  async save(): Promise<void> {}

  async saveChanges(): Promise<boolean> {
    return false;
  }

  async hasAny(): Promise<boolean> {
    return true;
  }

  async search(): Promise<User[]> {
    return [];
  }

  async findAll(): Promise<User[]> {
    return [];
  }

  async delete(): Promise<void> {}

  async countAdmins(): Promise<number> {
    return 0;
  }
}

/** A preferences table nobody has saved anything to. */
class EmptyEditorPreferencesRepository implements EditorPreferencesRepository {
  async findByUserId(): Promise<EditorPreferences | null> {
    return null;
  }

  async save(): Promise<void> {}
}

/**
 * The repositories a commit's author is resolved from: whoever acts is {@link COMMIT_AUTHOR}, with no
 * stored preferences.
 *
 * @returns Both repositories, named as the operation handlers take them.
 */
export function commitAuthorRepositories(): {
  userRepository: UserRepository;
  editorPreferencesRepository: EditorPreferencesRepository;
} {
  return { userRepository: new SingleUserRepository(), editorPreferencesRepository: new EmptyEditorPreferencesRepository() };
}
