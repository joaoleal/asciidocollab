import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  AgentPolicyNeedsGitError,
  AgentRefusal,
  AgentRefusedError,
  AgentStateTransitionError,
  AnchorsChangedError,
  ApplyOutcomeUnknownError,
  BaseVersionRequiredError,
  BinaryVersionMismatchError,
  CollaborativeDocumentUnavailableError,
  CommitHookRejectedError,
  ContentNotFoundError,
  DeadlineExceededError,
  DomainError,
  EditConflictError,
  FileConflictError,
  FileGoneError,
  FileNodeNotFoundError,
  GitConflictNotFoundError,
  GitOperationInProgressError,
  MainFileNotFoundError,
  MemberNotFoundError,
  NothingStagedError,
  PermissionDeniedError,
  ProjectNotFoundError,
  RegionClaimedError,
  RepositoryNotConnectedError,
  ReviewItemNotFoundError,
  ReviewOperationInvalidError,
  StaleVersionError,
  UnresolvedConflictsError,
  UnsupportedMediaTypeError,
  TextTooLargeToEditError,
  UploadTooLargeError,
  UserNotFoundError,
  ValidationError,
  WorkingTreeMissingError,
} from '@asciidocollab/domain';
import { DatabaseContentionError, GitWorkerTransportError } from '@asciidocollab/infrastructure';
import type { ChangedAnchor, ClaimHolder, EditConflict } from '@asciidocollab/domain';
import { agentProblemType, untrustedText } from '@asciidocollab/shared';
import type { ClaimHolderDto, EditConflictDto, OAuthErrorCode, OAuthErrorDto, ProblemDetailsDto } from '@asciidocollab/shared';
import { BUSY_RETRY_AFTER_SECONDS, extractRetryAfterSeconds } from './error-handler';

/** Media type of every agent-interface error body (RFC 9457). */
export const PROBLEM_JSON = 'application/problem+json; charset=utf-8';

/** Builds a problem with a fixed title and detail for its code; the detail never carries an error's own message. */
function problem(code: string, status: number, title: string, detail: string): ProblemDetailsDto {
  return { type: agentProblemType(code), title, status, detail };
}

/** The one body for anything missing or outside the grant, so the two cannot be told apart. */
const NOT_FOUND = problem('not_found', 404, 'Not found', 'The resource does not exist or is not available to this agent.');

/** The body of every unexpected failure. */
const INTERNAL_ERROR = problem('internal_error', 500, 'Internal error', 'The request failed; retry later.');

/** Domain errors meaning "no such thing": all answered as {@link NOT_FOUND}. */
const NOT_FOUND_ERRORS: readonly (abstract new (...arguments_: never[]) => DomainError)[] = [
  ProjectNotFoundError,
  FileNodeNotFoundError,
  ContentNotFoundError,
  ReviewItemNotFoundError,
  MemberNotFoundError,
  MainFileNotFoundError,
  UserNotFoundError,
  GitConflictNotFoundError,
];

/**
 * Builds the problem for a refused agent request.
 *
 * A `not_in_grant` refusal becomes the 404 of a missing resource, byte for byte; `claimed` is a 409,
 * `limit` a 422 unless the route says the body itself was too large (413), and every other reason a 403.
 *
 * @param refusal - The domain's refusal, with the detail the agent may show its user.
 * @param limitStatus - Status for a `limit` refusal: 413 for an oversized body, 422 (default) otherwise.
 * @returns The problem to send.
 */
export function refusalProblem(refusal: AgentRefusal, limitStatus: 413 | 422 = 422): ProblemDetailsDto {
  if (refusal.reason === 'not_in_grant') return NOT_FOUND;
  let status = 403;
  if (refusal.reason === 'claimed') status = 409;
  if (refusal.reason === 'limit') status = limitStatus;
  return {
    type: agentProblemType('refused'),
    title: 'Refused',
    status,
    detail: refusal.detail,
    refusal: { reason: refusal.reason, detail: refusal.detail },
  };
}

/** Maps who holds a region, by the names shown to everyone, and until when. */
function holderDto({ agentName, onBehalfOf, until }: ClaimHolder): { holder: ClaimHolderDto; until: string } {
  return { holder: { displayName: agentName, kind: 'agent', onBehalfOf }, until: until.toISOString() };
}

/**
 * Maps changes that did not fit, with the text now there marked as data.
 *
 * @param conflicts - The changes, by their position in the request; without a reason their text changed.
 * @returns The wire form.
 */
export function editConflictDtos(conflicts: readonly (EditConflict | ChangedAnchor)[]): EditConflictDto[] {
  return conflicts.map((conflict) => ({
    index: conflict.index,
    reason: 'reason' in conflict ? conflict.reason : 'changed',
    current: conflict.current === null ? null : untrustedText(conflict.current),
    ...('heldBy' in conflict && conflict.heldBy !== null ? holderDto(conflict.heldBy) : {}),
  }));
}

/**
 * Builds the 409 for an edit batch whose changes could not all land, listing each with the text now there.
 *
 * @param conflicts - The changes that did not land, by their position in the request.
 * @returns The problem to send.
 */
export function conflictProblem(conflicts: EditConflictDto[]): ProblemDetailsDto {
  return {
    ...problem('edit_conflict', 409, 'Edit conflict', 'Some changes no longer match the document; re-read and retry them.'),
    conflicts,
  };
}

/**
 * Builds the 410 for a question about a version nobody remembers any more.
 *
 * @param error - Carries the version the file is at now.
 * @returns The problem to send.
 */
export function versionGoneProblem(error: StaleVersionError): ProblemDetailsDto {
  const gone = problem('version_too_old', 410, 'Version too old', 'The file changed too long ago to tell how; read it again.');
  return { ...gone, currentVersion: error.currentVersion };
}

/** Maps why an edit did not change a file, or null for another error. */
function editProblem(error: DomainError): ProblemDetailsDto | null {
  if (error instanceof EditConflictError) return conflictProblem(editConflictDtos(error.conflicts));
  if (error instanceof BaseVersionRequiredError) {
    return problem('base_version_required', 428, 'Base version required', 'Say which version of the file the changes were made against.');
  }
  if (error instanceof StaleVersionError) {
    const stale = problem('version_too_old', 412, 'Version too old', 'The file changed too long ago to follow; read it again.');
    return { ...stale, currentVersion: error.currentVersion };
  }
  if (error instanceof BinaryVersionMismatchError) {
    const stale = problem('version_too_old', 412, 'Version too old', 'The file changed since you read it; read it again.');
    return { ...stale, currentVersion: error.currentVersion };
  }
  if (error instanceof DeadlineExceededError) {
    return problem('deadline_exceeded', 503, 'Deadline exceeded', 'The live document did not answer in time and nothing changed; retry shortly.');
  }
  if (error instanceof ApplyOutcomeUnknownError) {
    return problem('outcome_unknown', 504, 'Outcome unknown', 'The answer was lost, so the change may have landed; read the file again.');
  }
  return null;
}

/** Maps a file that was refused as sent, or null for another error. */
function uploadProblem(error: DomainError): ProblemDetailsDto | null {
  if (error instanceof UnsupportedMediaTypeError) {
    const refused = problem('unsupported_media_type', 415, 'Unsupported media type', 'The file was refused as sent; `reasons` says why.');
    return { ...refused, reasons: [...error.reasons] };
  }
  if (error instanceof UploadTooLargeError) {
    return refusalProblem(AgentRefusal.create('limit', `A file may have at most ${error.limitBytes} bytes.`), 413);
  }
  if (error instanceof TextTooLargeToEditError) {
    const detail =
      `Text of this format can be edited up to ${error.limitBytes} bytes. ` +
      'Upload the file as text/plain instead: it is stored as a plain file that nobody can edit here.';
    return refusalProblem(AgentRefusal.create('limit', detail), 413);
  }
  return null;
}

/** Maps why git did not do what an agent asked, or null for another error. */
function gitProblem(error: DomainError): ProblemDetailsDto | null {
  if (error instanceof NothingStagedError) return problem('nothing_to_commit', 409, 'Nothing to commit', 'The files named have no changes to commit.');
  if (error instanceof UnresolvedConflictsError) {
    return problem('git_conflict', 409, 'Git conflict', 'A git operation waits for its conflicts to be resolved by a person.');
  }
  if (error instanceof WorkingTreeMissingError) {
    return problem('git_repository_required', 409, 'Git repository required', 'The repository needs a person to attach it again.');
  }
  if (error instanceof CommitHookRejectedError) {
    return problem('commit_hook_rejected', 422, 'Commit hook rejected', 'A hook of the repository refused the commit; nothing was committed.');
  }
  return null;
}

/** Maps a change that comes too late or too early for its subject, or null for another error. */
function stateProblem(error: DomainError): ProblemDetailsDto | null {
  if (error instanceof AgentStateTransitionError || error instanceof ReviewOperationInvalidError) {
    return problem('state_conflict', 409, 'State conflict', 'The resource is no longer in a state that allows this.');
  }
  return null;
}

/**
 * Maps a domain error to its problem. Only the error's type is used; its message may hold ids or paths
 * and is never sent, except for an agent refusal, whose detail is written for the agent.
 *
 * @param error - The error a use case returned or threw.
 * @returns The problem to send; an unknown error is a generic 500.
 */
export function domainErrorProblem(error: DomainError): ProblemDetailsDto {
  if (error instanceof AgentRefusedError) return refusalProblem(error.refusal);
  if (error instanceof RegionClaimedError) {
    return { ...refusalProblem(AgentRefusal.create('claimed')), index: error.index, ...holderDto(error.heldBy) };
  }
  if (error instanceof FileGoneError) return problem('gone', 410, 'Gone', 'The file was deleted.');
  if (NOT_FOUND_ERRORS.some((type) => error instanceof type)) return NOT_FOUND;
  if (error instanceof PermissionDeniedError) return refusalProblem(AgentRefusal.create('role'));
  if (error instanceof ValidationError) {
    return problem('invalid_request', 400, 'Invalid request', 'A value in the request is not acceptable.');
  }
  if (error instanceof GitOperationInProgressError) {
    return problem('git_operation_in_progress', 409, 'Git operation in progress', 'A git operation holds the project; retry when it ends.');
  }
  if (error instanceof AgentPolicyNeedsGitError || error instanceof RepositoryNotConnectedError) {
    return problem('git_repository_required', 409, 'Git repository required', 'This needs a git repository connected to the project.');
  }
  if (error instanceof FileConflictError) {
    return problem('file_conflict', 409, 'File conflict', 'A file already exists at that path.');
  }
  if (error instanceof CollaborativeDocumentUnavailableError) {
    return problem('collaboration_unavailable', 503, 'Collaboration unavailable', 'The live document cannot be read right now; retry shortly.');
  }
  if (error instanceof AnchorsChangedError) return conflictProblem(editConflictDtos(error.changes));
  return editProblem(error) ?? uploadProblem(error) ?? gitProblem(error) ?? stateProblem(error) ?? INTERNAL_ERROR;
}

/**
 * Sends a problem with the RFC 9457 media type, marked when it carries project text.
 *
 * @param reply - Reply of the agent-interface request.
 * @param body - The problem; its `status` is also the HTTP status.
 * @returns The reply, sent.
 */
export function sendAgentProblem(reply: FastifyReply, body: ProblemDetailsDto): FastifyReply {
  if (body.conflicts?.some(({ current }) => current !== null) === true) reply.header('agent-content-trust', 'untrusted');
  return reply.status(body.status).header('content-type', PROBLEM_JSON).send(JSON.stringify(body));
}

/** Reads the HTTP status a non-domain error carries, or 500. */
function statusOf(error: FastifyError | Error): number {
  return 'statusCode' in error && typeof error.statusCode === 'number' ? error.statusCode : 500;
}

/** True for Fastify's schema-validation failure, whose message describes only the client's input. */
function isValidationFailure(error: FastifyError | Error): boolean {
  return 'validation' in error && error.validation !== undefined;
}

/**
 * Turns anything thrown inside the agent scope into a problem.
 *
 * @param error - What the route or a hook threw.
 * @param request - The request, for its logger.
 * @param reply - Reply to send the problem on.
 */
function agentErrorHandler(error: FastifyError | Error, request: FastifyRequest, reply: FastifyReply): void {
  if (error instanceof DomainError) {
    const body = domainErrorProblem(error);
    if (body.status >= 500) request.log.error({ err: error }, 'Unexpected domain error on the agent interface');
    void sendAgentProblem(reply, body);
    return;
  }
  if (error instanceof DatabaseContentionError) {
    request.log.warn({ err: error }, 'The database turned an agent request away for concurrent writes');
    reply.header('retry-after', String(BUSY_RETRY_AFTER_SECONDS));
    void sendAgentProblem(reply, problem('busy', 503, 'Busy', 'Concurrent requests held the data this one needed and nothing changed; retry shortly.'));
    return;
  }
  if (error instanceof GitWorkerTransportError) {
    request.log.warn({ err: error }, 'The git worker could not be reached from the agent interface');
    void sendAgentProblem(reply, problem('git_unavailable', 503, 'Git unavailable', 'Git cannot be reached right now; retry later.'));
    return;
  }
  const status = statusOf(error);
  if (isValidationFailure(error)) {
    void sendAgentProblem(reply, problem('invalid_request', 400, 'Invalid request', error.message));
    return;
  }
  if (status === 429) {
    reply.header('retry-after', String(extractRetryAfterSeconds(error, reply)));
    void sendAgentProblem(reply, problem('rate_limited', 429, 'Too many requests', 'Wait for the time in Retry-After.'));
    return;
  }
  if (status === 413) {
    void sendAgentProblem(reply, refusalProblem(AgentRefusal.create('limit'), 413));
    return;
  }
  if (status === 411) {
    void sendAgentProblem(reply, problem('length_required', 411, 'Length required', 'Send the file with a Content-Length header.'));
    return;
  }
  if (status === 415) {
    void sendAgentProblem(reply, problem('unsupported_media_type', 415, 'Unsupported media type', 'The request body type is not accepted here.'));
    return;
  }
  if (status >= 400 && status < 500) {
    void sendAgentProblem(reply, problem('invalid_request', status, 'Invalid request', 'The request could not be processed as sent.'));
    return;
  }
  request.log.error({ err: error }, 'Unhandled error on the agent interface');
  void sendAgentProblem(reply, INTERNAL_ERROR);
}

/**
 * Installs Problem Details error and not-found handling on the encapsulated `/agent/v1` scope. Browser
 * routes keep their own `{ error: { code, message } }` shape because the handlers stay inside the scope.
 *
 * @param scope - The encapsulated Fastify instance registered under the agent prefix.
 */
export function installAgentProblemDetails(scope: FastifyInstance): void {
  scope.setErrorHandler(agentErrorHandler);
  scope.setNotFoundHandler((_request, reply) => {
    void sendAgentProblem(reply, NOT_FOUND);
  });
}

/**
 * Sends an RFC 6749 §5.2 error from an `/oauth` endpoint, never cached.
 *
 * @param reply - Reply of the OAuth request.
 * @param status - HTTP status: 400 for most errors, 401 for `invalid_client`, 403 for `access_denied`.
 * @param error - The OAuth error code.
 * @param description - Optional human-readable explanation; never internals.
 * @returns The reply, sent.
 */
export function sendOAuthError(
  reply: FastifyReply,
  status: number,
  error: OAuthErrorCode,
  description?: string,
): FastifyReply {
  const body: OAuthErrorDto = description === undefined ? { error } : { error, error_description: description };
  return reply.status(status).header('cache-control', 'no-store').send(body);
}

/**
 * Turns anything thrown inside the `/oauth` scope into an RFC 6749 error body.
 *
 * @param error - What the route or a hook threw.
 * @param request - The request, for its logger.
 * @param reply - Reply to send the error on.
 */
function oauthErrorHandler(error: FastifyError | Error, request: FastifyRequest, reply: FastifyReply): void {
  const status = statusOf(error);
  if (isValidationFailure(error)) {
    void sendOAuthError(reply, 400, 'invalid_request', error.message);
    return;
  }
  if (error instanceof DatabaseContentionError) {
    request.log.warn({ err: error }, 'The database turned an authorization request away for concurrent writes');
    reply.header('retry-after', String(BUSY_RETRY_AFTER_SECONDS));
    void sendOAuthError(reply, 503, 'temporarily_unavailable', 'The server is busy; retry the request.');
    return;
  }
  if (status === 429) {
    reply.header('retry-after', String(extractRetryAfterSeconds(error, reply)));
    void sendOAuthError(reply, 429, 'temporarily_unavailable', 'Too many requests; wait for the time in Retry-After.');
    return;
  }
  if (!(error instanceof DomainError) && status >= 400 && status < 500) {
    void sendOAuthError(reply, 400, 'invalid_request');
    return;
  }
  request.log.error({ err: error }, 'Unhandled error on the authorization server');
  void sendOAuthError(reply, 500, 'server_error');
}

/**
 * Installs RFC 6749 error handling on the encapsulated `/oauth` scope.
 *
 * @param scope - The encapsulated Fastify instance registered under the OAuth prefix.
 */
export function installOAuthErrorHandling(scope: FastifyInstance): void {
  scope.setErrorHandler(oauthErrorHandler);
}
