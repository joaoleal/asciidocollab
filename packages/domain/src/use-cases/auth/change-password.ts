import type { EndAgentGrant } from '../../services/end-agent-grant';
import { UserId } from '../../value-objects/ids/user-id';
import { UserRepository } from '../../ports/user/user.repository';
import { DomainError } from '../../errors/domain-error';
import { InvalidPasswordError } from '../../errors/auth/invalid-password';
import { PasswordReuseError } from '../../errors/auth/password-reuse';
import { ValidationError } from '../../errors/common/validation-error';
import { PasswordPolicy, validatePassword } from '../../value-objects/identity/password-policy';
import { Result } from '../../types/result';
import { PasswordHasher } from '../../services/password-hasher';
import { BreachChecker } from '../../services/breach-checker';
import { SessionRepository } from '../../ports/user/session.repository';
import { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import { RequestContext } from '../../types/request-context';
import { Logger } from '../../ports/observability/logger';
import { recordAuditSuccess } from '../audit-recording';
import { AUDIT_AUTH_PASSWORD_CHANGED } from '../../audit-actions';

/** Result returned on successful password change. */
export interface ChangePasswordResult {
  /** The user whose password was changed. */
  userId: UserId;
}

/**
 * Changes a user's password after verifying the current password.
 *
 * Validates current password, validates new password against policy,
 * checks password history, checks for breached passwords, updates the hash,
 * rotates history, and ends the user's other sessions: whoever knew the old
 * password may be signed in on one of them.
 */
export class ChangePasswordUseCase {
  /**
   * @param userRepo - Repository for user persistence.
   * @param passwordHasher - Service for password hashing and verification.
   * @param passwordPolicy - Password policy to validate the new password against.
   * @param breachChecker - Service to check if a password appears in breach databases.
   * @param auditLogRepo - Repository the change is recorded in.
   * @param sessionRepo - Repository used to end the user's other sessions.
   * @param endAgentGrant - Revokes every agent grant of the user, closing streams and notifying them.
   * @param logger - Reports an audit entry that could not be written.
   */
  constructor(
    private readonly userRepo: UserRepository,
    private readonly passwordHasher: PasswordHasher,
    private readonly passwordPolicy: PasswordPolicy,
    private readonly breachChecker: BreachChecker,
    private readonly auditLogRepo: AuditLogRepository,
    private readonly sessionRepo: SessionRepository,
    private readonly endAgentGrant: EndAgentGrant,
    private readonly logger?: Logger,
  ) {}

  /**
   * Changes the user's password.
   *
   * @param userId - The ID of the user changing their password.
   * @param currentPassword - The user's current plaintext password.
   * @param newPassword - The new plaintext password to set.
   * @param historyDepth - Maximum number of previous passwords to retain.
   * @param currentSessionId - The session the change is made from, the only one that stays signed in.
   * @param context - Where the request came from, for the audit entry.
   * @returns Success with userId, or a DomainError for validation failure, invalid password, or reuse.
   */
  async execute(
    userId: UserId,
    currentPassword: string,
    newPassword: string,
    historyDepth: number,
    currentSessionId: string,
    context?: RequestContext,
  ): Promise<Result<ChangePasswordResult, DomainError>> {
    const validationError = validatePassword(newPassword, this.passwordPolicy);
    if (validationError) {
      return { success: false, error: new ValidationError(validationError) };
    }

    const user = await this.userRepo.findById(userId);

    if (!user || !user.passwordHash) {
      return {
        success: false,
        error: new InvalidPasswordError('Current password is incorrect'),
      };
    }

    const currentPasswordValid = await this.passwordHasher.verify(user.passwordHash, currentPassword);
    if (!currentPasswordValid) {
      return {
        success: false,
        error: new InvalidPasswordError('Current password is incorrect'),
      };
    }

    const isReused = await Promise.all(
      user.passwordHistory.map((hash) => this.passwordHasher.verify(hash, newPassword)),
    );
    if (isReused.some(Boolean)) {
      return {
        success: false,
        error: new PasswordReuseError('Cannot reuse recent passwords'),
      };
    }

    let breached = false;
    try {
      breached = await this.breachChecker.isBreached(newPassword);
    } catch {
      // Breach check failure is non-blocking - allow password change to proceed
    }

    if (breached) {
      return {
        success: false,
        error: new ValidationError('New password has been found in a data breach'),
      };
    }

    const newPasswordHash = await this.passwordHasher.hash(newPassword);
    const updatedHistory = [...user.passwordHistory, user.passwordHash].slice(-historyDepth);

    const updatedUser = user.with({ passwordHash: newPasswordHash, passwordHistory: updatedHistory });
    // A changed password ends every agent's access too: the old one may be how an agent was let in. Ended before
    // the change is stored, since a failure here can then be retried with the same password. When another change wins the save below, the agents
    // are disconnected for nothing; they connect again, which is safer than an agent outliving the password.
    const origin = { actorId: userId, ...(context === undefined ? {} : { context }) };
    await this.endAgentGrant.revokeAllForUser(userId, 'PASSWORD_CHANGED', origin);
    if (!(await this.userRepo.saveChanges(user, updatedUser))) {
      return { success: false, error: new InvalidPasswordError('Current password is incorrect') };
    }
    await this.sessionRepo.deleteByUserId(userId, currentSessionId);
    // Again, for an agent that was let in between the two.
    await this.endAgentGrant.revokeAllForUser(userId, 'PASSWORD_CHANGED', origin);

    // Best-effort: the password change already committed before the audit write, so an
    // audit-store failure must NOT surface as the result (the failure reason must stay
    // business-only). Swallowed but kept observable via the logger.
    await recordAuditSuccess(this.auditLogRepo, {
      actorId: userId,
      projectId: null,
      action: AUDIT_AUTH_PASSWORD_CHANGED,
      resourceType: 'User',
      resourceId: userId.value,
      context,
    }, this.logger);

    return {
      success: true,
      value: { userId: user.id },
    };
  }
}
