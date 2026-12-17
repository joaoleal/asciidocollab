import type { PrismaClient } from '@prisma/client';
import { CONTENT_CHANGING_GIT_OPERATION_KINDS, type GitContentChangeMonitor, type ProjectId } from '@asciidocollab/domain';

/**
 * Reads from the database whether git is at work in a project's files, for a process that shares those
 * files with the git worker. Two things say so: a content-changing operation that is `RUNNING`, and a
 * live guard lease, which is all a synchronous action such as a discard or an undo leaves.
 */
export class PrismaGitContentChangeMonitor implements GitContentChangeMonitor {
  /** @param prisma - The client the operations and leases are read through. */
  constructor(private readonly prisma: Pick<PrismaClient, 'gitOperation' | 'gitProjectLock'>) {}

  /**
   * Looks for either sign.
   *
   * @param projectId - The project whose files to ask about.
   * @returns True while git may be changing them.
   * @throws {Error} If the database does not answer.
   */
  async isChangingContent(projectId: ProjectId): Promise<boolean> {
    const [operation, lease] = await Promise.all([
      this.prisma.gitOperation.findFirst({
        where: { projectId: projectId.value, state: 'RUNNING', kind: { in: [...CONTENT_CHANGING_GIT_OPERATION_KINDS] } },
        select: { id: true },
      }),
      this.prisma.gitProjectLock.findFirst({
        where: { projectId: projectId.value, expiresAt: { gt: new Date() } },
        select: { projectId: true },
      }),
    ]);
    return operation !== null || lease !== null;
  }
}
