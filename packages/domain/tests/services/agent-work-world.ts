import { AgentEditSession, AgentEditSessionId, StopAgentWork } from '../../src';
import type { AgentGrantId, AgentGrantRepository, Clock, FileNodeId, ProjectId, StreamRegistry } from '../../src';
import { FileNodeId as FileId, YjsStateId } from '../../src';
import { InMemoryAgentEditSessionRepository } from '../ports/agent/in-memory-agent-edit-session.repository';
import { InMemoryCollaborativeDocumentService } from '../ports/storage/in-memory-collaborative-document-service';

/** What agents have open, over in-memory stores. */
export interface AgentWorkWorld {
  /** Ends it. */
  readonly work: StopAgentWork;
  /** The stored edit sessions. */
  readonly sessions: InMemoryAgentEditSessionRepository;
  /** The live side that shows them. */
  readonly live: InMemoryCollaborativeDocumentService;
  /**
   * Opens an edit session, stored and shown.
   *
   * @param grantId - Whose.
   * @param projectId - Where.
   * @param seq - Distinguishes the session's id.
   * @returns Once people see it.
   */
  openSession(grantId: AgentGrantId, projectId: ProjectId, seq: number): Promise<void>;
  /**
   * Lists the sessions people still see that are still stored as open.
   *
   * @returns Their ids; one that is only shown, or only stored, fails the caller's comparison.
   */
  open(): Promise<{ readonly shown: string[]; readonly stored: string[] }>;
}

/**
 * Builds the id of a session.
 *
 * @param seq - Distinguishes it.
 * @returns A valid v4 uuid.
 */
export function sessionId(seq: number): string {
  return `550e8400-e29b-41d4-a716-${String(446_655_460_000 + seq).padStart(12, '0')}`;
}

/**
 * Builds what ends agents' streams and edit sessions, over the caller's streams and grants.
 *
 * @param world - The streams, the grants and the clock the caller uses.
 * @returns The service with its stores.
 */
export function agentWorkWorld(world: { readonly streams: StreamRegistry; readonly grants: Pick<AgentGrantRepository, 'findById'>; readonly clock: Clock }): AgentWorkWorld {
  const { streams, grants, clock } = world;
  const sessions = new InMemoryAgentEditSessionRepository(grants);
  const live = new InMemoryCollaborativeDocumentService(clock);
  const work = new StopAgentWork({ streams, sessions, collaboration: live, clock });
  const opened: { grantId: AgentGrantId; id: AgentEditSessionId }[] = [];
  return {
    work,
    sessions,
    live,
    async openSession(grantId, projectId, seq) {
      const id = AgentEditSessionId.create(sessionId(seq));
      const fileNodeId: FileNodeId = FileId.create(sessionId(seq + 1000));
      opened.push({ grantId, id });
      await sessions.create(
        AgentEditSession.open({ id, grantId, projectId, fileNodeIds: [fileNodeId], lastSeen: new Map(), activity: 'EDITING' }, clock.now()),
        100,
      );
      await live.updateAgentPresence({
        projectId,
        sessionId: id.value,
        touch: null,
        upsert: {
          grantId,
          files: [{ yjsStateId: YjsStateId.create(sessionId(seq + 2000)), fileNodeId }],
          agentName: 'Writer',
          onBehalfOf: 'Ann',
          activity: 'EDITING',
          claims: null,
        },
        remove: false,
        deadline: new Date(clock.now().getTime() + 1000),
      });
    },
    async open() {
      const stored: string[] = [];
      for (const { grantId, id } of opened) {
        const found = await sessions.findOpen(grantId, id, clock.now());
        if (found !== null) stored.push(id.value);
      }
      return { shown: live.sessions().map((session) => session.sessionId), stored };
    },
  };
}
