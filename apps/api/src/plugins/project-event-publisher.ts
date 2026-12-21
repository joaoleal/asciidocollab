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
      return {
        type: event.type,
        proposalId: event.proposalId,
        grantId: event.grantId,
        suggestionIds: [...event.suggestionIds],
        reason: event.reason,
      };
    }
    case 'pending-action-changed': {
      return { type: event.type, pendingActionId: event.pendingActionId, state: event.state, grantId: event.grantId };
    }
    case 'agent-request': {
      return {
        type: event.type,
        requestId: event.requestId,
        grantId: event.grantId,
        threadId: event.threadId,
        from: { displayName: event.from.displayName, kind: event.from.kind },
        text: event.text,
      };
    }
    case 'agent-policy-changed':
    case 'agents-changed': {
      return { type: event.type };
    }
  }
}

/**
 * Reads a project stream event back as the domain event it came from, for the agent streams, which
 * filter domain events. Events only browsers act on (the file tree, the main file, git) have no domain
 * twin and give null.
 *
 * @param wire - An event from the project event bus.
 * @returns The domain event, or null.
 */
export function fromWire(wire: ProjectEventDto): ProjectEvent | null {
  switch (wire.type) {
    case 'content-changed': {
      return { type: wire.type, fileNodeId: wire.fileNodeId };
    }
    case 'review-items-changed': {
      return { type: wire.type, documentId: wire.documentId };
    }
    case 'proposal-changed': {
      return { type: wire.type, proposalId: wire.proposalId, grantId: wire.grantId, suggestionIds: wire.suggestionIds, reason: wire.reason };
    }
    case 'pending-action-changed': {
      return { type: wire.type, pendingActionId: wire.pendingActionId, state: wire.state, grantId: wire.grantId };
    }
    case 'agent-request': {
      return { type: wire.type, requestId: wire.requestId, grantId: wire.grantId, threadId: wire.threadId, from: wire.from, text: wire.text };
    }
    case 'agent-policy-changed':
    case 'agents-changed': {
      return { type: wire.type };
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
