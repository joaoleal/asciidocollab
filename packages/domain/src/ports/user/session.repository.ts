import { UserId } from '../../value-objects/ids/user-id';

/** Repository interface for managing user session records. */
export interface SessionRepository {
  /**
   * Ends the sessions of the given user: all of them, or all but one.
   *
   * @param userId - The user whose sessions should be invalidated.
   * @param exceptSessionId - The one session to keep, for a user who stays signed in where they are.
   * @returns A promise that resolves when the sessions are deleted.
   */
  deleteByUserId(userId: UserId, exceptSessionId?: string): Promise<void>;
}
