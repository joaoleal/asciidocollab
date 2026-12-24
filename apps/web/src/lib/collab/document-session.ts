import * as Y from 'yjs';
import { HocuspocusProvider } from '@hocuspocus/provider';
import type { Awareness } from 'y-protocols/awareness';
import { COLLAB_REFUSED_DURING_GIT_OPERATION, type CollabDocumentInfo } from '@asciidocollab/shared';
import { COLLAB_URL, COLLAB_SYNC_TIMEOUT_MS, COLLAB_YTEXT_KEY, collabRoomName } from '@/lib/editor-config';
import { keepOwnAwarenessId } from '@/lib/collab/own-awareness-id';
import { endedByProjectDeletion, isProjectDeleted } from '@/lib/collab/deleted-project';
import { getCollabDocumentInfo } from '@/lib/api/collab';

/**
 * Connection lifecycle of the collaboration provider, surfaced to the editor to
 * drive banners and read-only gating. Only `synced` and a brief `reconnecting` accept typing.
 */
export type ConnectionState = 'connecting' | 'synced' | 'reconnecting' | 'offline' | 'refused';

/** What a session can not come back from: there is nothing left to edit. */
type Deletion = 'file-deleted' | 'project-deleted';

/** Why there is no editing session: git is changing the project, something was deleted, or the server did not say. */
export type SessionRefusal = 'git-operation' | 'not-accepted' | Deletion;

/** Waits between attempts to get a refused session accepted; the last one repeats. */
const ASK_AGAIN_DELAYS_MS = [2000, 5000, 10_000, 15_000];

/**
 * The subset of HocuspocusProvider the hook depends on. Declared structurally so
 * tests can inject a lightweight fake and so the production provider satisfies it
 * without any cast.
 */
export interface CollabProvider {
  /** Awareness instance carrying presence (cursors/selection); null if disabled. */
  awareness: Awareness | null;
  /**
   * Subscribes to a provider event such as `synced` or `status`.
   *
   * @param event - The event name to listen for.
   * @param handler - Called with the event payload.
   * @returns The provider (chainable) — ignored by this hook.
   */
  on(event: string, handler: (payload?: unknown) => void): unknown;
  /**
   * Unsubscribes a previously-registered handler.
   *
   * @param event - The event name.
   * @param handler - The handler to remove.
   * @returns The provider (chainable) — ignored by this hook.
   */
  off(event: string, handler: (payload?: unknown) => void): unknown;
  /** The provider's own count of changes the server has not acknowledged. A handshake counts as one too. */
  readonly unsyncedChanges: number;
  /** Asks the server for this session again, over a new connection. */
  askAgain(): void;
  /** Closes the connection and opens no other; the document stays. */
  disconnect(): void;
  /** Closes the connection and releases resources. */
  destroy(): void;
}

/** Factory that builds a provider for a room; injectable for tests. */
export type CreateCollabProvider = (arguments_: {
  url: string;
  name: string;
  document: Y.Doc;
}) => CollabProvider;

/** The file a session edits, as far as it has to be named or opened again. */
export interface SessionFile {
  /** The file's node id in the project tree. */
  nodeId: string;
  /** The file's name, for telling the user which one is meant. */
  name: string;
  /** What opened the session, so that the file can be opened again while the server cannot say. */
  collab: CollabDocumentInfo;
}

/** What a {@link DocumentSession} is opened for. */
export interface DocumentSessionOptions {
  /** The project the document belongs to. */
  projectId: string;
  /** The document's Yjs state id; with the project it names the room. */
  yjsStateId: string;
  /** The signed-in user the session belongs to, when known. */
  userId?: string;
  /** The file being edited, when known. */
  file?: SessionFile;
  /** Builds the provider; tests supply their own. */
  createProvider?: CreateCollabProvider;
}

/** What an editor shows of a session. Replaced as a whole, so an unchanged one keeps its identity. */
export interface SessionView {
  /** Current connection lifecycle state. */
  readonly connectionState: ConnectionState;
  /** Why the session was turned away, while `connectionState` is `refused`; otherwise null. */
  readonly refusal: SessionRefusal | null;
  /** Whether the document has held the file's text since it was opened; before that it is empty. */
  readonly hasSynced: boolean;
}

/** What is shown before there is a session. */
export const NO_SESSION_VIEW: SessionView = { connectionState: 'connecting', refusal: null, hasSynced: false };

const createHocuspocusProvider: CreateCollabProvider = ({ url, name, document }) => {
  const provider = new HocuspocusProvider({ url, name, document });
  const connection = provider.configuration.websocketProvider;
  const send = connection.send.bind(connection);
  // Nothing is queued while there is no connection: the next one starts with a handshake that brings over
  // the whole document. Queued edits would go out a second time, and their acknowledgements would pass for
  // the handshake's, so the count of unacknowledged changes would reach zero too early.
  connection.send = (message) => {
    if (connection.webSocket?.readyState === WebSocket.OPEN) send(message);
  };
  return Object.assign(provider, {
    // The server reads the sign-in cookie once per connection, so after signing in again only a new
    // connection can succeed. The provider opens one by itself when the present one closes.
    askAgain: () => connection.webSocket?.close(),
  });
};

function readStatus(payload: unknown): string | undefined {
  if (typeof payload === 'object' && payload !== null && 'status' in payload) {
    const { status } = payload;
    return typeof status === 'string' ? status : undefined;
  }
  return undefined;
}

function readRefusal(payload: unknown): SessionRefusal {
  const byGit =
    typeof payload === 'object' &&
    payload !== null &&
    'reason' in payload &&
    payload.reason === COLLAB_REFUSED_DURING_GIT_OPERATION;
  return byGit ? 'git-operation' : 'not-accepted';
}

/** Finds out what was deleted, or null when nothing was or nobody can tell. */
async function findDeletion(projectId: string, yjsStateId: string, nodeId: string): Promise<Deletion | null> {
  try {
    const found = await getCollabDocumentInfo(projectId, nodeId);
    return found?.yjsStateId === yjsStateId ? null : 'file-deleted';
  } catch {
    // A deleted project has no members, so the API refuses to say anything about its files.
    return (await isProjectDeleted(projectId)) ? 'project-deleted' : null;
  }
}

function readSyncedState(payload: unknown): boolean {
  if (typeof payload === 'object' && payload !== null && 'state' in payload) {
    const { state } = payload;
    return state !== false;
  }
  // Some emitters fire `synced` with no payload to mean "now synced".
  return true;
}

function readScope(payload: unknown): unknown {
  return typeof payload === 'object' && payload !== null && 'scope' in payload ? payload.scope : undefined;
}

/**
 * One collaborative document with its connection: it asks again when it is refused, reports when the
 * server cannot be reached, and knows whether the server has acknowledged everything that was typed.
 * It lives outside React, because unsent text has to outlive the editor it was typed in.
 */
export class DocumentSession {
  /** The shared document. Empty until `view.hasSynced`. */
  readonly doc = new Y.Doc();
  /** The connection that keeps `doc` in step with the server. */
  readonly provider: CollabProvider;
  /** What an editor shows of this session. */
  view: SessionView = NO_SESSION_VIEW;
  /** Whether something typed here has not been acknowledged by the server yet. */
  unsent = false;
  /** Whether the server takes no changes from this user, so that unsent text cannot be delivered. */
  readOnly = false;

  private readonly handlers: ReadonlyArray<readonly [string, (payload?: unknown) => void]>;
  private offlineTimer: ReturnType<typeof setTimeout> | undefined;
  private askAgainTimer: ReturnType<typeof setTimeout> | undefined;
  private refusals = 0;
  private checkingFile = false;
  // The handshake is one unacknowledged change by itself, whether or not anybody typed.
  private inHandshake = true;
  private disposed = false;
  private stopKeepingAwarenessId: () => void = () => {};

  /**
   * Opens the document and starts connecting.
   *
   * @param options - The room, its user and file.
   * @param onChange - Called after every change of `view`, `unsent` or `readOnly`.
   */
  constructor(readonly options: DocumentSessionOptions, private readonly onChange: () => void) {
    this.provider = (options.createProvider ?? createHocuspocusProvider)({
      url: COLLAB_URL,
      name: collabRoomName(options.projectId, options.yjsStateId),
      document: this.doc,
    });
    this.handlers = [
      ['synced', (payload) => this.handleSynced(payload)],
      ['status', (payload) => this.handleStatus(payload)],
      ['authenticationFailed', (payload) => this.handleRefused(payload)],
      ['close', (payload) => { if (endedByProjectDeletion(payload)) this.end('project-deleted'); }],
      ['authenticated', (payload) => this.handleAuthenticated(payload)],
      ['open', () => { this.inHandshake = true; }],
      ['unsyncedChanges', () => this.handleUnsyncedChanges()],
    ];
    for (const [event, handler] of this.handlers) this.provider.on(event, handler);
    const { awareness } = this.provider;
    if (awareness) this.stopKeepingAwarenessId = keepOwnAwarenessId(this.doc, awareness, this.provider);
    this.startOfflineTimer();
  }

  /**
   * The document's present text.
   *
   * @returns The text, including what has not been sent.
   */
  text(): string {
    return this.doc.getText(COLLAB_YTEXT_KEY).toString();
  }

  /** Asks for a refused session now instead of at the next attempt; does nothing when none is refused. */
  askNow(): void {
    if (this.askAgainTimer === undefined) return;
    this.refusals = 0;
    this.ask();
  }

  /** Closes the connection and drops the document with everything in it. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopOfflineTimer();
    this.stopAsking();
    for (const [event, handler] of this.handlers) this.provider.off(event, handler);
    this.stopKeepingAwarenessId();
    this.provider.awareness?.setLocalState(null);
    this.provider.destroy();
    this.doc.destroy();
  }

  private show(view: Partial<SessionView>): void {
    this.view = { ...this.view, ...view };
    this.onChange();
  }

  private handleSynced(payload: unknown): void {
    if (!readSyncedState(payload)) return;
    this.refusals = 0;
    this.stopOfflineTimer();
    this.stopAsking();
    this.show({ connectionState: 'synced', refusal: null, hasSynced: true });
  }

  private handleStatus(payload: unknown): void {
    if (readStatus(payload) !== 'disconnected' || this.hasEnded()) return;
    // The provider asks by itself when the connection is back; until then there is nobody to ask.
    this.stopAsking();
    this.startOfflineTimer();
    if (this.view.connectionState === 'synced') this.show({ connectionState: 'reconnecting' });
  }

  private handleRefused(payload: unknown): void {
    if (this.hasEnded()) return;
    this.stopOfflineTimer();
    this.stopAsking();
    const delay = ASK_AGAIN_DELAYS_MS[Math.min(this.refusals, ASK_AGAIN_DELAYS_MS.length - 1)];
    this.askAgainTimer = setTimeout(() => this.ask(), delay);
    this.refusals += 1;
    const refusal = readRefusal(payload);
    this.show({ connectionState: 'refused', refusal });
    if (refusal === 'not-accepted') void this.checkStillExists();
  }

  private hasEnded(): boolean {
    return this.view.refusal === 'file-deleted' || this.view.refusal === 'project-deleted';
  }

  /** Stops for good: the text stays on the page to be read and copied, and nothing connects any more. */
  private end(deletion: Deletion): void {
    if (this.hasEnded()) return;
    this.stopOfflineTimer();
    this.stopAsking();
    this.show({ connectionState: 'refused', refusal: deletion });
    this.provider.disconnect();
  }

  /** The server does not say why it refuses, but what is gone will never be accepted again. */
  private async checkStillExists(): Promise<void> {
    const { projectId, yjsStateId, file } = this.options;
    if (!file || this.checkingFile) return;
    this.checkingFile = true;
    try {
      const deletion = await findDeletion(projectId, yjsStateId, file.nodeId);
      // Unless something was deleted, the next refusal asks again.
      if (deletion === null || this.disposed || this.view.connectionState !== 'refused') return;
      this.end(deletion);
    } finally {
      this.checkingFile = false;
    }
  }

  private handleAuthenticated(payload: unknown): void {
    this.readOnly = readScope(payload) === 'readonly';
    this.onChange();
  }

  private handleUnsyncedChanges(): void {
    const { unsyncedChanges } = this.provider;
    const unsentBefore = this.unsent;
    if (unsyncedChanges === 0) {
      this.inHandshake = false;
      this.unsent = false;
    } else if (!this.inHandshake || unsyncedChanges > 1) {
      this.unsent = true;
    }
    if (this.unsent !== unsentBefore) this.onChange();
  }

  // Every failed attempt to reconnect reports "disconnected" again, so a running timer keeps running.
  private startOfflineTimer(): void {
    this.offlineTimer ??= setTimeout(() => {
      this.offlineTimer = undefined;
      this.show({ connectionState: 'offline', refusal: null });
    }, COLLAB_SYNC_TIMEOUT_MS);
  }

  private stopOfflineTimer(): void {
    clearTimeout(this.offlineTimer);
    this.offlineTimer = undefined;
  }

  // One question at a time: the next one waits for this one to be refused.
  private ask(): void {
    this.stopAsking();
    this.provider.askAgain();
  }

  private stopAsking(): void {
    clearTimeout(this.askAgainTimer);
    this.askAgainTimer = undefined;
  }
}
