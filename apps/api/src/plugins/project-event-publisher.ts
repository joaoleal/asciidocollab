import fp from 'fastify-plugin';
import type { FastifyInstance } from 'fastify';
import type { ProjectEvent, ProjectEventPublisher, ProjectId } from '@asciidocollab/domain';
import type { ProjectEventDto } from '@asciidocollab/shared';
import type { FileTreeEventBus } from './file-tree-event-bus';

declare module 'fastify' {
  interface FastifyInstance {
    projectEvents: ProjectEventPublisher;
  }
}

/** The events that carry something meant for agent streams; browsers get the rest. */
type WordedEvent = Extract<ProjectEvent, { type: 'proposal-changed' | 'agent-request' | 'agents-changed' }>;

/** What the project event bus carries: every browser event, some with a part only agent streams act on. */
export type ProjectBusEvent = Exclude<ProjectEventDto, { type: WordedEvent['type'] }> | WordedEvent;

/**
 * Writes an event as browsers receive it: a request's text, who asked, and a rejection's reason are left
 * out, since every member's browser hears the event and only the agent it addresses needs them.
 *
 * @param event - An event from the project event bus.
 * @returns The event with identifiers only.
 */
export function toBrowserEvent(event: ProjectBusEvent): ProjectEventDto {
  switch (event.type) {
    case 'proposal-changed': {
      return { type: event.type, proposalId: event.proposalId, grantId: event.grantId, suggestionIds: [...event.suggestionIds] };
    }
    case 'agent-request': {
      return { type: event.type, requestId: event.requestId, grantId: event.grantId, threadId: event.threadId };
    }
    case 'agents-changed': {
      return { type: event.type };
    }
    default: {
      return event;
    }
  }
}

/**
 * Reads an event of the bus as the domain event it is, for the agent streams, which filter domain
 * events. Events only browsers act on (the file tree, the main file, git) have no domain twin and give
 * null.
 *
 * @param event - An event from the project event bus.
 * @returns The domain event, or null.
 */
export function toDomainEvent(event: ProjectBusEvent): ProjectEvent | null {
  switch (event.type) {
    case 'content-changed':
    case 'review-items-changed':
    case 'proposal-changed':
    case 'pending-action-changed':
    case 'agent-request':
    case 'agent-policy-changed':
    case 'agents-changed':
    case 'agent-file-changed':
    case 'members-changed': {
      return event;
    }
    default: {
      return null;
    }
  }
}

/**
 * Builds the publisher use cases call, over the in-process project event bus that feeds every
 * browser and agent stream of this API process.
 *
 * @param bus - The in-process bus every browser and agent stream of this process listens on.
 * @returns A publisher that emits each event on the bus.
 */
export function createProjectEventPublisher(bus: FileTreeEventBus): ProjectEventPublisher {
  return {
    publish(projectId: ProjectId, event: ProjectEvent): void {
      bus.emit(projectId.value, event);
    },
  };
}

/** Decorates `app.projectEvents`; registered after the project event bus it publishes on. */
export const projectEventPublisherPlugin = fp(
  async function (app: FastifyInstance) {
    app.decorate('projectEvents', createProjectEventPublisher(app.fileTreeEventBus));
  },
  { name: 'project-event-publisher', dependencies: ['file-tree-event-bus'] },
);
