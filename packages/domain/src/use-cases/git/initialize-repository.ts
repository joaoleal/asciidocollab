import { UserId } from '../../value-objects/ids/user-id';
import { ProjectId } from '../../value-objects/ids/project-id';
import { GitOperationId } from '../../value-objects/ids/git-operation-id';
import { GitRepository } from '../../entities/git-repository';
import { GitRepositoryRepository } from '../../ports/project/git-repository.repository';
import { GitRemotePort } from '../../ports/git/git-command-runner';
import { GitOperationRepository } from '../../ports/git/git-operation-repository';
import { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import { Logger } from '../../ports/observability/logger';
import { DomainError } from '../../errors/domain-error';
import { ValidationError } from '../../errors/common/validation-error';
import { GitCommandFailedError } from '../../errors/git/git-command-failed';
import { requireGitRole } from './git-role-guard';
import { GitCredentialIdentity, resolveGitCredentialIdentity, serverUrlField } from './git-credential-identity';
import { Result } from '../../types/result';
import { RequestContext } from '../../types/request-context';
import { recordAuditSuccess } from '../audit-recording';
import { AUDIT_GIT_REPOSITORY_CONNECTED } from '../../audit-actions';
// Referenced only from this file's own JSDoc @link tags (never thrown directly here) — all five
// are raised inside GitCommandRunner.initializeAndPublish, GitOperationRepository.withGuard, or
// requireGitRole; kept imported so the links resolve.
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- doc-only reference, see comment above.
import type { GitOperationInProgressError } from '../../errors/git/git-operation-in-progress';
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- doc-only reference, see comment above.
import type { InsufficientRoleError } from '../../errors/git/insufficient-role';
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- doc-only reference, see comment above.
import type { RemoteAlreadyInitializedError } from '../../errors/git/remote-already-initialized';
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- doc-only reference, see comment above.
import type { RepositoryUnreachableError } from '../../errors/git/repository-unreachable';
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- doc-only reference, see comment above.
import type { AuthenticationFailedError } from '../../errors/git/authentication-failed';

/**
 * A remote URL this use case will accept, identical to `ConnectRepository`'s own check (a
 * defense-in-depth boundary check; the Fastify route schema and the git-worker runner each
 * validate independently before the value reaches an actual `git` invocation).
 */
const VALID_REMOTE_URL_PATTERN = /^(?:https?:\/\/|git@)[^\s;|&`$]+$/;

/** Everything `InitializeRepositoryUseCase.execute` needs to publish an existing project to a fresh remote. */
export interface InitializeRepositoryInput {
  /** The user asking to initialize and publish the project. Must be the project's OWNER. */
  readonly actorId: UserId;
  /** The project to publish. Must not already have a `GitRepository` link. */
  readonly projectId: ProjectId;
  /**
   * The id of the `GitOperation` row the worker claimed to run this execution — already `RUNNING`
   * by the time `execute` is called. Passed straight through to `withGuard`'s `excludeOperationId`
   * so the single-flight check does not treat this execution's own claimed row as a conflicting
   * active operation.
   */
  readonly operationId: GitOperationId;
  /** The git hosting provider: `'github'`, `'gitlab'`, `'bitbucket'` (Cloud), or `'bitbucket-datacenter'`. */
  readonly provider: string;
  /** The remote repository's URL. Must be empty (no commits) — a non-empty remote is refused. */
  readonly remoteUrl: string;
  /** The plaintext access token to authenticate with. Never persisted here — the route/worker hand-off owns the credential store. */
  readonly token: string;
  /** The account username stored with the credential (Bitbucket Data Center personal tokens); null/omitted otherwise. */
  readonly accountUsername?: string | null;
  /** The Bitbucket Data Center server base URL stored with the credential; required for that provider, ignored otherwise. */
  readonly serverUrl?: string | null;
  /** The branch to publish under. Defaults to `'main'` when omitted. */
  readonly branch?: string;
  /** Request origin, captured into audit metadata. */
  readonly context?: RequestContext;
}

/** What a successful initialize-and-publish hands back to its caller. */
export interface InitializeRepositoryResult {
  /** The newly created repository link, reflecting what the publish observed. */
  readonly repository: GitRepository;
}

/**
 * Runs an already-enqueued initialize to completion: initializes git on an existing (previously
 * non-git) project's working tree and publishes it to a fresh, empty remote — an initial commit of
 * the project's current files, pushed to the given remote. Refuses outright — never overwriting
 * remote history — when the remote already has any commits; the caller is expected to guide the
 * user to import/pull that remote's existing content instead (`ImportRepositoryUseCase`).
 *
 * Mirrors `ImportRepositoryUseCase`'s pre-created-row contract: `initialize` is asynchronous
 * (`202 {operationId}`, per the REST contract) because init+push is network-bound, so this runs in
 * a later worker turn, not synchronously in the route. A `GitOperation` carries only
 * `{projectId, kind, triggeredByUserId, branch}` across that hand-off — no `remoteUrl`/`provider` —
 * so the route pre-creates a `GitRepository` placeholder row (exactly as it pre-creates import's
 * `Project`/`GitRepository` rows) before ever enqueuing the operation; a worker handler loads it,
 * decrypts the stored credential, and passes both into this use case's `input`. This use case UPDATES
 * that pre-created row in place on success — it never inserts a second row — and treats the row's
 * absence as a route/enqueue bug (a `GitCommandFailedError`), not a user-facing refusal.
 *
 * OWNER-gated (data-model.md's git authorization matrix), for the same reason `ConnectRepository`
 * is: publishing to a remote grants every future EDITOR collaborator the ability to push under this
 * credential, so only the project's OWNER may establish it. The route (defense-in-depth) is
 * expected to gate the same way before ever pre-creating the placeholder row or enqueuing.
 *
 * All-or-nothing: the pre-created row is written back to its connected state only after
 * `GitCommandRunner.initializeAndPublish` succeeds. Any adapter failure — the remote already has
 * commits, is unreachable, rejects the credential, or any other git-command failure — leaves the
 * placeholder row untouched and records no success audit entry; cleaning it up (or leaving it
 * retryable) is the worker handler's job, mirroring import's abandoned-run handling.
 */
export class InitializeRepositoryUseCase {
  /**
   * @param gitRepositoryRepo - Loads the pre-created placeholder link and writes it back completed.
   * @param commandRunner - Runs the atomic init → remote-add → initial-commit → push sequence
   *   against the remote.
   * @param gitOperationRepo - Single-flight guard so an initialize cannot race another git action.
   * @param projectMemberRepo - Resolves the actor's role for the authorization check.
   * @param auditLogRepo - Records the authorization denial and the successful publish.
   * @param logger - Optional sink for best-effort audit-write failures.
   */
  constructor(
    private readonly gitRepositoryRepo: GitRepositoryRepository,
    private readonly commandRunner: GitRemotePort,
    private readonly gitOperationRepo: GitOperationRepository,
    private readonly projectMemberRepo: ProjectMemberRepository,
    private readonly auditLogRepo: AuditLogRepository,
    private readonly logger?: Logger,
  ) {}

  /**
   * Initializes and publishes the project to the given remote.
   *
   * @param input - The acting user, the project, and the remote/credential to publish to (the
   *   remote/provider are expected to match the pre-created row's own fields — the worker handler
   *   reads them off that row and passes them straight through).
   * @returns The updated repository link on success; a typed refusal otherwise —
   *   {@link InsufficientRoleError} when the actor is not the project's OWNER, a
   *   {@link ValidationError} for an unrecognized provider or malformed remote URL, a
   *   {@link GitCommandFailedError} when no pre-created repository link exists for the project (a
   *   route/enqueue bug) or for any other git-command failure,
   *   {@link RemoteAlreadyInitializedError} when the remote already has commits,
   *   {@link RepositoryUnreachableError}/{@link AuthenticationFailedError} when the publish fails to
   *   reach or authenticate against the remote, or {@link GitOperationInProgressError} when another
   *   git action is already in flight for this project.
   */
  async execute(
    input: InitializeRepositoryInput,
  ): Promise<Result<InitializeRepositoryResult, DomainError>> {
    const roleCheck = await requireGitRole(
      this.projectMemberRepo,
      this.auditLogRepo,
      {
        actorId: input.actorId,
        projectId: input.projectId,
        requiredRole: 'owner',
        context: input.context,
      },
      this.logger,
    );
    if (!roleCheck.success) return roleCheck;

    const identity = resolveGitCredentialIdentity(input.provider, input.accountUsername, input.serverUrl, input.remoteUrl);
    if (!identity.success) return identity;

    if (!VALID_REMOTE_URL_PATTERN.test(input.remoteUrl)) {
      return {
        success: false,
        error: new ValidationError(`Invalid Git remote URL: ${input.remoteUrl}`),
      };
    }

    // The route pre-creates this placeholder row before ever enqueuing the operation (the only
    // no-migration way to carry `remoteUrl`/`provider` across the enqueue boundary to this later
    // worker turn — a `GitOperation` carries neither). Its absence here is a bug in that hand-off,
    // not a user-facing refusal, and nothing has been written yet for a failure at this point to
    // clean up.
    const existing = await this.gitRepositoryRepo.findByProjectId(input.projectId);
    if (existing === null) {
      return {
        success: false,
        error: new GitCommandFailedError(
          `No pre-created repository link exists for project ${input.projectId.value}`,
        ),
      };
    }

    const guarded = await this.gitOperationRepo.withGuard(
      input.projectId,
      () => this.publishWhileGuarded(input, identity.value, existing),
      input.operationId,
    );
    // `withGuard` wraps the inner Result in its own Result (its failure is
    // `GitOperationInProgressError`, a peer of the inner step's own refusals) — unwrap so callers
    // see one flat Result regardless of which layer refused.
    return guarded.success ? guarded.value : guarded;
  }

  /**
   * Runs the atomic publish and, on success only, writes the pre-created repository link back to
   * its connected state — the part of the flow held under the project's single-flight guard. On
   * any adapter failure, the placeholder row is left exactly as it was: no success audit either.
   */
  private async publishWhileGuarded(
    input: InitializeRepositoryInput,
    identity: GitCredentialIdentity,
    existing: GitRepository,
  ): Promise<Result<InitializeRepositoryResult, DomainError>> {
    const { provider } = identity;
    const publishResult = await this.commandRunner.initializeAndPublish(input.projectId, {
      remoteUrl: input.remoteUrl,
      token: input.token,
      username: identity.username,
      ...serverUrlField(identity.serverUrl),
      branch: input.branch,
    });
    if (!publishResult.success) return publishResult;

    // Reuses the loaded row's own id, provider, remote URL, and credential reference — the link
    // itself already exists; this write is what completes it with what the publish observed.
    const updatedRepository = new GitRepository(
      existing.id,
      existing.projectId,
      existing.provider,
      existing.remoteUrl,
      existing.credentialReference,
      publishResult.value.defaultBranch,
      'UP_TO_DATE',
      publishResult.value.defaultBranch,
      publishResult.value.headCommit,
      new Date(),
      existing.createdAt,
      existing.connectedByUserId,
    );
    await this.gitRepositoryRepo.save(updatedRepository);

    await recordAuditSuccess(
      this.auditLogRepo,
      {
        actorId: input.actorId,
        projectId: input.projectId,
        action: AUDIT_GIT_REPOSITORY_CONNECTED,
        resourceType: 'GitRepository',
        resourceId: updatedRepository.id.value,
        metadata: { provider: provider.value, ...serverUrlField(identity.serverUrl) },
        context: input.context,
      },
      this.logger,
    );

    return { success: true, value: { repository: updatedRepository } };
  }
}
