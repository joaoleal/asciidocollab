import { AUDIT_AUTH_REAUTHENTICATED } from '../../audit-actions';
import { InvalidPasswordError } from '../../errors/auth/invalid-password';
import type { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import type { AuthAttemptTelemetryRepository } from '../../ports/admin/auth-attempt-telemetry.repository';
import type { Logger } from '../../ports/observability/logger';
import type { UserRepository } from '../../ports/user/user.repository';
import type { PasswordHasher } from '../../services/password-hasher';
import type { RequestContext } from '../../types/request-context';
import type { Result } from '../../types/result';
import type { UserId } from '../../value-objects/ids/user-id';
import { recordAuditSuccess } from '../audit-recording';
import { RecordFailedSignInUseCase } from './record-failed-sign-in';

/** What checking a signed-in person's password again reads and records. */
export interface ReauthenticateDependencies {
  /** The person's account. */
  readonly users: Pick<UserRepository, 'findById'>;
  /** Checks the password. */
  readonly passwordHasher: PasswordHasher;
  /** Where a success is recorded. */
  readonly auditLog: AuditLogRepository;
  /** Where a failure is counted, as a failed sign-in is. */
  readonly failedSignIns: AuthAttemptTelemetryRepository;
  /** Sink for a record that failed. */
  readonly logger?: Logger;
}

/** One password entry of a signed-in person. */
export interface ReauthenticateInput {
  /** The signed-in person. */
  readonly userId: UserId;
  /** What they entered. */
  readonly password: string;
  /** The request origin. */
  readonly context: RequestContext;
  /** When the entry happened. */
  readonly now: Date;
  /** Window in which failed entries are counted together, in milliseconds. */
  readonly windowSizeMs: number;
}

/**
 * Checks the password of a person who is signed in already, before a decision that needs it, such as
 * approving an agent's push. A wrong password counts as a failed sign-in.
 */
export class ReauthenticateUseCase {
  /**
   * @param dependencies - The accounts, the hasher and the records.
   */
  constructor(private readonly dependencies: ReauthenticateDependencies) {}

  /**
   * Checks the password.
   *
   * @param input - Who entered what, from where and when.
   * @returns When the password was confirmed, or that it was wrong.
   * @throws {Error} Only on a storage failure of the account.
   */
  async execute(input: ReauthenticateInput): Promise<Result<Date, InvalidPasswordError>> {
    const { users, passwordHasher, auditLog, failedSignIns, logger } = this.dependencies;
    const { userId, password, context, now, windowSizeMs } = input;
    const user = await users.findById(userId);
    const valid = user?.passwordHash !== null && user?.passwordHash !== undefined && (await passwordHasher.verify(user.passwordHash, password));
    if (user === null || !valid) {
      if (user !== null) {
        try {
          await new RecordFailedSignInUseCase(failedSignIns).execute({ identifier: user.email, context, now, windowSizeMs });
        } catch (error) {
          logger?.warn('failed to record a failed password entry', { error });
        }
      }
      return { success: false, error: new InvalidPasswordError('The password is not right') };
    }
    await recordAuditSuccess(
      auditLog,
      { actorId: userId, projectId: null, action: AUDIT_AUTH_REAUTHENTICATED, resourceType: 'User', resourceId: userId.value, context },
      logger,
    );
    return { success: true, value: now };
  }
}
