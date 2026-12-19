import type { FastifyReply } from 'fastify';
import type { ChangesSinceOperationDto } from '@asciidocollab/shared';

/**
 * Shared response envelope a git route sends for a domain refusal: the repo-standard
 * `{ error: { code, message } }` shape (matches `file-tree-errors.ts`), plus optional details:
 * `error.details.path` naming the file a `LiveContentFlushFailedError` could not read, and
 * `error.details.hookMessage` — the sanitized first line a repository hook printed — for a
 * `CommitHookRejectedError`.
 */
export interface GitErrorResponseBody {
  /** The wire error envelope: a stable machine-readable `code`, a user-facing `message`, and optional details. */
  error: { code: string; message: string; details?: { path?: string; hookMessage?: string } };
}

/** The HTTP status and response body a git route should send for a mapped domain refusal. */
export interface GitErrorResponse {
  /** The HTTP status code to reply with. */
  status: number;
  /** The response body to send. */
  body: GitErrorResponseBody;
}

/** One row of the domain-error-name -> wire-response table (all but `LiveContentFlushFailedError`, handled separately below since it also carries a path). */
interface GitErrorTableEntry {
  status: number;
  code: string;
  message: string;
}

const GIT_ERROR_TABLE: Readonly<Record<string, GitErrorTableEntry>> = {
  InsufficientRoleError: {
    status: 403,
    code: 'insufficient_role',
    message: 'You do not have the required role for this action',
  },
  ProjectNotFoundError: {
    status: 404,
    code: 'PROJECT_NOT_FOUND',
    message: 'Project not found',
  },
  RepositoryNotConnectedError: {
    status: 404,
    code: 'repository_not_connected',
    message: 'This project has no connected Git repository',
  },
  WorkingTreeMissingError: {
    status: 409,
    code: 'needs_reattach',
    message: 'The repository needs to be re-attached',
  },
  RepositoryAlreadyConnectedError: {
    status: 409,
    code: 'already_connected',
    message: 'This project is already connected to a Git repository',
  },
  GitOperationInProgressError: {
    status: 409,
    code: 'git_operation_in_progress',
    message: 'A git operation is already in progress for this project',
  },
  NothingStagedError: {
    status: 409,
    code: 'nothing_staged',
    message: 'There are no staged changes to commit',
  },
  EmptyCommitMessageError: {
    status: 422,
    code: 'empty_commit_message',
    message: 'A commit message is required',
  },
  ValidationError: {
    status: 400,
    code: 'validation_error',
    message: 'The request was invalid',
  },
  GitCommandFailedError: {
    status: 500,
    code: 'git_command_failed',
    message: 'The git command failed to complete',
  },
  CommitHookRejectedError: {
    status: 422,
    code: 'commit_hook_rejected',
    message: 'A repository hook refused the commit',
  },
  UnresolvedConflictsError: {
    status: 409,
    code: 'unresolved_conflicts',
    message: 'This operation still has unresolved conflicts',
  },
  // A discard or restore confirmed on a list that no longer matches the project. Nothing was touched.
  ChangesOutdatedError: {
    status: 409,
    code: 'changes_outdated',
    message: 'The changes were updated since they were reviewed, so nothing was discarded',
  },
  // Recent edits have not reached the working tree yet, so the list would be incomplete. Retryable.
  ChangesNotSettledError: {
    status: 409,
    code: 'changes_not_settled',
    message: 'Recent changes are still being saved; try again in a moment',
  },
  // Files changed after they were resolved, so completing would have overwritten them. Nothing was touched.
  ConflictsReopenedError: {
    status: 409,
    code: 'conflicts_reopened',
    message: 'Files changed while the conflict was open, so some of them need to be resolved again',
  },
  // Git is done and the rest of the project is not. The git worker finishes it; nothing has to be repeated.
  LandingUnfinishedError: {
    status: 409,
    code: 'landing_unfinished',
    message: 'The changes have not reached every file of the project yet; this is finished automatically',
  },
  // The project is no longer as the pull or switch left it, so undoing would lose work. Nothing was touched.
  ChangedSinceOperationError: {
    status: 409,
    code: 'changed_since_operation',
    message: 'The project changed since, so nothing was undone',
  },
  NothingToUndoError: {
    status: 409,
    code: 'nothing_to_undo',
    message: 'There is nothing to undo for this project',
  },
  GitConflictNotFoundError: {
    status: 422,
    code: 'validation_error',
    message: 'No conflict recorded for that path',
  },
  NoConflictInProgressError: {
    status: 404,
    code: 'no_conflict_in_progress',
    message: 'This project has no conflict awaiting resolution',
  },
  InvalidResolutionError: {
    status: 422,
    code: 'validation_error',
    message: 'The submitted resolution is invalid for this conflict',
  },
  RepositoryUnreachableError: {
    status: 422,
    code: 'repository_unreachable',
    message: 'The remote repository could not be reached',
  },
  // A narrower "unreachable": the git-worker's egress policy refused the host. Never names the host
  // or any address it resolved to — the client already knows the URL it submitted.
  RemoteHostNotAllowedError: {
    status: 422,
    code: 'remote_host_not_allowed',
    message: "The server is not allowed to contact the remote repository's host",
  },
  // The host is on the allowlist but resolves to a private network, and the administrator has not
  // listed it as an internal server. Never names the address.
  RemoteHostPrivateAddressError: {
    status: 422,
    code: 'remote_host_private_address',
    message: "The remote repository's host resolves to a private network address the server is not allowed to reach",
  },
  // The stored address is a plain http one, so the token would travel unencrypted.
  RemoteRequiresHttpsError: {
    status: 422,
    code: 'remote_requires_https',
    message: 'The remote repository has an http address; only https is allowed',
  },
  // The remote URL names a user or a password. A credential reaches git only through GIT_ASKPASS, so the
  // address alone is accepted. The URL is never repeated.
  RemoteUrlHasCredentialsError: {
    status: 422,
    code: 'remote_url_has_credentials',
    message:
      'The remote URL contains a user name or password. Use the address alone (https://host/owner/repo.git); the token goes in its own field',
  },
  // The Data Center server a user named resolved to an address no connection may reach (loopback,
  // link-local/metadata, multicast, a public address, or an administrator-denied range).
  RemoteAddressNotPermittedError: {
    status: 422,
    code: 'remote_address_not_permitted',
    message: 'The Data Center server address is not permitted',
  },
  // The administrator switched user-named Data Center servers off and the host is not on the allowlist.
  UserDataCenterServersDisabledError: {
    status: 422,
    code: 'datacenter_servers_disabled',
    message: 'Connecting to a Bitbucket Data Center server you name has been disabled by the administrator',
  },
  // The named server did not identify itself as Bitbucket. The server's own answer is never echoed.
  NotBitbucketDataCenterServerError: {
    status: 422,
    code: 'not_bitbucket_datacenter_server',
    message: 'The server is not a Bitbucket Data Center server',
  },
  // A narrower "unreachable": the host answered, but has no repository at that URL — or hides a
  // private one the token cannot see, which hosts report the same way.
  RemoteRepositoryNotFoundError: {
    status: 422,
    code: 'remote_repository_not_found',
    message: 'No repository was found at the remote URL, or the access token cannot see it',
  },
  // A narrower authentication failure: the host accepted the token's identity but refused it the
  // access the operation needs. 422 rather than 403 so it is never mistaken for the caller lacking
  // a role in this application.
  PushAccessDeniedError: {
    status: 422,
    code: 'remote_push_denied',
    message: 'The access token may read the remote repository but not push to it',
  },
  RemoteAccessDeniedError: {
    status: 422,
    code: 'remote_access_denied',
    message: 'The access token does not have permission to access the remote repository',
  },
  AuthenticationFailedError: {
    status: 401,
    code: 'authentication_failed',
    message: 'Authentication with the remote repository failed',
  },
  // The provider no longer renews a guided connection's access. 422 rather than 401, as the caller is
  // signed in to this application all right.
  RepositoryConnectionExpiredError: {
    status: 422,
    code: 'connection_expired',
    message: 'The connection to the remote repository has expired and has to be made again',
  },
  CommitAlreadyPushedError: {
    status: 409,
    code: 'commit_already_pushed',
    message: 'The most recent commit has already been pushed and cannot be amended',
  },
  BranchExistsOnRemoteError: {
    status: 409,
    code: 'branch_exists_on_remote',
    message: 'The remote repository already has a branch with that name',
  },
  // Bringing the repository in would write into the platform's own `.git` or `.collab`.
  RepositoryHasReservedNamesError: {
    status: 422,
    code: 'repository_has_reserved_names',
    message: 'The repository holds files inside .git or .collab, names this platform keeps for itself',
  },
  RepositoryTooLargeError: {
    status: 413,
    code: 'repository_too_large',
    message: 'The repository exceeds the maximum allowed size',
  },
};

/**
 * Maps a git-domain error's stable NAME string — as returned in a `GitWorkerResult`'s `error`
 * field, or thrown by a domain git use case — to the HTTP status and `{ error: { code, message } }`
 * envelope a route should send. This is the ONE table every git read and write route consults, so
 * every git error looks the same on the wire regardless of which route or worker call produced it.
 *
 * Not used for a thrown `GitWorkerTransportError` — that is a transport failure, not a domain
 * refusal, and the route that catches it replies `502` directly (never echoing the transport
 * error's message, which may name a worker endpoint or status code but never the shared secret).
 *
 * @param errorName - The domain error's stable `name` (e.g. `'RepositoryNotConnectedError'`).
 * @param path - For `LiveContentFlushFailedError`, the file whose live content could not be read.
 * @param hookMessage - For `CommitHookRejectedError`, the hook's sanitized first output line.
 * @returns The status and body to send. An unrecognised name maps to a generic `500 internal_error`
 *   — never assume every possible error name is in the table.
 */
export function gitErrorResponse(errorName: string, path?: string, hookMessage?: string): GitErrorResponse {
  if (errorName === 'LiveContentFlushFailedError') {
    const message = path
      ? `Could not read the current collaborative content for "${path}"; the commit was aborted, so no changes were written`
      : 'Could not read the current collaborative content for a staged file; the commit was aborted, so no changes were written';
    return {
      status: 409,
      body: {
        error: {
          code: 'live_content_flush_failed',
          message,
          ...(path ? { details: { path } } : {}),
        },
      },
    };
  }

  const entry = GIT_ERROR_TABLE[errorName];
  if (entry) {
    const details = hookMessage !== undefined && hookMessage.length > 0 ? { details: { hookMessage } } : {};
    return { status: entry.status, body: { error: { code: entry.code, message: entry.message, ...details } } };
  }

  return { status: 500, body: { error: { code: 'internal_error', message: 'An unexpected error occurred' } } };
}

/**
 * Sends the refusal of an undo that would lose work done since, with what that work is.
 *
 * @param reply - Fastify reply the refusal is sent on.
 * @param since - The commits and files at stake, when the worker named them.
 * @returns The reply, sent.
 */
export function sendChangedSinceOperationResponse(reply: FastifyReply, since: ChangesSinceOperationDto | undefined) {
  const { status, body } = gitErrorResponse('ChangedSinceOperationError');
  return reply
    .status(status)
    .send(since === undefined ? body : { error: { ...body.error, details: since } });
}

/** Sends {@link gitErrorResponse}'s mapped status/body for the given domain error name (+ optional path or hook message). */
export function sendGitErrorResponse(reply: FastifyReply, errorName: string, path?: string, hookMessage?: string) {
  const { status, body } = gitErrorResponse(errorName, path, hookMessage);
  return reply.status(status).send(body);
}

/**
 * Sends the standard `502` response for a git-worker transport failure — the worker was
 * unreachable, timed out, or returned a response the client could not parse. Every git route that
 * calls the worker catches a thrown `GitWorkerTransportError` and replies with this, never echoing
 * the transport error's own message (which can name an internal endpoint path or HTTP status, but
 * must never reach the client, and never the shared secret).
 */
export function sendGitWorkerUnavailableResponse(reply: FastifyReply) {
  return reply.status(502).send({
    error: { code: 'git_worker_unavailable', message: 'The git service is temporarily unavailable' },
  });
}

/**
 * Sends the `409` answer for a connect whose answer from the worker was lost while the worker is still
 * connecting the project. Nothing failed: the worker finishes on its own, and the project's clients are
 * told when it has, so the user is asked to wait rather than to try again (which would be refused as
 * already connected, or as busy).
 *
 * @param reply - Fastify reply the answer is sent on.
 * @returns The sent reply.
 */
export function sendConnectUnfinishedResponse(reply: FastifyReply) {
  return reply.status(409).send({
    error: {
      code: 'connect_unfinished',
      message: 'The repository is still being connected; this page shows it once that is done',
    },
  });
}
