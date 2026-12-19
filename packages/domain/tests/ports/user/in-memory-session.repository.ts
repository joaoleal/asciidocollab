import { UserId } from '../../../src/value-objects/ids/user-id';
import { SessionRepository } from '../../../src/ports/user/session.repository';

export class InMemorySessionRepository implements SessionRepository {
  readonly deletedUserIds: string[] = [];
  /** Owner of each live session, by session ID. A test adds the sessions it needs. */
  readonly sessions = new Map<string, string>();

  async deleteByUserId(userId: UserId, exceptSessionId?: string): Promise<void> {
    this.deletedUserIds.push(userId.value);
    for (const [sessionId, owner] of this.sessions) {
      if (owner === userId.value && sessionId !== exceptSessionId) this.sessions.delete(sessionId);
    }
  }
}
