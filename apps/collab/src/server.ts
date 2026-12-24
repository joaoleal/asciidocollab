import { Server } from '@hocuspocus/server';
import type {
  Extension,
  onConnectPayload,
  onDisconnectPayload,
  beforeHandleMessagePayload,
  WebSocketLike,
} from '@hocuspocus/server';
import type { SystemSettingRepository, DocumentRepository } from '@asciidocollab/domain';
import { YjsStateId, ProjectId, DocumentId } from '@asciidocollab/domain';
import type { Result } from '@asciidocollab/domain';
import { PRESENCE_ROOM_PREFIX, isPresenceRoom, parseContentRoom } from '@asciidocollab/shared';
import pino from 'pino';
import { COLLAB_LOG_REDACT_PATHS } from './log-redaction.js';
import { UnloadGuardExtension } from './extensions/unload-guard.js';
import { AwarenessGuardExtension } from './extensions/awareness-guard.js';
import { RoomSessions } from './room-sessions.js';

const defaultLogger = pino({ redact: [...COLLAB_LOG_REDACT_PATHS] });

/** The single document lookup the session-lifecycle hooks need (ISP: narrower than DocumentRepository). */
export type DocumentByYjsStateLookup = Pick<DocumentRepository, 'findByYjsStateId'>;

const COLLAB_WRITEBACK_INTERVAL_KEY = 'collaboration.writeback_interval_seconds';
const COLLAB_WRITEBACK_INTERVAL_DEFAULT = 30;

/** Callbacks invoked when the first client joins or the last client leaves a room. */
export interface SessionCallbacks {
  /**
   * Called when the first client connects to a room.
   *
   * @param projectId - The project that owns the document.
   * @param documentId - The document being opened for collaboration.
   * @returns Result indicating success or failure.
   */
  onRoomOpen(projectId: ProjectId, documentId: DocumentId): Promise<Result<void, Error>>;
  /**
   * Called when the last client disconnects from a room.
   *
   * @param projectId - The project that owns the document.
   * @param documentId - The document being closed.
   * @returns Result indicating success or failure.
   */
  onRoomClose(projectId: ProjectId, documentId: DocumentId): Promise<Result<void, Error>>;
  /**
   * Called when a connection is refused here after every extension accepted it.
   *
   * Hocuspocus fires no `onDisconnect` for such a connection, so whatever an extension reserved for
   * it has to be freed now.
   *
   * @param socketId - Hocuspocus' id of the refused connection.
   */
  onConnectionRejected?(socketId: string): void;
}

/** The part of a `ws` state machine that says the other side is gone, or going. */
const SOCKET_CLOSING = 2;

/**
 * Refuses a connection whose client has already gone. Not an `Error`: Hocuspocus prints those, and a
 * reader who clicks through files quickly is nothing to report.
 */
const CLIENT_LEFT = { code: 1001, reason: 'Going Away' };

/**
 * Refuses a connection to a document that was deleted, as when its project goes while somebody opens it.
 * Not an `Error` either, for the same reason.
 */
const DOCUMENT_GONE = { code: 1008, reason: 'Policy Violation' };

/** WebSocket close code for an over-limit message (RFC 6455 "Message Too Big"). */
const MESSAGE_TOO_BIG = { code: 1009, reason: 'Message Too Big' };

/**
 * Builds a `beforeHandleMessage` guard that rejects an inbound
 * collaboration message larger than `maxPayloadBytes`, closing the connection
 * (code 1009) without crashing the server.
 */
export function createMaxPayloadGuard(maxPayloadBytes: number) {
  return async (payload: beforeHandleMessagePayload): Promise<void> => {
    if (payload.update.byteLength > maxPayloadBytes) {
      throw MESSAGE_TOO_BIG;
    }
  };
}

/** Parses a presence room name (`presence/<projectId>`) into its typed `ProjectId`. */
export function parsePresenceRoom(documentName: string) {
  if (!isPresenceRoom(documentName)) {
    throw new Error(`Invalid presence room name (expected "presence/<projectId>"): ${documentName}`);
  }
  return { projectId: ProjectId.create(documentName.slice(PRESENCE_ROOM_PREFIX.length)) };
}

/** Parses a Hocuspocus room name of the form `<projectId>/<yjsStateId>` into typed value objects. */
export function parseRoomName(documentName: string) {
  // Fail clearly on a malformed name rather than fabricating ids from slice(0, -1)/slice(0).
  const parsed = parseContentRoom(documentName);
  if (!parsed) {
    throw new Error(`Invalid room name (expected "<projectId>/<yjsStateId>"): ${documentName}`);
  }
  return {
    projectId: ProjectId.create(parsed.projectId),
    yjsStateId: YjsStateId.create(parsed.yjsStateId),
  };
}

/** Creates and returns a configured Hocuspocus server instance. */
export async function createCollabServer(
  config: { port: number; maxPayloadBytes?: number; logger?: pino.Logger; now?: () => number },
  extensions: Extension[],
  systemSettingRepo: SystemSettingRepository,
  sessionCallbacks?: SessionCallbacks,
  documentRepository?: DocumentByYjsStateLookup,
): Promise<Server> {
  // Inject the composition-root logger so session-hook logs share its redaction config; fall back
  // to a module default for callers (e.g. tests) that do not supply one.
  const logger = config.logger ?? defaultLogger;
  const intervalString = await systemSettingRepo.get(COLLAB_WRITEBACK_INTERVAL_KEY);
  const intervalSeconds = intervalString
    ? Number.parseInt(intervalString, 10)
    : COLLAB_WRITEBACK_INTERVAL_DEFAULT;
  const maxDebounce = intervalSeconds * 1000;

  // Both are only read from the hooks, which cannot run before the server below exists.
  const sessions = new RoomSessions(() => server.hocuspocus);
  // Every open socket by its upgrade request, with the document behind each room it opened a session for.
  const sockets = new WeakMap<Request, { socket: WebSocketLike; documents: Map<string, DocumentId> }>();

  /** Hocuspocus does not tell a hook that the client has already gone, so the hooks ask its socket. */
  const hasLeft = (request: Request): boolean => (sockets.get(request)?.socket.readyState ?? 0) >= SOCKET_CLOSING;

  /** Opens the session row of a content room, and takes it back if the client left in the meantime. */
  const openSession = async (payload: onConnectPayload, callbacks: SessionCallbacks, documents: DocumentByYjsStateLookup) => {
    const { documentName } = payload;
    const { projectId, yjsStateId } = parseRoomName(documentName);
    const document = await documents.findByYjsStateId(yjsStateId);
    if (!document) throw DOCUMENT_GONE;
    if (hasLeft(payload.request)) throw CLIENT_LEFT;
    const result = await sessions.open(documentName, () => callbacks.onRoomOpen(projectId, document.id));
    if (!result.success) {
      // A row of a document deleted since the lookup above can not be written.
      const isGone = await documents.findByYjsStateId(yjsStateId).then((found) => found === null, () => false);
      if (isGone) throw DOCUMENT_GONE;
      logger.error({ err: result.error, documentName }, 'Failed to open collaboration session; rejecting connection to preserve the edit lock');
      throw result.error;
    }
    // From here to the moment Hocuspocus owns the connection nothing waits for I/O, so a client that
    // is still here now gets its onDisconnect. One that is not never will: without this its row would
    // keep the file locked against saves and deletes until the server restarts.
    if (hasLeft(payload.request)) {
      await closeSession(documentName, callbacks, projectId, document.id);
      throw CLIENT_LEFT;
    }
    sockets.get(payload.request)?.documents.set(documentName, document.id);
    // Best-effort fast path: stash the documentId so onDisconnect can skip a DB lookup IF the
    // context is preserved. Hocuspocus does NOT reliably carry the onConnect-mutated context
    // into onDisconnect, so onDisconnect must (and does) fall back to a yjsStateId lookup.
    payload.context.documentId = document.id;
  };

  /** Removes the session row of a room nobody is in any more. */
  const closeSession = (documentName: string, callbacks: SessionCallbacks, projectId: ProjectId, documentId: DocumentId) =>
    sessions.closeIfEmpty(documentName, async () => {
      const result = await callbacks.onRoomClose(projectId, documentId);
      if (!result.success) {
        logger.error({ err: result.error, documentName }, 'Failed to close collaboration session');
      }
    });

  const onConnect = sessionCallbacks && documentRepository
    ? async (payload: onConnectPayload) => {
        // This hook creates the CollaborationSession row behind the active-session edit lock
        // (spec-018): while a room is open, REST PUT /content and delete on the file are
        // blocked. It therefore REJECTS (throws) on ANY failure rather than letting a live room
        // exist without its session row — an untracked-but-live room would let a concurrent REST
        // write bypass the lock and clobber live edits, AND would mismatch onDisconnect's
        // connection counting. onRoomOpen is an idempotent upsert, so calling it on every connect
        // is safe and avoids the two-simultaneous-first-connections race.
        //
        // It runs after every extension's onConnect, and Hocuspocus fires no onDisconnect for a
        // connection that is rejected here, so a rejection frees the connection-limit slot itself.
        // A document that fails to load after this hook is handled where it is loaded, below.
        try {
          if (hasLeft(payload.request)) throw CLIENT_LEFT;
          // Feature 024: presence rooms carry no document and have no CollaborationSession lifecycle —
          // skip the document lookup + session open entirely (parseRoomName would also reject them).
          if (isPresenceRoom(payload.documentName)) return;
          await openSession(payload, sessionCallbacks, documentRepository);
        } catch (error) {
          sessionCallbacks.onConnectionRejected?.(payload.socketId);
          if (error === DOCUMENT_GONE) {
            logger.info({ documentName: payload.documentName }, 'The document of this room no longer exists; rejecting connection');
          } else if (error !== CLIENT_LEFT) {
            logger.error({ err: error, documentName: payload.documentName }, 'Error in onConnect; rejecting connection');
          }
          throw error;
        }
      }
    : undefined;

  const onDisconnect = sessionCallbacks && documentRepository
    ? async (payload: onDisconnectPayload) => {
        // Feature 024: presence rooms have no CollaborationSession to close.
        if (isPresenceRoom(payload.documentName)) return;
        if (payload.clientsCount !== 0) return;

        try {
          const { projectId, yjsStateId } = parseRoomName(payload.documentName);
          // Resolve the documentId. Hocuspocus does NOT preserve the per-connection `context`
          // mutated in onConnect across to onDisconnect, so `context.documentId` is unreliable
          // (it is honoured as a fast path when present, e.g. in tests); otherwise look it up by
          // the room's yjsStateId. Without this, the session row would never be deleted and the
          // file would become permanently undeletable (an active-session 409).
          let documentId: DocumentId | undefined = payload.context?.documentId;
          if (!documentId) {
            const document = await documentRepository.findByYjsStateId(yjsStateId);
            documentId = document?.id;
          }
          if (!documentId) return;
          // Re-check connection count after the async lookup above — a new client may have
          // joined and called onRoomOpen while we were awaiting. If so, do not close the session.
          if (payload.document.getConnectionsCount() > 0) return;
          // Flush the pending write-back BEFORE the session row goes away.
          //
          // GetFileNodeContentUseCase reads a document's LIVE text only while its CollaborationSession
          // row exists, and otherwise trusts the file-store projection on the stated grounds that "a
          // dormant document's file store is already current (the collab server writes back on
          // disconnect)". But Hocuspocus runs that write-back only AFTER this hook resolves — it awaits
          // the onDisconnect hooks and only then invokes the onClose callback that executes the
          // debounced onStoreDocument. Closing the session first therefore opens a window in which the
          // row is gone AND the projection still holds pre-edit text, so every reader that samples
          // `GET /content` inside it gets stale content — and the web client caches file content
          // write-once (include-tree-fetcher skips any id already cached), so a single stale sample
          // sticks for the rest of the session. That is what made a child file's preview keep showing a
          // parent attribute's old value after the author edited it and switched files.
          //
          // `immediately: true` cancels the pending debounce and runs the same store hooks now,
          // serialised on the document's save mutex; afterwards Hocuspocus's own onClose sees nothing
          // debounced and takes its "already stored" branch, so the document is not stored twice.
          //
          // Failures are absorbed deliberately: a stuck store must never keep the session row alive,
          // which would 409 REST writes and make the file undeletable.
          try {
            await payload.instance.storeDocumentHooks(
              payload.document,
              {
                clientsCount: 0,
                document: payload.document,
                documentName: payload.documentName,
                instance: payload.instance,
                lastContext: payload.context,
                lastTransactionOrigin: null,
              },
              true,
            );
          } catch (error) {
            logger.error(
              { err: error, documentName: payload.documentName },
              'Failed to flush the write-back before closing the collaboration session; the file store may lag',
            );
          }
          await closeSession(payload.documentName, sessionCallbacks, projectId, documentId);
        } catch (error) {
          logger.error({ err: error, documentName: payload.documentName }, 'Error in onDisconnect');
        }
      }
    : undefined;

  const beforeHandleMessage = config.maxPayloadBytes
    ? createMaxPayloadGuard(config.maxPayloadBytes)
    : undefined;

  // The document of each load, by the connection settings Hocuspocus passes to both the load and its
  // hooks; they belong to one load alone.
  const loading = new WeakMap<object, { destroy(): void }>();
  const rememberLoading: Extension = {
    onLoadDocument: async ({ connectionConfig, document }) => { loading.set(connectionConfig, document); },
  };

  // Hocuspocus v4: `Server` is a class wrapping the WS server + a Hocuspocus instance. The v2
  // static `Server.configure({...})` is replaced by `new Server({...})`; `ServerConfiguration`
  // extends the Hocuspocus `Configuration`, so the hooks/extensions/debounce config still apply.
  const server = new Server({
    port: config.port,
    debounce: 2000,
    maxDebounce,
    // Every peer draws carets, names and avatars from awareness, so only well-formed states of the
    // signed-in user are relayed.
    extensions: [new UnloadGuardExtension(), new AwarenessGuardExtension({ logger, ...(config.now && { now: config.now }) }), rememberLoading, ...extensions],
    ...(onConnect && { onConnect }),
    ...(onDisconnect && { onDisconnect }),
    ...(beforeHandleMessage && { beforeHandleMessage }),
  });

  const accept = server.hocuspocus.handleConnection.bind(server.hocuspocus);
  server.hocuspocus.handleConnection = (socket, request, context) => {
    sockets.set(request, { socket, documents: new Map() });
    return accept(socket, request, context);
  };

  // Hocuspocus drops the half-made document of a failed load without destroying it, and the timer inside
  // keeps it in memory for good.
  const read = server.hocuspocus.loadDocument.bind(server.hocuspocus);
  server.hocuspocus.loadDocument = async (documentName, request, socketId, connection, context) => {
    try {
      return await read(documentName, request, socketId, connection, context);
    } catch (error) {
      loading.get(connection)?.destroy();
      throw error;
    }
  };

  // A failed load is told to every client that waited for it by a rejection here, and nowhere else:
  // Hocuspocus refuses those connections without an onDisconnect, so each gives back what it holds.
  const load = server.hocuspocus.createDocument.bind(server.hocuspocus);
  server.hocuspocus.createDocument = async (documentName, request, socketId, connection, context) => {
    try {
      return await load(documentName, request, socketId, connection, context);
    } catch (error) {
      // An edit the API applies loads documents too, but has no socket, session row or slot.
      const client = sockets.get(request);
      if (sessionCallbacks && client) {
        logger.error({ err: error, documentName }, 'Failed to load the document; rejecting connection');
        sessionCallbacks.onConnectionRejected?.(socketId);
        const documentId = client.documents.get(documentName);
        if (documentId) {
          await closeSession(documentName, sessionCallbacks, parseRoomName(documentName).projectId, documentId);
        }
      }
      throw error;
    }
  };

  return server;
}
