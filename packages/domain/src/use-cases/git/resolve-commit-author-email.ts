import type { User } from '../../entities/user';
import type { EditorPreferences } from '../../entities/editor-preferences';
import type { UserId } from '../../value-objects/ids/user-id';
import type { UserRepository } from '../../ports/user/user.repository';
import type { EditorPreferencesRepository } from '../../ports/user/editor-preferences.repository';
import type { GitCommitAuthor } from '../../ports/git/git-command-runner';
import { GitCommandFailedError } from '../../errors/git/git-command-failed';
import type { Result } from '../../types/result';

/**
 * Fixed noreply domain a privacy-preserving commit email is minted under. Not a real, reachable
 * mailbox — `.invalid` is the same reserved TLD the platform's own service commit identity
 * (`SERVICE_COMMIT_IDENTITY` in the git worker) already uses for exactly this reason: a commit
 * author address that must never be a delivery target.
 */
const PRIVATE_COMMIT_EMAIL_DOMAIN = 'users.noreply.asciidocollab.invalid';

/**
 * Resolves the email address to record as a git commit's author.
 *
 * By default this is the user's real account email. When the user's editor preferences opt into a
 * privacy-preserving commit email ({@link EditorPreferences.privateCommitEmail}), a deterministic
 * per-user address is used instead: `<userId>@users.noreply.asciidocollab.invalid`. Deriving it
 * from the user's own id (rather than, say, a random token) means it needs no extra storage and is
 * stable across commits, while still disclosing nothing about the user's real address. The author
 * NAME is unaffected either way — it is always {@link User.displayName}.
 *
 * @param user - The commit's author.
 * @param preferences - The author's editor preferences, or null when none are stored (equivalent
 *   to every preference, including the opt-in, being at its default of off).
 * @returns The email address to pass as the commit author's `email`.
 */
export function resolveCommitAuthorEmail(user: User, preferences: EditorPreferences | null): string {
  if (preferences?.privateCommitEmail) {
    return `${user.id.value}@${PRIVATE_COMMIT_EMAIL_DOMAIN}`;
  }
  return user.email.value;
}

/**
 * Builds the author every commit a member causes is recorded under: their display name, and the
 * address {@link resolveCommitAuthorEmail} picks for their preferences.
 *
 * A missing user row is a data-integrity fault, not a normal refusal — the caller has already passed
 * a role gate that needed a member record — so it fails without disclosing internals.
 *
 * @param userRepo - Loads the acting user.
 * @param editorPreferencesRepo - Loads the user's commit-email preference.
 * @param actorId - The user whose action produces the commit.
 * @returns The author, or a {@link GitCommandFailedError} when the user cannot be found.
 */
export async function resolveCommitAuthor(
  userRepo: UserRepository,
  editorPreferencesRepo: EditorPreferencesRepository,
  actorId: UserId,
): Promise<Result<GitCommitAuthor, GitCommandFailedError>> {
  const user = await userRepo.findById(actorId);
  if (user === null) {
    return { success: false, error: new GitCommandFailedError('The commit author could not be resolved') };
  }
  const preferences = await editorPreferencesRepo.findByUserId(actorId);
  return { success: true, value: { name: user.displayName, email: resolveCommitAuthorEmail(user, preferences) } };
}
