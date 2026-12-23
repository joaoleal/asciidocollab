import type { Connection, Document, Extension, beforeHandleAwarenessPayload } from '@hocuspocus/server';
import type { Logger } from 'pino';
import { parseAwarenessState } from '@asciidocollab/shared';

/** Options for {@link AwarenessGuardExtension}. */
export interface AwarenessGuardOptions {
  /** Pino logger that records each refused state at debug level. */
  logger: Logger;
}

/**
 * Relays only the awareness states a client is entitled to publish. Every client draws its peers'
 * carets, names, colours and avatars from these states, so a state is dropped from the update before
 * any peer sees it when it does not match the shared schema for its room, names a user other than the
 * one the connection signed in as, or claims a Yjs client id another connection already publishes.
 * Read-only connections publish awareness too, so they are checked the same way.
 */
export class AwarenessGuardExtension implements Extension {
  private readonly logger: Logger;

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
    for (const [clientId, state] of states) {
      const reason = this.refusal(documentName, state, signedInAs, clientId, document, connection);
      if (reason) {
        states.delete(clientId);
        this.logger.debug({ documentName, clientId, reason }, 'Dropped an awareness state');
      }
    }
  }

  /** Says why a state may not be relayed, or returns null when it may. */
  private refusal(
    documentName: string,
    state: unknown,
    signedInAs: unknown,
    clientId: number,
    document: Document,
    sender: Connection,
  ): string | null {
    const parsed = parseAwarenessState(documentName, state);
    if (!parsed) return 'malformed';
    if (parsed.user && parsed.user.userId !== signedInAs) return 'impersonation';
    const owner = document.getConnections().find((connection) => connection !== sender && document.getClients(connection).has(clientId));
    return owner ? 'client id of another connection' : null;
  }
}
