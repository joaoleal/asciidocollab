import { RemoteAccessDeniedError, RemoteRepositoryNotFoundError, type DomainError } from '@asciidocollab/domain';
import type { GitErrorCode } from '@asciidocollab/shared';

/**
 * The wire code for a remote that was reached and refused the request in a way the user can act on:
 * the token is a valid identity without the permission the operation needs (a push with read-only
 * access), or the host has no repository at the URL. Every handler checks this before its coarse
 * `authentication_failed` and `repository_unreachable` mappings, since both refusals are narrower
 * kinds of those.
 *
 * @param error - The use case's refusal.
 * @returns The code, or null when the refusal is neither.
 */
export function remoteRefusalCode(error: DomainError): GitErrorCode | null {
  if (error instanceof RemoteAccessDeniedError) return 'remote_access_denied';
  if (error instanceof RemoteRepositoryNotFoundError) return 'remote_repository_not_found';
  return null;
}
