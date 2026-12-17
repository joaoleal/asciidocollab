import { UserId } from '../value-objects/ids/user-id';
import { Email } from '../value-objects/identity/email';
import { Timestamps } from '../value-objects/common/timestamps';
import type { RegistrationMethod } from '../types/registration-method';

/**
 * Represents a registered user in the system.
 *
 * A user signs in with a password (`passwordHash`). `samlSubject` is reserved for the
 * planned single sign-on; nothing sets it yet.
 *
 * @invariant At least one of `passwordHash` or `samlSubject` must be non-null.
 */
export class User {
  /**
   * @throws {Error} If both `passwordHash` and `samlSubject` are null.
   */
  constructor(
    /** Unique identifier for the user. */
    public readonly id: UserId,
    /** Verified email address used for login and notifications. */
    public readonly email: Email,
    /** Human-readable display name shown in the UI. */
    public readonly displayName: string,
    /**
     * Argon2id hash of the user's password, or null for a user without one, who cannot
     * sign in until single sign-on exists. At least one of `passwordHash` or
     * `samlSubject` must be provided.
     */
    public readonly passwordHash: string | null,
    /**
     * Argon2id hashes of the last N passwords for history enforcement.
     * Oldest first. Empty array when no history exists.
     */
    public readonly passwordHistory: string[],
    /**
     * SAML subject identifier for the planned single sign-on, or null. No sign-in
     * reads it yet. At least one of `passwordHash` or `samlSubject` must be provided.
     */
    public readonly samlSubject: string | null,
    /**
     * Secret used for TOTP multi-factor authentication, or null if MFA is not
     *  enabled.
     */
    public readonly mfaSecret: string | null,
    /** Whether this user has system-wide administrator privileges. */
    public readonly isAdmin: boolean = false,
    /** Creation and last-update timestamps. Defaults to the current time. */
    public readonly timestamps: Timestamps = new Timestamps(),
    /** Whether the user's email address has been verified. */
    public readonly emailVerified: boolean = false,
    /** How this user entered the system. */
    public readonly registrationMethod: RegistrationMethod = 'SELF_REGISTERED',
    /** DiceBear style key for avatar rendering, or null for the default. */
    public readonly avatarKey: string | null = null,
    /** UI theme preference: "light", "dark", or "system". */
    public readonly appTheme: string = 'system',
  ) {
    if (!this.passwordHash && !this.samlSubject) {
      throw new Error('User must have at least one of passwordHash or samlSubject');
    }
  }

  /** @returns A defensive copy of the creation date. */
  get createdAt(): Date {
    return this.timestamps.createdAt;
  }

  /** @returns A defensive copy of the last-update date. */
  get updatedAt(): Date {
    return this.timestamps.updatedAt;
  }
}
