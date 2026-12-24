import type { DocumentRepository } from '../../ports/file-tree/document.repository';
import type { AgentPresencePublisher } from '../../ports/live/agent-presence-publisher';
import type { LiveDocumentGateway } from '../../ports/live/live-document-gateway';
import type { RegionClaimStore } from '../../ports/live/region-claim-store';
import type { FilePresence } from '../../ports/storage/collaborative-document-service';
import type { Clock } from '../../ports/time/clock';
import { linesClaimed } from '../../text/changed-places';
import { TextPlaces } from '../../text/text-anchor';
import type { FileNodeId } from '../../value-objects/ids/file-node-id';
import type { ProjectId } from '../../value-objects/ids/project-id';

/** Where presence on a file is read. */
export interface ReadFilePresenceDependencies {
  /** What people see of agents. */
  readonly publisher: Pick<AgentPresencePublisher, 'entries'>;
  /** The claims, with when each lapses. */
  readonly claims: Pick<RegionClaimStore, 'liveFor'>;
  /** The people with the document open, and the text lines are counted in. */
  readonly gateway: Pick<LiveDocumentGateway, 'people' | 'transact'>;
  /** Finds the live document of a file. */
  readonly documents: Pick<DocumentRepository, 'findByFileNodeId'>;
  /** Decides which claims still count. */
  readonly clock: Clock;
}

/**
 * Tells who is in a file now: the agents with an edit session on it and the lines they claimed, and the
 * people who have it open and the line each is in.
 */
export class ReadFilePresenceUseCase {
  /**
   * @param deps - The publisher, the claims, the gateway, the document lookup and the clock.
   */
  constructor(private readonly deps: ReadFilePresenceDependencies) {}

  /**
   * Reads who is there.
   *
   * @param projectId - The project; the API has checked the file is in it and who may ask.
   * @param fileNodeId - Whose readers and writers are asked for.
   * @returns The agents and the people; nobody for a file without a live document.
   * @throws {Error} When the document cannot be read, or on a storage failure.
   */
  async execute(projectId: ProjectId, fileNodeId: FileNodeId): Promise<FilePresence> {
    const { publisher, claims, gateway, documents, clock } = this.deps;
    const file = await documents.findByFileNodeId(fileNodeId);
    if (file === null) return { agents: [], people: [] };
    const document = { projectId, yjsStateId: file.yjsStateId };
    const entries = await publisher.entries();
    const here = entries.filter((entry) => entry.projectId.equals(projectId) && entry.files.some((own) => own.fileNodeId.equals(fileNodeId)));
    const live = here.length === 0 ? [] : await claims.liveFor(document, clock.now());
    const people = await gateway.people(document);
    if (here.length === 0 && people.length === 0) return { agents: [], people: [] };

    return gateway.transact(document, null, (content) => {
      const text = content.text();
      const lines = new TextPlaces(text, () => []);
      return {
        agents: here.map(({ sessionId, agentName, onBehalfOf, activity }) => ({
          agentName,
          onBehalfOf,
          activity,
          claims: live.flatMap((claim) => {
            const range = claim.sessionId === sessionId ? content.resolve(claim.anchor) : null;
            return range === null ? [] : linesClaimed(text, [range]).map((span) => ({ lines: span, until: claim.expiresAt }));
          }),
        })),
        people: people.map(({ userId, cursor }) => ({ userId, line: cursor === null ? null : lines.lineAt(cursor) })),
      };
    });
  }
}
