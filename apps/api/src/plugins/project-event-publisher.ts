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

/**
 * Converts a domain event to its wire form. Every domain event has a wire twin with the same fields,
 * so this is a field-by-field copy that the compiler checks.
 *
 * @param event - The event a use case published.
 * @returns The event the project stream carries.
 */
function toWire(event: ProjectEvent): ProjectEventDto {
  switch (event.type) {
    case 'content-changed': {
      return { type: event.type, fileNodeId: event.fileNodeId };
    }
    case 'review-items-changed': {
      return { type: event.type, documentId: event.documentId };
    }
    case 'proposal-changed': {
      return { type: event.type, proposalId: event.proposalId };
    }
    case 'pending-action-changed': {
      return { type: event.type, pendingActionId: event.pendingActionId, state: event.state };
    }
    case 'agent-request': {
      return { type: event.type, requestId: event.requestId, grantId: event.grantId };
    }
    case 'agent-policy-changed': {
      return { type: event.type };
    }
  }
}

/**
 * Builds the publisher use cases call, over the in-process project event bus that feeds every
 * browser and agent stream of this API process.
 *
 * @param bus - The in-process bus every browser and agent stream of this process listens on.
 * @returns A publisher that converts each event to its wire form and emits it on the bus.
 */
export function createProjectEventPublisher(bus: FileTreeEventBus): ProjectEventPublisher {
  return {
    publish(projectId: ProjectId, event: ProjectEvent): void {
      bus.emit(projectId.value, toWire(event));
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
