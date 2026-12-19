import { UserId } from '../../value-objects/ids/user-id';
import { ProjectId } from '../../value-objects/ids/project-id';
import { GitRepository } from '../../entities/git-repository';
import { GitRepositoryRepository } from '../../ports/project/git-repository.repository';
import { GitCredentialStore } from '../../ports/git/git-credential-store';
import { GitReadPort } from '../../ports/git/git-command-runner';
import { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import { Logger } from '../../ports/observability/logger';
import { DomainError } from '../../errors/domain-error';
import { ValidationError } from '../../errors/common/validation-error';
import { RepositoryNotConnectedError } from '../../errors/git/repository-not-connected';
import { requireGitRole } from './git-role-guard';
import { serverUrlField } from './git-credential-identity';
import { requirePushAccess } from './require-push-access';
import { Result } from '../../types/result';
import { RequestContext } from '../../types/request-context';
import { recordAuditSuccess } from '../audit-recording';
import { AUDIT_GIT_CREDENTIAL_ROTATED } from '../../audit-actions';

/** Everything `RotateGitCredentialUseCase.execute` needs to replace a project's stored token. */
export interface RotateGitCredentialInput {
  /** The user asking to rotate the credential. Must be the project's OWNER. */
  readonly actorId: UserId;
  /** The project whose connected repository's credential is replaced. */
  readonly projectId: ProjectId;
  /** The new plaintext access token. Encrypted before storage, never persisted or logged as-is. */
  readonly token: string;
  /**
   * The account username the new token belongs to (a Bitbucket Data Center personal token).
   * Replaces the stored one; omitted or blank clears it. Ignored by providers that take none.
   */
  readonly accountUsername?: string | null;
  /** Request origin, captured into audit metadata. */
  readonly context?: RequestContext;
}

/** What a successful rotation hands back. */
export interface RotateGitCredentialResult {
  /** The display-safe hint the store derived from the new token, or null when it has none. */
  readonly tokenHint: string | null;
}

/**
 * Replaces the access token stored for a project's connected remote — but only once the new token
 * has been proven to work: an authenticated `ls-remote` against the connected remote runs first,
 * and a token that is rejected, lacks access, or cannot be checked because the remote is
 * unreachable is refused without touching the stored one. A rotation can therefore never swap a
 * working credential for a broken one.
 *
 * A repository parked in `NEEDS_REAUTH` (its previous token was rejected by a background fetch) is
 * re-admitted as `UP_TO_DATE` once the new token verifies, so the next sweep recomputes its real
 * status; every other status is left exactly as stored.
 *
 * OWNER-gated, like connecting: the stored credential is what every collaborator's pushes run
 * under. Deliberately not held under the project's single-flight guard — the queued operations
 * decrypt the credential when they start, so replacing it mid-operation is safe, and an owner must
 * be able to repair a rejected token while an operation (a conflict awaiting resolution, say) is
 * still open. The server base URL a Bitbucket Data Center connection named is kept as stored.
 */
export class RotateGitCredentialUseCase {
  /**
   * @param gitRepositoryRepo - Reads the connected remote and re-admits a `NEEDS_REAUTH` link.
   * @param credentialStore - Encrypts and stores the verified token, and reads back its hint.
   * @param commandRunner - Runs the authenticated reachability check against the connected remote.
   * @param projectMemberRepo - Resolves the actor's role for the OWNER check.
   * @param auditLogRepo - Records an authorization denial and the successful rotation.
   * @param logger - Optional sink for best-effort audit-write failures.
   */
  constructor(
    private readonly gitRepositoryRepo: GitRepositoryRepository,
    private readonly credentialStore: GitCredentialStore,
    private readonly commandRunner: GitReadPort,
    private readonly projectMemberRepo: ProjectMemberRepository,
    private readonly auditLogRepo: AuditLogRepository,
    private readonly logger?: Logger,
  ) {}

  /**
   * Verifies the new token against the connected remote and, only if it works, stores it.
   *
   * @param input - The acting user, the project, and the new token.
   * @returns The new token's display hint on success; otherwise an `InsufficientRoleError` for a
   *   non-owner, a {@link ValidationError} for an empty token or an unusable account username, a
   *   {@link RepositoryNotConnectedError} when there is nothing to rotate, or the remote check's own
   *   refusal (token rejected or lacking access, remote unreachable or not found, host not allowed)
   *   — in every failure case the previously stored token is left in place.
   */
  async execute(input: RotateGitCredentialInput): Promise<Result<RotateGitCredentialResult, DomainError>> {
    const roleCheck = await requireGitRole(
      this.projectMemberRepo,
      this.auditLogRepo,
      { actorId: input.actorId, projectId: input.projectId, requiredRole: 'owner', context: input.context },
      this.logger,
    );
    if (!roleCheck.success) return roleCheck;

    if (input.token.length === 0) {
      return { success: false, error: new ValidationError('An access token is required') };
    }

    const existing = await this.gitRepositoryRepo.findByProjectId(input.projectId);
    if (existing === null) {
      return { success: false, error: new RepositoryNotConnectedError() };
    }

    let accountUsername: string | null;
    try {
      accountUsername = existing.provider.accountUsernameFor(input.accountUsername);
    } catch (error) {
      if (error instanceof ValidationError) return { success: false, error };
      throw error;
    }

    // The server a Data Center connection named is a property of the connection, not the token:
    // a rotation keeps it, so the new token is checked against — and stored for — the same server.
    const stored = await this.credentialStore.load(input.projectId);
    const serverUrl = stored?.serverUrl ?? null;

    const check = {
      remoteUrl: existing.remoteUrl,
      token: input.token,
      username: existing.provider.credentialUsername(accountUsername),
      ...serverUrlField(serverUrl),
    };
    const accessCheck = await this.commandRunner.checkRemoteAccess(check);
    if (!accessCheck.success) return accessCheck;
    // The same standard a connection is held to: a token that may not push is refused, and the
    // credential in use stays as it is.
    const pushCheck = await requirePushAccess(this.commandRunner, check);
    if (!pushCheck.success) return pushCheck;

    await this.credentialStore.save(input.projectId, {
      token: input.token,
      provider: existing.provider,
      createdByUserId: input.actorId,
      accountUsername,
      serverUrl,
    });

    if (existing.syncStatus === 'NEEDS_REAUTH') {
      await this.gitRepositoryRepo.save(readmitted(existing));
    }

    // Read back rather than recomputed, so the store stays the one authority on what a safe hint is.
    const record = await this.credentialStore.load(input.projectId);

    await recordAuditSuccess(
      this.auditLogRepo,
      {
        actorId: input.actorId,
        projectId: input.projectId,
        action: AUDIT_GIT_CREDENTIAL_ROTATED,
        resourceType: 'Project',
        resourceId: input.projectId.value,
        metadata: { provider: existing.provider.value, ...serverUrlField(serverUrl) },
        context: input.context,
      },
      this.logger,
    );

    return { success: true, value: { tokenHint: record?.tokenHint ?? null } };
  }
}

/** Copies a repository link with its sync status reset to `UP_TO_DATE`, every other field kept. */
function readmitted(repository: GitRepository): GitRepository {
  return new GitRepository(
    repository.id,
    repository.projectId,
    repository.provider,
    repository.remoteUrl,
    repository.credentialReference,
    repository.currentBranch,
    'UP_TO_DATE',
    repository.defaultBranch,
    repository.lastKnownRemoteHead,
    repository.lastSyncAt,
    repository.createdAt,
    repository.connectedByUserId,
  );
}
