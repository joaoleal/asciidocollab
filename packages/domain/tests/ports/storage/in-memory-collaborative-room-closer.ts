import { CollaborativeRoomCloser } from '../../../src/ports/storage/collaborative-room-closer';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { Result } from '../../../src/types/result';

/** In-memory {@link CollaborativeRoomCloser} that records every closed project and answers as it is told. */
export class InMemoryCollaborativeRoomCloser implements CollaborativeRoomCloser {
  /** Every project whose sessions were to be ended, in call order. */
  readonly closedProjects: ProjectId[] = [];

  /** @param answer - Gives each call's outcome, so a test can refuse, throw or never answer. */
  constructor(private readonly answer: () => Promise<Result<void, Error>> = async () => ({ success: true, value: undefined })) {}

  async closeProject(projectId: ProjectId): Promise<Result<void, Error>> {
    this.closedProjects.push(projectId);
    return this.answer();
  }
}
