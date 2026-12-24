import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { ProjectEvent, ProjectEventPublisher } from '../../../src/ports/events/project-event-publisher';

/** In-memory `ProjectEventPublisher` that keeps every published event for assertions. */
export class InMemoryProjectEventPublisher implements ProjectEventPublisher {
  /** Every event in publication order, with its project id. */
  readonly published: Array<{ projectId: string; event: ProjectEvent }> = [];

  publish(projectId: ProjectId, event: ProjectEvent): void {
    this.published.push({ projectId: projectId.value, event });
  }
}
