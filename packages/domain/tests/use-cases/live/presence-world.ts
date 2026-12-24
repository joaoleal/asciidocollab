import type { AgentPresenceRequest, AgentSessionPresence, LiveDocumentKey, RegionClaimRequest, RevisionAuthor } from '../../../src';
import { ReadChangesSinceUseCase, TakeRegionClaimsUseCase, UpdateAgentPresenceUseCase } from '../../../src';
import { FileNodeId } from '../../../src/value-objects/ids/file-node-id';
import { AgentGrantId } from '../../../src/value-objects/ids/agent-grant-id';
import { YjsStateId } from '../../../src/value-objects/ids/yjs-state-id';
import { InMemoryRegionClaimStore } from '../../ports/live/in-memory-region-claim-store';
import { DOCUMENT, GRANT, liveWorld, PROJECT } from './live-world';

/** Another agent. */
export const OTHER_GRANT = AgentGrantId.create('550e8400-e29b-41d4-a716-446655440063');

/** A second document of the project. */
export const SECOND: LiveDocumentKey = { projectId: PROJECT, yjsStateId: YjsStateId.create('550e8400-e29b-41d4-a716-446655440061') };

/** The files of the two documents. */
export const FILE = FileNodeId.create('550e8400-e29b-41d4-a716-446655440064');
export const SECOND_FILE = FileNodeId.create('550e8400-e29b-41d4-a716-446655440065');

/** Six lines of four characters and a break each: line n starts at (n - 1) * 5. */
export const TEXT = 'aaaa\nbbbb\ncccc\ndddd\neeee\nffff';

/** What the first agent's session shows. */
export const WRITER: AgentSessionPresence = {
  grantId: GRANT,
  files: [{ yjsStateId: DOCUMENT.yjsStateId, fileNodeId: FILE }, { yjsStateId: SECOND.yjsStateId, fileNodeId: SECOND_FILE }],
  agentName: 'Writer',
  onBehalfOf: 'Alice',
  activity: 'EDITING',
};

/** What the second agent's session shows. */
export const EDITOR: AgentSessionPresence = { ...WRITER, grantId: OTHER_GRANT, agentName: 'Editor', onBehalfOf: 'Bob' };

/**
 * Builds the live side with claims and presence, both documents holding {@link TEXT}.
 *
 * @returns The stores, the use cases and shorthands for what the tests do over and over.
 */
export async function presenceWorld() {
  const world = { ...liveWorld(), claims: new InMemoryRegionClaimStore() };
  world.gateway.seed(DOCUMENT, TEXT);
  world.gateway.seed(SECOND, TEXT);
  const takeRegionClaims = new TakeRegionClaimsUseCase(world);
  const updatePresence = new UpdateAgentPresenceUseCase({ ...world, takeRegionClaims });
  const readChanges = new ReadChangesSinceUseCase(world);
  const versionOf = async (document: LiveDocumentKey): Promise<number> => {
    const version = await world.journal.current(document, world.clock.now());
    return version.value;
  };
  const start = await versionOf(DOCUMENT);
  const starts = new Map([[DOCUMENT, start], [SECOND, await versionOf(SECOND)]]);

  /** Names lines of a document as a claim, at its current version unless told otherwise. */
  const lines = (from: number, to: number, document = DOCUMENT, baseVersion = starts.get(document) ?? 0): RegionClaimRequest => ({
    yjsStateId: document.yjsStateId,
    baseVersion,
    from: (from - 1) * 5,
    to: to * 5 - 1,
  });
  const request = (sessionId: string, upsert: AgentPresenceRequest['upsert']): AgentPresenceRequest => ({
    projectId: PROJECT,
    sessionId,
    touch: null,
    upsert,
    remove: upsert === null,
    deadline: new Date(world.clock.now().getTime() + 1000),
  });

  return {
    ...world,
    takeRegionClaims,
    updatePresence,
    readChanges,
    lines,
    request,
    start,
    starts,
    versionOf,
    /** Lets a session show itself with claims, or keep those it has. */
    show: (sessionId: string, presence: AgentSessionPresence, claims: readonly RegionClaimRequest[] | null = null) =>
      updatePresence.execute(request(sessionId, { ...presence, claims })),
    /** Lets somebody's change land in the text and the journal. */
    async write(author: RevisionAuthor, from: number, to: number, insert: string, document = DOCUMENT): Promise<void> {
      const removed = world.gateway.textOf(document).slice(from, to);
      world.gateway.type(document, { from, to }, insert);
      await world.journal.append(document, { author, edits: [{ from, to, insert, removed }] }, world.clock.now());
    },
    /** Reads which text a session's shown claims cover now. */
    async claimedText(sessionId: string): Promise<string[]> {
      const entries = await world.publisher.entries();
      const entry = entries.find((shown) => shown.sessionId === sessionId);
      const texts: string[] = [];
      for (const { yjsStateId, anchor } of entry?.claims ?? []) {
        texts.push(
          await world.gateway.transact({ projectId: PROJECT, yjsStateId }, null, (live) => {
            const range = live.resolve(anchor);
            return range === null ? '' : live.text().slice(range.from, range.to);
          }),
        );
      }
      return texts;
    },
  };
}
