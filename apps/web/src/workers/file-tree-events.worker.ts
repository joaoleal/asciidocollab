/// <reference lib="webworker" />

// SharedWorker: holds one EventSource per project, and one for the agents of every project of the signed-in
// person, and fans out their events to all connected tabs.

interface SubscribeMessage {
  type: 'subscribe';
  projectId: string;
  apiBase: string;
}

interface UnsubscribeMessage {
  type: 'unsubscribe';
  projectId: string;
}

interface SubscribeProjectAgentsMessage {
  type: 'subscribe-project-agents';
  apiBase: string;
}

interface UnsubscribeProjectAgentsMessage {
  type: 'unsubscribe-project-agents';
}

type WorkerMessage = SubscribeMessage | UnsubscribeMessage | SubscribeProjectAgentsMessage | UnsubscribeProjectAgentsMessage;

interface WorkerMessageEvent {
  data: WorkerMessage;
}

/** One stream and the tabs that listen to it. */
interface Channel {
  ports: MessagePort[];
  source: EventSource | null;
  reopening: ReturnType<typeof setTimeout> | undefined;
}

/** Where a channel's events come from and what its tabs are told. */
interface ChannelKind {
  url: string;
  /**
   * Wraps an event for the tabs.
   *
   * @param data - What the stream sent, parsed.
   */
  event: (data: unknown) => object;
  /** The message once the connection is (re)established. */
  connected: object;
  /** The message when the connection drops, and on each failed retry; null tells the tabs nothing. */
  lost: object | null;
  /** Whether to open the stream again after the server refused it. */
  reopens: boolean;
}

/** A browser retries a dropped stream by itself but never one the server refused, such as over a rate limit. */
const REOPEN_AFTER_MS = 30_000;

/** Never a project id, so the channel cannot be taken for a project's. */
const PROJECT_AGENTS = 'project-agents';

const channels = new Map<string, Channel>();

function projectKind(projectId: string, apiBase: string): ChannelKind {
  return {
    url: `${apiBase}/projects/${projectId}/events`,
    // Forward the full ProjectEventDto union (file-tree, content-changed, main-file-changed)
    // verbatim; the subscribing hook discriminates on the event's own `type`.
    event: (data) => ({ type: 'project-event', projectId, event: data }),
    // Connection-status edges, so subscribers can reflect true live/offline state; 'reconnect' is also the
    // resync signal, so consumers refetch once the stream is back.
    connected: { type: 'sse-connected', projectId },
    lost: { type: 'reconnect', projectId },
    reopens: false,
  };
}

function projectAgentsKind(apiBase: string): ChannelKind {
  return {
    url: `${apiBase}/auth/me/project-agent-events`,
    event: (data) => ({ type: 'project-agents-event', event: data }),
    connected: { type: 'project-agents-connected' },
    lost: null,
    reopens: true,
  };
}

function openSource(channel: Channel, kind: ChannelKind): void {
  const tell = (message: object): void => {
    for (const port of channel.ports) port.postMessage(message);
  };
  const source = new EventSource(kind.url, { withCredentials: true });
  source.addEventListener('message', (event) => tell(kind.event(JSON.parse(event.data))));
  // 'open' fires when the SSE connection is (re)established; 'error' when it drops (and on each failed retry).
  source.addEventListener('open', () => tell(kind.connected));
  source.addEventListener('error', () => {
    if (kind.lost !== null) tell(kind.lost);
    if (kind.reopens && source.readyState === EventSource.CLOSED) {
      channel.reopening = setTimeout(() => openSource(channel, kind), REOPEN_AFTER_MS);
    }
  });
  channel.source = source;
}

function addPort(key: string, port: MessagePort, kind: ChannelKind): void {
  const existing = channels.get(key);
  if (existing) {
    // Guard against duplicate subscriptions (e.g. React Strict Mode double-invoke)
    if (!existing.ports.includes(port)) existing.ports.push(port);
    return;
  }
  const channel: Channel = { ports: [port], source: null, reopening: undefined };
  channels.set(key, channel);
  openSource(channel, kind);
}

function removePort(key: string, port: MessagePort): void {
  const channel = channels.get(key);
  if (!channel) return;
  const index = channel.ports.indexOf(port);
  if (index !== -1) channel.ports.splice(index, 1);
  if (channel.ports.length === 0) {
    channels.delete(key);
    clearTimeout(channel.reopening);
    channel.source?.close();
  }
}

if (globalThis instanceof SharedWorkerGlobalScope) {
  globalThis.addEventListener('connect', (connectEvent) => {
    if (!(connectEvent instanceof MessageEvent)) return;
    const port: MessagePort = connectEvent.ports[0];

    port.addEventListener('message', (event: WorkerMessageEvent) => {
      const message = event.data;

      switch (message.type) {
        case 'subscribe': {
          addPort(message.projectId, port, projectKind(message.projectId, message.apiBase));
          break;
        }
        case 'unsubscribe': {
          removePort(message.projectId, port);
          break;
        }
        case 'subscribe-project-agents': {
          addPort(PROJECT_AGENTS, port, projectAgentsKind(message.apiBase));
          break;
        }
        case 'unsubscribe-project-agents': {
          removePort(PROJECT_AGENTS, port);
          break;
        }
      }
    });

    port.addEventListener('close', () => {
      for (const key of channels.keys()) {
        removePort(key, port);
      }
    });

    port.start();
  });
}
