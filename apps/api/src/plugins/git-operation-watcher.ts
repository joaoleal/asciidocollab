import fp from 'fastify-plugin';
import type { FastifyInstance } from 'fastify';
import type { GitOperation, GitOperationId, GitOperationKind, ProjectId } from '@asciidocollab/domain';

/** The operations that rewrite project files and that the git worker finishes on its own. */
const TREE_CHANGING_KINDS: ReadonlySet<GitOperationKind> = new Set<GitOperationKind>([
  'PULL',
  'BRANCH_SWITCH',
  'DISCARD',
  'UNDO_PULL',
]);

/** How often an operation's row is read while it is expected to finish soon. */
export const WATCH_INTERVAL_MS = 1000;
/** How often it is read once it has been going for {@link WATCH_SLOW_AFTER_MS}. */
export const WATCH_SLOW_INTERVAL_MS = 5000;
/** How long an operation is expected to take at most before reading it less often. */
export const WATCH_SLOW_AFTER_MS = 60_000;

/**
 * Tells every client of a project that a queued git operation is over.
 *
 * The git worker runs these operations in its own process and writes the file nodes directly, so the
 * event bus the clients listen on never hears about them. The API does know which operations are
 * queued and can read how each one ends, so it watches the row itself. That needs no channel from
 * the worker back to the API, and nothing that goes wrong here can affect the operation.
 */
export interface GitOperationWatcher {
  /**
   * Starts watching an operation unless it is already watched or cannot change project files.
   *
   * @param operation - The operation that was queued or found running.
   */
  watch(operation: GitOperation): void;
  /**
   * Picks up an operation already under way, for a client that connects in the middle of one. This
   * is also what resumes watching after an API restart, because every client then reconnects.
   *
   * @param projectId - The project the client connected to.
   * @returns Resolves once the project's active operation, if any, is watched; never rejects.
   */
  watchActive(projectId: ProjectId): Promise<void>;
}

declare module 'fastify' {
  interface FastifyInstance {
    gitOperationWatcher: GitOperationWatcher;
  }
}

/** Whether an operation is still going to change files without anyone asking for it again. */
function isUnderWay(operation: GitOperation): boolean {
  return operation.state === 'QUEUED' || operation.state === 'RUNNING';
}

async function plugin(app: FastifyInstance): Promise<void> {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  let closed = false;

  function schedule(id: GitOperationId, projectId: ProjectId, startedAt: number): void {
    if (closed) return;
    const delay = Date.now() - startedAt < WATCH_SLOW_AFTER_MS ? WATCH_INTERVAL_MS : WATCH_SLOW_INTERVAL_MS;
    timers.set(id.value, setTimeout(() => void check(id, projectId, startedAt), delay).unref());
  }

  async function check(id: GitOperationId, projectId: ProjectId, startedAt: number): Promise<void> {
    try {
      const operation = await app.repos.gitOperation.findById(id);
      if (operation !== null && isUnderWay(operation)) {
        schedule(id, projectId, startedAt);
        return;
      }
      timers.delete(id.value);
      // A failed or paused operation is announced too: it may have changed files before it stopped,
      // and a pause is what puts the project in conflict for everyone.
      if (operation !== null) app.fileTreeEventBus.emit(projectId.value, { type: 'tree-changed' });
    } catch (error) {
      app.log.warn({ err: error, operationId: id.value }, 'could not read a watched git operation; trying again');
      schedule(id, projectId, startedAt);
    }
  }

  const watcher: GitOperationWatcher = {
    watch(operation) {
      if (timers.has(operation.id.value) || !TREE_CHANGING_KINDS.has(operation.kind) || !isUnderWay(operation)) return;
      schedule(operation.id, operation.projectId, Date.now());
    },

    async watchActive(projectId) {
      try {
        const operation = await app.repos.gitOperation.findActiveOperation(projectId);
        if (operation !== null) watcher.watch(operation);
      } catch (error) {
        app.log.warn({ err: error, projectId: projectId.value }, 'could not look for a running git operation');
      }
    },
  };
  app.decorate('gitOperationWatcher', watcher);

  app.addHook('onClose', async () => {
    closed = true;
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
  });
}

/** Fastify plugin decorating the server with the {@link GitOperationWatcher}. */
export const gitOperationWatcherPlugin = fp(plugin, { name: 'git-operation-watcher' });
