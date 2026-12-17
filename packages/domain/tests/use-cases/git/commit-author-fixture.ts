import { User } from '../../../src/entities/user';
import { EditorPreferences } from '../../../src/entities/editor-preferences';
import { EditorPreferencesId } from '../../../src/value-objects/ids/editor-preferences-id';
import { UserId } from '../../../src/value-objects/ids/user-id';
import { Email } from '../../../src/value-objects/identity/email';
import { EditorTheme } from '../../../src/value-objects/editor/editor-theme';
import { InMemoryUserRepository } from '../../ports/user/in-memory-user.repository';
import { InMemoryEditorPreferencesRepository } from '../../ports/user/in-memory-editor-preferences.repository';

/** The author a commit caused by {@link seedCommitAuthor}'s user is expected to carry. */
export const COMMIT_AUTHOR = { name: 'Ada Editor', email: 'ada@example.com' };

/**
 * Seeds the repositories a commit's author is resolved from.
 *
 * @param actorId - The acting user.
 * @param options - `known: false` leaves the user row out; `privateEmail` opts into the no-reply address.
 * @returns The two seeded repositories.
 */
export async function seedCommitAuthor(
  actorId: UserId,
  options: { known?: boolean; privateEmail?: boolean } = {},
): Promise<{ userRepo: InMemoryUserRepository; editorPreferencesRepo: InMemoryEditorPreferencesRepository }> {
  const userRepo = new InMemoryUserRepository();
  const editorPreferencesRepo = new InMemoryEditorPreferencesRepository();
  if (options.known !== false) {
    await userRepo.save(new User(actorId, Email.create(COMMIT_AUTHOR.email), COMMIT_AUTHOR.name, 'argon2-hash', [], null, null));
  }
  if (options.privateEmail === true) {
    const theme = EditorTheme.parse('default');
    if (!theme.success) throw theme.error;
    await editorPreferencesRepo.save(
      new EditorPreferences(
        EditorPreferencesId.create('660e8400-e29b-41d4-a716-446655440001'),
        actorId,
        14,
        theme.value,
        false,
        undefined,
        true,
        undefined,
        true,
        false,
        true,
      ),
    );
  }
  return { userRepo, editorPreferencesRepo };
}
