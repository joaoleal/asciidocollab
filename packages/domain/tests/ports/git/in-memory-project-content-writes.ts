import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { ProjectContentWrites } from '../../../src/ports/git/project-content-writes';

/** In-memory `ProjectContentWrites` that counts the writes announced per project, for assertions. */
export class InMemoryProjectContentWrites implements ProjectContentWrites {
  private readonly announced = new Map<string, number>();

  async during<T>(projectId: ProjectId, write: () => Promise<T>): Promise<T> {
    const key = projectId.value;
    this.announced.set(key, (this.announced.get(key) ?? 0) + 1);
    try {
      return await write();
    } finally {
      this.announced.set(key, (this.announced.get(key) ?? 1) - 1);
    }
  }

  async areFinished(projectId: ProjectId): Promise<boolean> {
    return this.inFlight(projectId) === 0;
  }

  /**
   * @param projectId - The project.
   * @returns How many writes are announced for it right now.
   */
  inFlight(projectId: ProjectId): number {
    return this.announced.get(projectId.value) ?? 0;
  }
}
