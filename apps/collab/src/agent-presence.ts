import * as Y from 'yjs';
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate, removeAwarenessStates } from 'y-protocols/awareness';
import type { Document, Extension, Hocuspocus, beforeHandleAwarenessPayload, afterLoadDocumentPayload } from '@hocuspocus/server';
import type { AgentPresenceEntry, AgentPresencePublisher, PublishedPlace } from '@asciidocollab/domain';
import { claimsToBeAgent, presenceRoomName } from '@asciidocollab/shared';
import type { AgentAwarenessPlace, AgentAwarenessState } from '@asciidocollab/shared';
import { toBase64 } from './endpoint-body.js';
import { roomNameOf } from './yjs-live-document-gateway.js';

/** The agent design token, as every browser resolves it. */
const AGENT_COLOR = 'hsl(var(--agent))';

/** The awareness client of one session. */
interface SessionClient {
  entry: AgentPresenceEntry;
  /** What browsers see, serialized to tell whether a request changed it. */
  shown: string;
  readonly awareness: Awareness;
  readonly document: Y.Doc;
}

function placeOf({ yjsStateId, anchor }: PublishedPlace): AgentAwarenessPlace {
  return { yjsStateId: yjsStateId.value, relPos: toBase64(anchor) };
}

function stateOf({ sessionId, agentName, onBehalfOf, activity, files, claims, cursor }: AgentPresenceEntry): AgentAwarenessState {
  const at = (cursor && files.find(({ yjsStateId }) => yjsStateId.equals(cursor.yjsStateId))) ?? files.at(0);
  return {
    sessionId,
    user: { kind: 'agent', agentName, onBehalfOf, color: AGENT_COLOR },
    activity,
    openFileNodeId: at?.fileNodeId.value ?? null,
    claimedRanges: claims.map((claim) => placeOf(claim)),
    agentCursor: cursor === null ? null : placeOf(cursor),
  };
}

/** Names the rooms a session shows in: its documents' and its project's. */
function roomsOf({ projectId, files }: AgentPresenceEntry): string[] {
  return [presenceRoomName(projectId.value), ...files.map(({ yjsStateId }) => roomNameOf({ projectId, yjsStateId }))];
}

/**
 * Shows agents through Yjs awareness, as one client of its own per edit session: browsers see it come, change
 * and leave as they see each other. The client's state is copied into the rooms that are loaded, and into a
 * room loaded later by {@link AgentPresenceExtension}. Awareness forgets a client that says nothing for thirty
 * seconds; the client of a session repeats itself every fifteen until it is cleared, so an entry stands exactly
 * as long as its caller wants it to.
 */
export class AwarenessAgentPresencePublisher implements AgentPresencePublisher {
  private readonly sessions = new Map<string, SessionClient>();

  /**
   * @param hocuspocus - Gives the server that owns the rooms; asked when needed, as the server is built after this.
   */
  constructor(private readonly hocuspocus: () => Pick<Hocuspocus, 'documents'>) {}

  /**
   * Shows an entry, in place of the session's earlier one.
   *
   * @param entry - What to show.
   * @returns Once it is on its way to everyone connected.
   * @throws {Error} Never.
   */
  async publish(entry: AgentPresenceEntry): Promise<void> {
    const client = this.sessions.get(entry.sessionId) ?? this.connect(entry);
    const rooms = new Set(roomsOf(entry));
    const left = roomsOf(client.entry).filter((room) => !rooms.has(room));
    const added = [...rooms].filter((room) => !roomsOf(client.entry).includes(room));
    client.entry = entry;
    for (const room of this.loaded(left)) removeAwarenessStates(room.awareness, [client.awareness.clientID], null);
    const state = stateOf(entry);
    const shown = JSON.stringify(state);
    if (shown !== client.shown) {
      client.shown = shown;
      client.awareness.setLocalState(state);
    }
    for (const room of this.loaded(added)) this.copy(client, room);
  }

  /**
   * Takes a session's entry away.
   *
   * @param sessionId - Whose entry goes.
   * @returns Once everyone connected is told.
   * @throws {Error} Never.
   */
  async clear(sessionId: string): Promise<void> {
    const client = this.sessions.get(sessionId);
    if (client === undefined) return;
    // Says goodbye through the update handler, then stops repeating itself.
    client.document.destroy();
    this.sessions.delete(sessionId);
  }

  /**
   * Lists what is shown now.
   *
   * @returns Every entry, in the order they first appeared.
   * @throws {Error} Never.
   */
  async entries(): Promise<readonly AgentPresenceEntry[]> {
    return [...this.sessions.values()].map(({ entry }) => entry);
  }

  /**
   * Takes every entry away, for a server that stops.
   *
   * @returns Once no session repeats itself any more.
   * @throws {Error} Never.
   */
  async close(): Promise<void> {
    for (const sessionId of this.sessions.keys()) await this.clear(sessionId);
  }

  /**
   * Shows the sessions of a room that was just loaded.
   *
   * @param room - What Hocuspocus loaded.
   */
  enter(room: Document): void {
    for (const client of this.sessions.values()) if (roomsOf(client.entry).includes(room.name)) this.copy(client, room);
  }

  /**
   * Tells whether an awareness client is an agent's.
   *
   * @param clientId - Any client id of a room.
   * @returns True for the client of a session that is shown.
   */
  owns(clientId: number): boolean {
    return [...this.sessions.values()].some(({ awareness }) => awareness.clientID === clientId);
  }

  private connect(entry: AgentPresenceEntry): SessionClient {
    const document = new Y.Doc();
    const client: SessionClient = { entry, shown: '', awareness: new Awareness(document), document };
    client.awareness.on('update', () => {
      for (const room of this.loaded(roomsOf(client.entry))) this.copy(client, room);
    });
    this.sessions.set(entry.sessionId, client);
    return client;
  }

  private copy({ awareness }: SessionClient, room: Document): void {
    applyAwarenessUpdate(room.awareness, encodeAwarenessUpdate(awareness, [awareness.clientID]), { source: 'local' });
  }

  private loaded(rooms: readonly string[]): Document[] {
    const { documents } = this.hocuspocus();
    return rooms.flatMap((name) => documents.get(name) ?? []);
  }
}

/**
 * Brings agents into the rooms that are loaded after they appeared, and keeps browsers from passing for one: a
 * browser's update may neither carry an entry of the agent kind nor speak for a client that is an agent's. Such
 * entries are dropped rather than refused, because every honest browser sends back the entries it was sent.
 */
export class AgentPresenceExtension implements Extension {
  /**
   * @param publisher - The sessions shown.
   */
  constructor(private readonly publisher: Pick<AwarenessAgentPresencePublisher, 'enter' | 'owns'>) {}

  /**
   * Shows the agents of a room to those who open it.
   *
   * @param payload - The loaded room.
   * @returns Once shown.
   * @throws {Error} Never.
   */
  async afterLoadDocument({ document }: Pick<afterLoadDocumentPayload, 'document'>): Promise<void> {
    this.publisher.enter(document);
  }

  /**
   * Drops from a client's update what only the server may say.
   *
   * @param payload - The states the client sent, by client id.
   * @returns Once dropped.
   * @throws {Error} Never.
   */
  async beforeHandleAwareness({ states }: Pick<beforeHandleAwarenessPayload, 'states'>): Promise<void> {
    for (const [clientId, state] of states) if (claimsToBeAgent(state) || this.publisher.owns(clientId)) states.delete(clientId);
  }
}
