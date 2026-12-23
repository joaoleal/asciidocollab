import type { Connection, Extension, beforeHandleAwarenessPayload, onAwarenessUpdatePayload } from '@hocuspocus/server';
import type { Logger } from 'pino';
import { AWARENESS_ID_TAKEN, parseAwarenessState } from '@asciidocollab/shared';

/**
 * The most client ids one connection may publish an identity under. A web client publishes one; each id
 * is a caret every peer draws, so this keeps a connection from filling everyone's editor with them.
 */
const MAX_CLIENT_IDS_PER_CONNECTION = 4;

/**
 * How long a client id stays bound to its user after its last accepted state. Live clients renew their
 * state every 15 seconds, so only clients that are away age; this outlasts a reconnect, a room being
 * unloaded and loaded again, and a laptop lid closed over lunch, while keeping the binding table small.
 */
export const CLIENT_ID_BINDING_MS = 10 * 60_000;

/** Why a state under a client id bound to someone else is refused; the sender is told to change ids. */
const CLIENT_ID_OF_ANOTHER_USER = 'client id of another user';

/** Options for {@link AwarenessGuardExtension}. */
export interface AwarenessGuardOptions {
  /** Pino logger that records each refused state at debug level. */
  logger: Logger;
  /** Monotonic clock in milliseconds; injectable so tests can age bindings. Defaults to `performance.now`. */
  now?: () => number;
}

/** The user a client id is bound to in a room, and when it last published there. */
interface Binding {
  userId: string;
  seen: number;
}

/**
 * Relays only the awareness states a client is entitled to publish. Every client draws its peers'
 * carets, names, colours and avatars from these states, so a state is dropped from the update before
 * any peer sees it when:
 *
 * - it does not match the shared schema for its room, which also ties its colours to its user id;
 * - it names a user other than the one the connection signed in as;
 * - its client id is bound to another user in this room: an id is bound to the user who first published
 *   an identity under it, and stays bound for {@link CLIENT_ID_BINDING_MS} after its last state, so
 *   nobody can take it over while its client reconnects;
 * - it is empty and its client id is not bound to the sender (an empty state carries nothing to show,
 *   only to hide);
 * - its connection has already published identities under {@link MAX_CLIENT_IDS_PER_CONNECTION} ids.
 *
 * Read-only connections publish awareness too, so they are checked the same way. Bindings are kept in
 * memory, so a server restart forgets them. A connection whose state is refused because its id is bound
 * to another user is told so ({@link AWARENESS_ID_TAKEN}), and the client goes on under a fresh id.
 *
 * It also keeps Hocuspocus' record of which connection publishes under which id current: Hocuspocus
 * records an id only when it first appears, so after a reconnect the id stays with the old connection,
 * whose close then takes the live state away, and the new connection's close leaves it behind.
 */
export class AwarenessGuardExtension implements Extension {
  private readonly logger: Logger;
  private readonly now: () => number;
  /** Per room name, the binding of each client id. */
  private readonly bindings = new Map<string, Map<number, Binding>>();
  /** Per connection, the client ids it has published an identity under. */
  private readonly published = new WeakMap<Connection, Set<number>>();
  private lastSweep = 0;

  /**
   * Creates the guard.
   *
   * @param options - The logger for refusals, and optionally the clock.
   */
  constructor(options: AwarenessGuardOptions) {
    this.logger = options.logger;
    this.now = options.now ?? (() => performance.now());
  }

  /**
   * Drops, from the inbound update, every state the sending connection may not publish.
   * An update with no connection behind it comes from the server itself and is left alone.
   *
   * @param payload - Hocuspocus' payload: the decoded states, mutated in place, and the sending connection.
   * @returns Resolves once the refused states are removed.
   */
  async beforeHandleAwareness(payload: beforeHandleAwarenessPayload): Promise<void> {
    const { connection, documentName, states } = payload;
    if (!connection) return;
    const now = this.now();
    this.sweep(now);
    const signedInAs: unknown = connection.context?.userId;
    const bindings = this.bindings.get(documentName) ?? new Map<number, Binding>();
    this.bindings.set(documentName, bindings);
    const published = this.published.get(connection) ?? new Set<number>();
    this.published.set(connection, published);
    let taken = false;
    for (const [clientId, state] of states) {
      const reason = this.refusal({ documentName, state, signedInAs, clientId, bindings, published, now });
      if (reason) {
        states.delete(clientId);
        taken ||= reason === CLIENT_ID_OF_ANOTHER_USER;
        this.logger.debug({ documentName, clientId, reason }, 'Dropped an awareness state');
      }
    }
    if (bindings.size === 0) this.bindings.delete(documentName);
    if (taken) connection.sendStateless(AWARENESS_ID_TAKEN);
  }

  /**
   * Records each client id the update added or changed as published by the connection that sent it, and
   * by no other, so the state goes when that connection closes and not when an older one does.
   *
   * @param payload - Hocuspocus' payload: the document, the sending connection and the ids it changed.
   * @returns Resolves once the record is updated.
   */
  async onAwarenessUpdate(payload: onAwarenessUpdatePayload): Promise<void> {
    const { connection, document, added, updated } = payload;
    if (!connection) return;
    for (const clientId of [...added, ...updated]) {
      // getClients hands out the live set Hocuspocus removes states by when a connection closes.
      for (const other of document.getConnections()) {
        if (other !== connection) document.getClients(other).delete(clientId);
      }
      document.getClients(connection).add(clientId);
    }
  }

  /** Says why a state may not be relayed, or returns null when it may; binds or refreshes the client id then. */
  private refusal(received: {
    documentName: string;
    state: unknown;
    signedInAs: unknown;
    clientId: number;
    bindings: Map<number, Binding>;
    published: Set<number>;
    now: number;
  }): string | null {
    const { documentName, state, signedInAs, clientId, bindings, published, now } = received;
    const binding = bindings.get(clientId);
    if (binding && binding.userId !== signedInAs) return CLIENT_ID_OF_ANOTHER_USER;
    const parsed = parseAwarenessState(documentName, state);
    if (!parsed) return 'malformed';
    if (!parsed.user) {
      if (!binding) return 'empty state for an unbound client id';
      binding.seen = now;
      return null;
    }
    if (parsed.user.userId !== signedInAs) return 'impersonation';
    if (!published.has(clientId)) {
      if (published.size >= MAX_CLIENT_IDS_PER_CONNECTION) return 'too many client ids';
      published.add(clientId);
    }
    bindings.set(clientId, { userId: parsed.user.userId, seen: now });
    return null;
  }

  /** Forgets, at most once a minute, the bindings of client ids that have not published for too long. */
  private sweep(now: number): void {
    if (now - this.lastSweep < 60_000) return;
    this.lastSweep = now;
    for (const [room, bindings] of this.bindings) {
      for (const [clientId, binding] of bindings) {
        if (now - binding.seen > CLIENT_ID_BINDING_MS) bindings.delete(clientId);
      }
      if (bindings.size === 0) this.bindings.delete(room);
    }
  }
}
