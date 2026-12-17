import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import type { ProjectContentWrites, ProjectId } from '@asciidocollab/domain';

/** How long an announced write counts without being renewed: what a process that died costs git. */
const ANNOUNCED_FOR_MS = 30_000;

/** How often a write that is still running renews its announcement. */
const RENEW_EVERY_MS = 5000;

/** How often git looks whether the writes it waits for are over. */
const POLL_EVERY_MS = 100;

/**
 * Announces writes to a project's files as rows of `ProjectContentWrite`, so that processes sharing the
 * files can wait for each other. Every statement commits on its own and none keeps a row locked, so neither
 * side can block the other's transactions; expiry compares application clocks, as the other leases do.
 */
export class PrismaProjectContentWrites implements ProjectContentWrites {
  /** @param prisma - The client the announcements are read and written through. */
  constructor(private readonly prisma: Pick<PrismaClient, 'projectContentWrite'>) {}

  /**
   * Announces a write for as long as it runs.
   *
   * @param projectId - The project whose files are written.
   * @param write - Looks whether it may write, and writes.
   * @returns What `write` returns.
   * @throws {Error} If the write can not be announced, in which case it has not begun; or whatever `write` throws.
   */
  async during<T>(projectId: ProjectId, write: () => Promise<T>): Promise<T> {
    const id = randomUUID();
    await this.prisma.projectContentWrite.create({ data: { id, projectId: projectId.value, expiresAt: announcedUntil() } });
    const renewal = setInterval(() => {
      this.prisma.projectContentWrite
        .updateMany({ where: { id }, data: { expiresAt: announcedUntil() } })
        .catch(ignoreUpkeepFailure);
    }, RENEW_EVERY_MS);
    renewal.unref();
    try {
      return await write();
    } finally {
      clearInterval(renewal);
      await this.prisma.projectContentWrite.deleteMany({ where: { id } }).catch(ignoreUpkeepFailure);
    }
  }

  /**
   * Waits for the writes that are announced at the moment of the call.
   *
   * @param projectId - The project git is about to work in.
   * @param timeoutMs - The longest to wait.
   * @returns True once they are over; false when the time ran out first.
   * @throws {Error} If the database does not answer.
   */
  async areFinished(projectId: ProjectId, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    const announced = await this.prisma.projectContentWrite.findMany({
      where: { projectId: projectId.value },
      select: { id: true },
    });
    const ids = announced.map(({ id }) => id);
    while (ids.length > 0) {
      const running = await this.prisma.projectContentWrite.count({ where: { id: { in: ids }, expiresAt: { gt: new Date() } } });
      if (running === 0) {
        // What is left of them belongs to a process that died.
        await this.prisma.projectContentWrite.deleteMany({ where: { id: { in: ids } } }).catch(ignoreUpkeepFailure);
        return true;
      }
      if (Date.now() >= deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, POLL_EVERY_MS));
    }
    return true;
  }
}

function announcedUntil(): Date {
  return new Date(Date.now() + ANNOUNCED_FOR_MS);
}

/**
 * Swallows a failed renewal or removal. The write itself is what its caller has to hear about, and an
 * announcement that stays behind stops counting by itself.
 */
function ignoreUpkeepFailure(): void {}
