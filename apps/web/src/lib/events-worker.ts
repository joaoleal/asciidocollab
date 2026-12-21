let workerInstance: SharedWorker | null = null;

/** Gives the page's one connection to the events worker, or null where shared workers do not exist. */
function getWorker(): SharedWorker | null {
  if (typeof SharedWorker === 'undefined') return null;
  if (!workerInstance) {
    workerInstance = new SharedWorker('/workers/file-tree-events.worker.js', { type: 'classic', name: 'file-tree-events' });
    workerInstance.port.start();
  }
  return workerInstance;
}

/** How many mounted listeners each stream has. They share this page's one worker port. */
const listenerCounts = new Map<string, number>();

/** One stream the events worker can hold for the page. */
export interface WorkerStream {
  /** Names the stream among all the worker holds. */
  key: string;
  /** Asks the worker to deliver the stream to this page. */
  subscribe: object;
  /** Tells the worker this page no longer listens. */
  unsubscribe: object;
}

/**
 * Listens to a stream held by the shared events worker, one connection for all tabs. The page's port
 * subscribes with its first listener and unsubscribes once its LAST one leaves: the worker drops the
 * whole port on an unsubscribe, so doing it for every listener would leave the remaining ones without
 * events, for example the file tree after the task panel is closed.
 *
 * @param stream - Its key, and the messages that start and stop its delivery to this page.
 * @param onMessage - Receives every message of the page's port; one port carries every stream, so it
 *   picks out its own.
 * @returns Stops listening. Without shared workers nothing is listened to.
 */
export function listenToEventsWorker(stream: WorkerStream, onMessage: (message: MessageEvent) => void): () => void {
  const worker = getWorker();
  if (!worker) return () => undefined;
  const { port } = worker;

  const count = listenerCounts.get(stream.key) ?? 0;
  listenerCounts.set(stream.key, count + 1);
  if (count === 0) port.postMessage(stream.subscribe);
  port.addEventListener('message', onMessage);

  return () => {
    port.removeEventListener('message', onMessage);
    const remaining = (listenerCounts.get(stream.key) ?? 1) - 1;
    if (remaining > 0) {
      listenerCounts.set(stream.key, remaining);
      return;
    }
    listenerCounts.delete(stream.key);
    port.postMessage(stream.unsubscribe);
  };
}
