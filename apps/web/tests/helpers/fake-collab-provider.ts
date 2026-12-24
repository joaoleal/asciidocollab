import type * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import type { CollabProvider, CreateCollabProvider } from '@/lib/collab/document-session';

/** Stands in for the connection to the collaboration server; a test says what that server does. */
export class FakeCollabProvider implements CollabProvider {
  readonly awareness: Awareness;
  unsyncedChanges = 0;
  destroyed = false;
  disconnected = false;
  timesAsked = 0;
  private readonly handlers = new Map<string, Set<(payload?: unknown) => void>>();

  constructor(readonly name: string, readonly document: Y.Doc) {
    this.awareness = new Awareness(document);
  }

  on(event: string, handler: (payload?: unknown) => void): void {
    const handlers = this.handlers.get(event) ?? new Set();
    this.handlers.set(event, handlers.add(handler));
  }

  off(event: string, handler: (payload?: unknown) => void): void {
    this.handlers.get(event)?.delete(handler);
  }

  askAgain(): void {
    this.timesAsked += 1;
  }

  disconnect(): void {
    this.disconnected = true;
    this.drop();
  }

  destroy(): void {
    this.destroyed = true;
    this.awareness.destroy();
  }

  /** The connection opens; the handshake counts as one unacknowledged change, as with the real provider. */
  connect(): void {
    this.emit('open');
    this.count(1);
  }

  /** The server lets the session in and acknowledges everything there is. */
  accept(): void {
    this.emit('authenticated', { scope: 'read-write' });
    this.emit('synced', { state: true });
    this.count(0);
  }

  /** The server lets the session in, but takes no changes. */
  acceptReadOnly(): void {
    this.emit('authenticated', { scope: 'readonly' });
    this.emit('synced', { state: true });
  }

  refuse(reason = 'Policy Violation'): void {
    this.emit('authenticationFailed', { reason });
  }

  /** The server ends the session, but leaves the connection open. */
  end(reason: string): void {
    this.emit('close', { event: { code: 1000, reason } });
  }

  /** The server sends a stateless message. */
  tell(payload: string): void {
    this.emit('stateless', { payload });
  }

  drop(): void {
    this.emit('status', { status: 'disconnected' });
  }

  /** The user types; the server has not seen it yet. */
  type(text: string): void {
    const shared = this.document.getText('codemirror');
    shared.insert(shared.length, text);
    this.count(this.unsyncedChanges + 1);
  }

  private count(unsyncedChanges: number): void {
    this.unsyncedChanges = unsyncedChanges;
    this.emit('unsyncedChanges', { number: unsyncedChanges });
  }

  private emit(event: string, payload?: unknown): void {
    for (const handler of this.handlers.get(event) ?? []) handler(payload);
  }
}

/** Creates fake providers and keeps them in the order they were asked for. */
export function fakeCollabProviders(): { created: FakeCollabProvider[]; create: CreateCollabProvider } {
  const created: FakeCollabProvider[] = [];
  return {
    created,
    create: ({ name, document }) => {
      const provider = new FakeCollabProvider(name, document);
      created.push(provider);
      return provider;
    },
  };
}
