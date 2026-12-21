'use client';
import { useEffect, useRef } from 'react';
import { API_BASE_URL } from '@/lib/api/base-url';
import type {
  ContentChangedEventDto,
  FileTreeEventDto,
  GitStateChangedEventDto,
  MainFileChangedEventDto,
  ProjectEventDto,
  ReviewItemsChangedEventDto,
  TreeChangedEventDto,
} from '@asciidocollab/shared';

let workerInstance: SharedWorker | null = null;

function getWorker(): SharedWorker | null {
  if (typeof SharedWorker === 'undefined') return null;
  if (!workerInstance) {
    workerInstance = new SharedWorker('/workers/file-tree-events.worker.js', { type: 'classic', name: 'file-tree-events' });
    workerInstance.port.start();
  }
  return workerInstance;
}

/** How many mounted hooks listen to each project. They share this page's one worker port. */
const subscriberCounts = new Map<string, number>();

/** Subscribes the page's port to the project when its first listener mounts. */
function addSubscriber(worker: SharedWorker, projectId: string): void {
  const count = subscriberCounts.get(projectId) ?? 0;
  subscriberCounts.set(projectId, count + 1);
  if (count === 0) worker.port.postMessage({ type: 'subscribe', projectId, apiBase: API_BASE_URL });
}

/**
 * Unsubscribes the page's port once its LAST listener unmounts. The worker drops the whole port on
 * `unsubscribe`, so doing it for every listener would leave the remaining ones without events, for
 * example the file tree after the task panel is closed.
 */
function removeSubscriber(worker: SharedWorker, projectId: string): void {
  const count = (subscriberCounts.get(projectId) ?? 1) - 1;
  if (count > 0) {
    subscriberCounts.set(projectId, count);
    return;
  }
  subscriberCounts.delete(projectId);
  worker.port.postMessage({ type: 'unsubscribe', projectId });
}

/** Per-type callbacks for the project SSE stream; every field is optional so a consumer opts into only what it needs. */
export interface ProjectEventHandlers {
  /**
   * Handles a structural file-tree change (created/deleted/renamed/moved).
   *
   * @param event - The file-tree change event.
   */
  onFileTreeEvent?: (event: FileTreeEventDto) => void;
  /**
   * Handles a file content change — a collaborator's live edit or a save.
   *
   * @param event - The content-changed event.
   */
  onContentChanged?: (event: ContentChangedEventDto) => void;
  /**
   * Handles a change to the project's designated main file setting.
   *
   * @param event - The main-file-changed event.
   */
  onMainFileChanged?: (event: MainFileChangedEventDto) => void;
  /**
   * Handles a change to a document's review items (comment/task created, replied,
   * resolved, reacted, edited, or deleted); the consumer re-fetches that document's items.
   *
   * @param event - The review-items-changed event.
   */
  onReviewItemsChanged?: (event: ReviewItemsChangedEventDto) => void;
  /**
   * Handles a git operation that may have rewritten any number of files at once (pull, branch switch,
   * discard, undo, settled conflict); the consumer re-reads what it derives from the tree.
   *
   * @param event - The tree-changed event.
   */
  onTreeChanged?: (event: TreeChangedEventDto) => void;
  /**
   * Handles a commit or an amended commit by anyone on the project; the consumer re-reads the git
   * status, since no file changed.
   *
   * @param event - The git-state-changed event.
   */
  onGitStateChanged?: (event: GitStateChangedEventDto) => void;
  /** A project owner changed the agent policy; the consumer re-reads it. */
  onAgentPolicyChanged?: () => void;
  /** An agent started or stopped working in the project, or used another file; the consumer re-reads the active agents. */
  onAgentsChanged?: () => void;
  /**
   * An agent's proposal or pending action changed state, or a member asked an agent something; the
   * consumer re-reads what it shows of agent work, such as the notification centre.
   */
  onAgentWorkChanged?: () => void;
  /** The SSE connection dropped (fires on error and on each failed retry); the consumer should resync. */
  onReconnect?: () => void;
  /** The SSE connection was (re)established; content is live again. */
  onConnected?: () => void;
}

/**
 * Subscribes to the project's SSE event stream via a SharedWorker (one SSE connection shared across
 * all tabs) and dispatches each {@link ProjectEventDto} to the matching handler by its `type`.
 *
 * @param projectId - The project whose event stream to subscribe to.
 * @param handlers - Per-type callbacks; only the provided ones fire.
 */
export function useFileTreeEvents(projectId: string, handlers: ProjectEventHandlers): void {
  const handlersReference = useRef(handlers);
  handlersReference.current = handlers;

  useEffect(() => {
    const worker = getWorker();
    if (!worker) return;

    addSubscriber(worker, projectId);

    const handleMessage = (message: MessageEvent) => {
      const data = message.data;
      // One port carries every project this page listens to. A worker still running from before an
      // update names no project; its page listened to one.
      if (data?.projectId !== undefined && data.projectId !== projectId) return;
      if (data?.type === 'reconnect') {
        handlersReference.current.onReconnect?.();
        return;
      }
      if (data?.type === 'sse-connected') {
        handlersReference.current.onConnected?.();
        return;
      }
      if (data?.type !== 'project-event') return;
      const event: ProjectEventDto = data.event;
      const current = handlersReference.current;
      switch (event.type) {
        case 'content-changed': {
          current.onContentChanged?.(event);
          break;
        }
        case 'main-file-changed': {
          current.onMainFileChanged?.(event);
          break;
        }
        case 'review-items-changed': {
          current.onReviewItemsChanged?.(event);
          break;
        }
        case 'tree-changed': {
          current.onTreeChanged?.(event);
          break;
        }
        case 'git-state-changed': {
          current.onGitStateChanged?.(event);
          break;
        }
        case 'agent-policy-changed': {
          current.onAgentPolicyChanged?.();
          break;
        }
        case 'agents-changed': {
          current.onAgentsChanged?.();
          break;
        }
        case 'proposal-changed':
        case 'pending-action-changed':
        case 'agent-request': {
          current.onAgentWorkChanged?.();
          break;
        }
        case 'created':
        case 'deleted':
        case 'renamed':
        case 'moved': {
          current.onFileTreeEvent?.(event);
          break;
        }
        // A newer API may send types this page does not know yet; it has nothing to do for them.
        default: {
          break;
        }
      }
    };

    worker.port.addEventListener('message', handleMessage);

    return () => {
      worker.port.removeEventListener('message', handleMessage);
      removeSubscriber(worker, projectId);
    };
  }, [projectId]);
}
