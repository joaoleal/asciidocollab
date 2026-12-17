import { PrismaClient } from '@prisma/client';
import { UserId, SessionRepository } from '@asciidocollab/domain';

/** Prisma-backed implementation of the `SessionRepository` interface. */
export class PrismaSessionRepository implements SessionRepository {
  /** Creates a new PrismaSessionRepository. */
  constructor(private readonly prisma: PrismaClient) {}

  /** Deletes the session records belonging to the given user, except the one to keep, if any. */
  async deleteByUserId(userId: UserId, exceptSessionId?: string): Promise<void> {
    await this.prisma.session.deleteMany({
      where: { userId: userId.value, ...(exceptSessionId !== undefined && { sid: { not: exceptSessionId } }) },
    });
  }
}
