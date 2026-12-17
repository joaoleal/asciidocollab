import fp from 'fastify-plugin';
import type { FastifyInstance, RouteHandlerMethod } from 'fastify';

/** The methods that change something. */
const WRITE_METHODS: ReadonlySet<string> = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * The routes that write a project's files, by the first path segment after the project id: the file
 * tree and document content, uploads, a rename or replace across files, and the managed `.gitignore`.
 */
const CONTENT_ROUTE = /^\/(?:api\/)?projects\/:projectId\/(?:files|assets|symbol-rename|replace|git-ignore-patterns)(?:\/|$)/;

/**
 * Knows which requests are writing a project's files right now.
 *
 * Deleting or moving a large folder takes seconds, during which the working tree still holds the
 * files: git truthfully reports nothing to show. Anything that has to show the COMPLETE set of
 * uncommitted changes — what a discard would throw away — therefore waits for those requests first.
 * In-memory and per process, like the project event bus.
 */
export interface ContentWriteTracker {
  /**
   * Waits for every write to the project that is in flight at the moment of the call. Writes that
   * start later are not waited for, so a steady stream of them cannot hold the caller forever.
   *
   * @param projectId - The project whose writes to wait for.
   * @param timeoutMs - The longest to wait.
   * @returns True once they are all over; false when the time ran out first.
   */
  settled(projectId: string, timeoutMs: number): Promise<boolean>;
}

declare module 'fastify' {
  interface FastifyInstance {
    contentWrites: ContentWriteTracker;
  }
}

/** Reads the `projectId` route parameter, whatever the route declared its parameters as. */
function projectIdOf(parameters: unknown): string | null {
  if (typeof parameters !== 'object' || parameters === null || !('projectId' in parameters)) return null;
  return typeof parameters.projectId === 'string' ? parameters.projectId : null;
}

/**
 * Tracks every request to a content-writing route for as long as its handler runs. The handler is
 * wrapped rather than followed through response hooks, because a client that goes away mid-request
 * ends the response while the handler goes on writing.
 */
export const contentWriteTrackerPlugin = fp(async function (app: FastifyInstance) {
  const inFlight = new Map<string, Set<Promise<void>>>();

  const track = async (projectId: string, run: () => unknown): Promise<unknown> => {
    const { promise: write, resolve: finish } = Promise.withResolvers<void>();
    const writes = inFlight.get(projectId) ?? new Set<Promise<void>>();
    writes.add(write);
    inFlight.set(projectId, writes);
    try {
      return await run();
    } finally {
      writes.delete(write);
      if (writes.size === 0) inFlight.delete(projectId);
      finish();
    }
  };

  const tracker: ContentWriteTracker = {
    async settled(projectId, timeoutMs) {
      const writes = [...(inFlight.get(projectId) ?? [])];
      if (writes.length === 0) return true;
      let timer: NodeJS.Timeout | undefined;
      const timedOut = new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
      });
      try {
        return await Promise.race([Promise.all(writes).then(() => true), timedOut]);
      } finally {
        clearTimeout(timer);
      }
    },
  };
  app.decorate('contentWrites', tracker);

  app.addHook('onRoute', (route) => {
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    if (!CONTENT_ROUTE.test(route.url) || !methods.some((method) => WRITE_METHODS.has(method))) return;
    const handler = route.handler;
    const tracked: RouteHandlerMethod = function (request, reply) {
      const projectId = projectIdOf(request.params);
      if (projectId === null) return handler.call(this, request, reply);
      return track(projectId, () => handler.call(this, request, reply));
    };
    route.handler = tracked;
  });
});
