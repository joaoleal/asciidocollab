import type { Connection, Document, Extension, beforeHandleAwarenessPayload } from '@hocuspocus/server';
import type { Logger } from 'pino';
import { parseAwarenessState } from '@asciidocollab/shared';

/**
 * The most client ids one connection may publish an identity under. A web client publishes one; each id
 * is a caret every peer draws, so this keeps a connection from filling everyone's editor with them.
 */
const MAX_CLIENT_IDS_PER_CONNECTION = 4;

/** Options for {@link AwarenessGuardExtension}. */
export interface AwarenessGuardOptions {
  /** Pino logger that records each refused state at debug level. */
  logger: Logger;
}

/**
 * Relays only the awareness states a client is entitled to publish. Every client draws its peers'
 * carets, names, colours and avatars from these states, so a state is dropped from the update before
 * any peer sees it when:
 *
 * - it does not match the shared schema for its room;
 * - it names a user other than the one the connection signed in as;
 * - its client id was first published by another user in this document (a client keeps its id across
 *   reconnects, so the id stays bound to its user for as long as the document is loaded, and nobody can
 *   take it over while that client is away);
 * - it is empty and its client id is not bound to the sender (an empty state carries nothing to show,
 *   only to hide);
 * - its connection has already published identities under {@link MAX_CLIENT_IDS_PER_CONNECTION} ids.
 *
 * Read-only connections publish awareness too, so they are checked the same way.
 */
export class AwarenessGuardExtension implements Extension {
  private readonly logger: Logger;
  /** Per document, the user each client id was first published by. */
  private readonly owners = new WeakMap<Document, Map<number, string>>();
  /** Per connection, the client ids it has published an identity under. */
  private readonly published = new WeakMap<Connection, Set<number>>();

  /** Creates the guard. */
  constructor(options: AwarenessGuardOptions) {
    this.logger = options.logger;
  }

  /**
   * Drops, from the inbound update, every state the sending connection may not publish.
   * An update with no connection behind it comes from the server itself and is left alone.
   *
   * @param payload - Hocuspocus' payload: the decoded states, mutated in place, and the sending connection.
   * @returns Resolves once the refused states are removed.
   */
  async beforeHandleAwareness(payload: beforeHandleAwarenessPayload): Promise<void> {
    const { connection, document, documentName, states } = payload;
    if (!connection) return;
    const signedInAs: unknown = connection.context?.userId;
    const owners = this.owners.get(document) ?? new Map<number, string>();
    this.owners.set(document, owners);
    const published = this.published.get(connection) ?? new Set<number>();
    this.published.set(connection, published);
    for (const [clientId, state] of states) {
      const reason = this.refusal({ documentName, state, signedInAs, clientId, owners, published });
      if (reason) {
        states.delete(clientId);
        this.logger.debug({ documentName, clientId, reason }, 'Dropped an awareness state');
      }
    }
  }

  /** Says why a state may not be relayed, or returns null when it may; binds the client id when it may. */
  private refusal(received: {
    documentName: string;
    state: unknown;
    signedInAs: unknown;
    clientId: number;
    owners: Map<number, string>;
    published: Set<number>;
  }): string | null {
    const { documentName, state, signedInAs, clientId, owners, published } = received;
    const owner = owners.get(clientId);
    if (owner !== undefined && owner !== signedInAs) return 'client id of another user';
    const parsed = parseAwarenessState(documentName, state);
    if (!parsed) return 'malformed';
    if (!parsed.user) return owner === undefined ? 'empty state for an unbound client id' : null;
    if (parsed.user.userId !== signedInAs) return 'impersonation';
    if (!published.has(clientId)) {
      if (published.size >= MAX_CLIENT_IDS_PER_CONNECTION) return 'too many client ids';
      published.add(clientId);
    }
    owners.set(clientId, parsed.user.userId);
    return null;
  }
}
