import fp from 'fastify-plugin';
import type { FastifyInstance } from 'fastify';
import pino from 'pino';
import type { ProjectBusEvent } from './project-event-publisher';

type Listener = (event: ProjectBusEvent) => void;

/** Hears every project's events, each with the id of its project. */
type AnyProjectListener = (projectId: string, event: ProjectBusEvent) => void;

const logger = pino({ name: 'file-tree-event-bus' });

/**
 * Per-project event bus broadcasting the full {@link ProjectBusEvent} union — structural file-tree
 * changes plus content-changed and main-file-changed signals — to SSE subscribers. Subscribers
 * discriminate on `event.type`.
 */
export interface FileTreeEventBus {
  /**
   * Emits a project event to all subscribers for the given project.
   *
   * @param projectId - The project whose subscribers receive the event.
   * @param event - The project event payload (file-tree, content-changed, or main-file-changed).
   */
  emit(projectId: string, event: ProjectBusEvent): void;
  /**
   * Registers a listener for project events and returns an unsubscribe function.
   *
   * @param projectId - The project to subscribe to.
   * @param listener - Callback invoked for each incoming event.
   * @returns A function that removes the listener when called.
   */
  subscribe(projectId: string, listener: Listener): () => void;
  /**
   * Registers a listener for the events of every project, for a stream that spans projects. The
   * listener decides per event who may hear of it.
   *
   * @param listener - Callback invoked with each event's project and payload.
   * @returns A function that removes the listener when called.
   */
  subscribeAll(listener: AnyProjectListener): () => void;
}

declare module 'fastify' {
  interface FastifyInstance {
    fileTreeEventBus: FileTreeEventBus;
  }
}

export const fileTreeEventBusPlugin = fp(async function (app: FastifyInstance) {
  const targets = new Map<string, EventTarget>();
  const listenerCounts = new Map<string, number>();
  const anyProjectListeners = new Set<AnyProjectListener>();

  const bus: FileTreeEventBus = {
    emit(projectId: string, event: ProjectBusEvent) {
      targets.get(projectId)?.dispatchEvent(new CustomEvent('event', { detail: event }));
      for (const listener of anyProjectListeners) {
        try {
          listener(projectId, event);
        } catch (error) {
          logger.warn({ err: error, projectId, type: event.type }, 'a listener for every project failed');
        }
      }
    },

    subscribe(projectId: string, listener: Listener): () => void {
      if (!targets.has(projectId)) {
        targets.set(projectId, new EventTarget());
        listenerCounts.set(projectId, 0);
      }

      const target = targets.get(projectId)!;
      const handler = (event: Event) => {
        if (event instanceof CustomEvent) {
          listener(event.detail);
        }
      };
      target.addEventListener('event', handler);
      listenerCounts.set(projectId, (listenerCounts.get(projectId) ?? 0) + 1);

      return () => {
        target.removeEventListener('event', handler);
        const count = (listenerCounts.get(projectId) ?? 1) - 1;
        listenerCounts.set(projectId, count);
        if (count === 0) {
          targets.delete(projectId);
          listenerCounts.delete(projectId);
        }
      };
    },

    subscribeAll(listener: AnyProjectListener): () => void {
      // Wrapped, so the same function registered twice is two registrations.
      const registered: AnyProjectListener = (projectId, event) => listener(projectId, event);
      anyProjectListeners.add(registered);
      return () => {
        anyProjectListeners.delete(registered);
      };
    },
  };

  app.decorate('fileTreeEventBus', bus);
}, { name: 'file-tree-event-bus' });
