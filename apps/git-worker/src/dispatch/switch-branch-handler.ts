import type {
  AuditLogRepository,
  CollaborationSessionRepository,
  CollaborativeContentReader,
  DocumentRepository,
  DomainError,
  FileChangeReconciler,
  FileNodeRepository,
  GitCommandRunner,
  GitOperation,
  GitOperationRepository,
  GitRepositoryRepository,
  Logger,
  ProjectMemberRepository,
} from '@asciidocollab/domain';
import type { GitFetchInput, ProjectId, Result } from '@asciidocollab/domain';
import {
  AuthenticationFailedError,
  LandingUnfinishedError,
  RepositoryHasReservedNamesError,
  RepositoryUnreachableError,
  SwitchBranchUseCase,
} from '@asciidocollab/domain';
import type { GitErrorCode } from '@asciidocollab/shared';
import type { GitOperationOutcome } from './git-operation-dispatcher.js';
import { landedOutcome, leaveUnfinished, pickUpInterruptedLanding } from './interrupted-landing.js';
import type { DecryptedCredential } from './decrypted-credential.js';
import { egressRefusalCode } from './egress-refusal-code.js';
import { remoteRefusalCode } from './remote-refusal-code.js';

/** Decrypts the project's stored credential at execution time, for the large-file download before a checkout. */
export interface SwitchCredentialSource {
  /**
   * Decrypts the stored credential. Never logged.
   *
   * @param projectId - The project whose stored credential to decrypt.
   * @returns The plaintext credential, or null when the project has none stored.
   */
  loadDecrypted(projectId: ProjectId): Promise<DecryptedCredential | null>;
}

/**
 * Downloads the Large File Storage objects a branch references before it is checked out — the one
 * networked step of a switch, since the checkout itself runs offline for LFS.
 */
export interface LargeFilePrefetcher {
  /**
   * Fills the local LFS store for a branch before its checkout, with the credential and egress pin.
   *
   * @param projectId - The project whose local LFS store to fill.
   * @param input - The remote, the credential, and the branch about to be checked out.
   * @returns Success once every object the branch references is local (or none is needed).
   */
  fetchLargeFilesForBranch(projectId: ProjectId, input: GitFetchInput): Promise<Result<void, DomainError>>;
}

/** Safe, typed error code recorded when a claimed BRANCH_SWITCH operation carries no target branch — a route/enqueue bug, not a user-facing refusal. */
export const SWITCH_BRANCH_MISSING_ERROR_CODE = 'SWITCH_BRANCH_MISSING';

/** Safe, typed error code recorded for any switch failure. Carries no internal detail. */
export const SWITCH_FAILED_ERROR_CODE = 'SWITCH_FAILED';

/** Every dependency `createSwitchBranchHandler` closes over to run a `BRANCH_SWITCH` operation. */
export interface SwitchBranchHandlerDeps {
  /** Resolves the actor's role for the use case's own defense-in-depth authorization check. */
  projectMemberRepository: ProjectMemberRepository;
  /** Records an authorization denial to the audit trail. Not used on the success path — the run loop records the terminal SUCCEEDED transition for an async op. */
  auditLogRepository: AuditLogRepository;
  /** Loads the project's repository link (for its current branch) and writes it back after the switch. */
  gitRepositoryRepository: GitRepositoryRepository;
  /** Records a `GitConflict` per conflicting file on a conflicted switch. */
  gitOperationRepository: GitOperationRepository;
  /** Runs the actual checkout. */
  commandRunner: GitCommandRunner;
  /** Resolves an open document's file node to build its pre-switch flush entry. */
  fileNodeRepository: FileNodeRepository;
  /** Resolves an active session's document (and its file node) for the flush. */
  documentRepository: DocumentRepository;
  /** Reads a document's current live text for the flush. */
  collaborativeContentReader: CollaborativeContentReader;
  /** Names the documents with an active collaborative session to flush before the switch. */
  collaborationSessionRepository: CollaborationSessionRepository;
  /** Lands a clean switch's change-set into the project. */
  reconciler: FileChangeReconciler;
  /** Decrypts the stored credential for the large-file download. */
  credentialSource: SwitchCredentialSource;
  /** Downloads the target branch's large files before the checkout. */
  largeFiles: LargeFilePrefetcher;
  /** Optional sink for best-effort failures that must stay visible. */
  logger?: Logger;
}

/**
 * Maps a failed switch's typed domain error to a safe, non-internal wire code. The checkout itself
 * is local, so its failures (a role refusal, a disconnected repository, a live-content flush failure,
 * a checkout command failure) collapse to one stable code, never the error's own message, which may
 * describe internals. Only the large-file download before it reaches the network, so only its
 * reachability, credential and egress refusals get their own codes.
 */
function mapSwitchErrorToCode(error: DomainError): string {
  const egressCode = egressRefusalCode(error);
  if (egressCode !== null) return egressCode;
  const refusalCode = remoteRefusalCode(error);
  if (refusalCode !== null) return refusalCode;
  if (error instanceof RepositoryHasReservedNamesError) {
    const code: GitErrorCode = 'repository_has_reserved_names';
    return code;
  }
  if (error instanceof RepositoryUnreachableError) {
    const code: GitErrorCode = 'repository_unreachable';
    return code;
  }
  if (error instanceof AuthenticationFailedError) {
    const code: GitErrorCode = 'authentication_failed';
    return code;
  }
  return SWITCH_FAILED_ERROR_CODE;
}

/**
 * Downloads the target branch's large files before the use case checks it out. Skipped when there
 * is nothing to switch (no repository, or already on the branch) and when no credential is stored —
 * the checkout then runs exactly as before and fails offline if it needs an object it does not have.
 *
 * @returns The download's failure, or null when the switch may go ahead.
 */
async function prefetchLargeFiles(
  deps: SwitchBranchHandlerDeps,
  operation: GitOperation,
  targetBranch: string,
): Promise<DomainError | null> {
  const gitRepository = await deps.gitRepositoryRepository.findByProjectId(operation.projectId);
  if (gitRepository === null || gitRepository.currentBranch === targetBranch) return null;
  const credential = await deps.credentialSource.loadDecrypted(operation.projectId);
  if (credential === null) return null;
  const fetched = await deps.largeFiles.fetchLargeFilesForBranch(operation.projectId, {
    remoteUrl: gitRepository.remoteUrl,
    token: credential.token,
    username: gitRepository.provider.credentialUsername(credential.accountUsername),
    serverUrl: credential.serverUrl,
    branch: targetBranch,
  });
  return fetched.success ? null : fetched.error;
}

/**
 * Builds the `BRANCH_SWITCH` `GitOperationHandler`: runs `SwitchBranchUseCase` against the
 * project's connected `GitRepository` row.
 *
 * What an earlier run left half-done is finished first, without asking for anything. The use case's
 * checkout is local and takes no token. Its one networked prerequisite runs here
 * first: the target branch's Large File Storage objects are downloaded with the stored credential
 * (and the egress pin), because the checkout smudges them offline. A switch left in conflict is reported as `awaitingConflict`, an
 * expected outcome of a switch, not a failure; the run loop maps it to the `AWAITING_CONFLICT`
 * transition without auditing.
 *
 * @param deps - The adapters (real, in the composition root; fakes, in tests) to run the switch with.
 * @returns A `GitOperationHandler` ready to register under the `BRANCH_SWITCH` `GitOperationKind`.
 */
export function createSwitchBranchHandler(
  deps: SwitchBranchHandlerDeps,
): (operation: GitOperation) => Promise<GitOperationOutcome> {
  const switchBranch = new SwitchBranchUseCase(
    deps.projectMemberRepository,
    deps.auditLogRepository,
    deps.gitRepositoryRepository,
    deps.gitOperationRepository,
    deps.commandRunner,
    deps.fileNodeRepository,
    deps.documentRepository,
    deps.collaborativeContentReader,
    deps.collaborationSessionRepository,
    deps.reconciler,
    deps.logger,
  );

  return async function switchBranchHandler(operation: GitOperation): Promise<GitOperationOutcome> {
    const targetBranch = operation.branch;
    if (targetBranch === null || targetBranch.length === 0) {
      // A claimed switch that carries no target branch is a route/enqueue bug, but the operation must
      // still reach a terminal state rather than throw.
      return { kind: 'failed', errorCode: SWITCH_BRANCH_MISSING_ERROR_CODE };
    }

    const landing = await pickUpInterruptedLanding({
      operation,
      resume: (input) => switchBranch.resume({ ...input, targetBranch }),
      errorCodeFor: mapSwitchErrorToCode,
      logger: deps.logger,
    });
    if ('outcome' in landing) return landing.outcome;
    if (landing.found?.status === 'switched') return landedOutcome(landing.found.anomalies);

    const largeFileFailure = await prefetchLargeFiles(deps, operation, targetBranch);
    if (largeFileFailure !== null) {
      return { kind: 'failed', errorCode: mapSwitchErrorToCode(largeFileFailure) };
    }

    const result = await switchBranch.execute({
      actorId: operation.triggeredByUserId,
      projectId: operation.projectId,
      operationId: operation.id,
      targetBranch,
      // Always preserve the author's in-progress edits across the switch: a queued switch has no way
      // to carry a per-request "keep my edits" choice (the persisted operation has no such field), and
      // silently discarding live work would be the unsafe default. On a tree with nothing flushed the
      // runner's stash step is a no-op, so this costs nothing when there is nothing to preserve.
      stashLocal: true,
    });

    if (!result.success) {
      if (result.error instanceof LandingUnfinishedError) return leaveUnfinished(operation);
      return { kind: 'failed', errorCode: mapSwitchErrorToCode(result.error) };
    }

    if (result.value.status === 'awaiting_conflict') {
      return { kind: 'awaitingConflict' };
    }

    return landedOutcome(result.value.anomalies);
  };
}
