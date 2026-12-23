import * as Y from 'yjs';
import type { Document, Hocuspocus } from '@hocuspocus/server';
import { UserId } from '@asciidocollab/domain';
import { COLLAB_TEXT_NAME, packRelativePositionPair } from '@asciidocollab/shared';
import type {
  ChangeAttribution,
  FollowingRange,
  LiveDocumentGateway,
  LiveDocumentKey,
  LivePerson,
  LiveRange,
  LiveTextDocument,
  YjsStateStore,
} from '@asciidocollab/domain';
import { offsetOfPosition, resolveAnchorRange } from './anchor-positions.js';
import type { FileTexts } from './apply-edits.js';

/**
 * Key of the direct-connection context that carries who a change is attributed to; the revision
 * recorder reads it off the transaction origin.
 */
export const LIVE_ATTRIBUTION_CONTEXT_KEY = 'liveAttribution';

/**
 * Names a document's room.
 *
 * @param document - The live document.
 * @returns `<projectId>/<yjsStateId>`.
 */
export function roomNameOf(document: LiveDocumentKey): string {
  return `${document.projectId.value}/${document.yjsStateId.value}`;
}

/**
 * Finds the cursor a browser publishes over awareness, which may say anything.
 *
 * @param state - The awareness state of one browser window.
 * @param document - The document it is in.
 * @returns The offset of the cursor, or null when it is not in the text.
 */
function cursorOf(state: Record<string, unknown> | undefined, document: Document): number | null {
  const cursor: unknown = state?.cursor;
  if (typeof cursor !== 'object' || cursor === null || !('head' in cursor)) return null;
  try {
    return offsetOfPosition(Y.createRelativePositionFromJSON(cursor.head), document);
  } catch {
    return null;
  }
}

/** The live text of one Y.Doc inside one transaction (or one read). */
class YjsLiveText implements LiveTextDocument {
  private readonly ytext: Y.Text;

  /**
   * @param document - The document worked on.
   * @param writable - False for a read, which may not replace.
   */
  constructor(
    private readonly document: Y.Doc,
    private readonly writable: boolean,
  ) {
    this.ytext = document.getText(COLLAB_TEXT_NAME);
  }

  text(): string {
    return this.ytext.toString();
  }

  resolve(anchor: FollowingRange): LiveRange | null {
    return resolveAnchorRange(anchor, this.document);
  }

  anchorFor(range: LiveRange): FollowingRange {
    return packRelativePositionPair(
      Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(this.ytext, range.from)),
      Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(this.ytext, range.to, -1)),
    );
  }

  replace(range: LiveRange, insert: string): void {
    if (!this.writable) throw new Error('A read may not change the document');
    if (range.to > range.from) this.ytext.delete(range.from, range.to - range.from);
    if (insert !== '') this.ytext.insert(range.from, insert);
  }
}

/**
 * The live documents of this collaboration server, behind the domain's `LiveDocumentGateway`; the only
 * Yjs-aware piece of the live side. `exclusive` is a promise queue per document. A write runs in one
 * Yjs transaction on a direct connection whose context carries the attribution, so the revision recorder
 * journals it as one change of that author; a dormant room is loaded for it and written back after. A read
 * of a loaded room reads the live document; a read of a dormant room decodes its saved state without
 * loading it (the same items, so anchors made there resolve once it is loaded), and loads it only when it
 * has never been saved, or when its file was saved since, which the load takes in.
 */
export class YjsLiveDocumentGateway implements LiveDocumentGateway {
  private readonly queues = new Map<string, Promise<void>>();

  /**
   * @param hocuspocus - The server owning the live documents.
   * @param yjsStateStore - Saved states, read for a dormant room.
   * @param files - Tells whether a saved state still matches its file; a state the file moved on from is
   *   loaded instead, which brings the file's text into it. Left out where no file backs a document.
   */
  constructor(
    private readonly hocuspocus: Pick<Hocuspocus, 'openDirectConnection' | 'documents'>,
    private readonly yjsStateStore: Pick<YjsStateStore, 'load'>,
    private readonly files?: Pick<FileTexts, 'matchesFile'>,
  ) {}

  /**
   * Runs work alone on a document.
   *
   * @param document - Document whose queue the work joins.
   * @param work - Asynchronous work that must not overlap other exclusive work on the document.
   * @returns What the work returns.
   * @throws {Error} Whatever the work throws.
   */
  async exclusive<T>(document: LiveDocumentKey, work: () => Promise<T>): Promise<T> {
    const key = roomNameOf(document);
    const previous = this.queues.get(key) ?? Promise.resolve();
    const run = previous.then(work);
    const settled = run.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(key, settled);
    try {
      return await run;
    } finally {
      if (this.queues.get(key) === settled) this.queues.delete(key);
    }
  }

  /**
   * Runs synchronous work on the live text: a write as one Yjs transaction, a read without one.
   *
   * @param document - Document worked on; a dormant one is read from its saved state or loaded.
   * @param attribution - Who the change is attributed to, or null for a read.
   * @param work - The work on the text.
   * @returns What the work returns.
   * @throws {Error} When the room cannot be loaded, or whatever the work throws.
   */
  async transact<T>(document: LiveDocumentKey, attribution: ChangeAttribution | null, work: (live: LiveTextDocument) => T): Promise<T> {
    const name = roomNameOf(document);
    if (attribution === null) {
      const loaded = this.hocuspocus.documents.get(name);
      if (loaded !== undefined) return work(new YjsLiveText(loaded, false));
      const state = await this.yjsStateStore.load(document.projectId, document.yjsStateId);
      if (state !== null) {
        const saved = new Y.Doc();
        try {
          Y.applyUpdate(saved, state);
          // A file saved since the state last saw it is newer; loading the room takes it in.
          if (this.files === undefined || (await this.files.matchesFile(name, saved))) return work(new YjsLiveText(saved, false));
        } finally {
          saved.destroy();
        }
      }
    }
    const connection = await this.hocuspocus.openDirectConnection(name, { [LIVE_ATTRIBUTION_CONTEXT_KEY]: attribution });
    try {
      const results: T[] = [];
      await connection.transact((live) => {
        results.push(work(new YjsLiveText(live, attribution !== null)));
      });
      if (results.length !== 1) throw new Error('The transaction did not run');
      return results[0];
    } finally {
      await connection.disconnect();
    }
  }

  /**
   * Tells whether a room is loaded.
   *
   * @param document - Document whose room is looked up.
   * @returns True while the room is in memory.
   * @throws {Error} Never in practice.
   */
  async isLoaded(document: LiveDocumentKey): Promise<boolean> {
    return this.hocuspocus.documents.has(roomNameOf(document));
  }

  /**
   * Lists who has a room open. Who somebody is comes from the signed-in connection, never from what the
   * browser says of itself; only where the cursor is does.
   *
   * @param document - Document whose room is looked at.
   * @returns Each person once, with the cursor of the first of their windows that has one.
   * @throws {Error} Never in practice.
   */
  async people(document: LiveDocumentKey): Promise<readonly LivePerson[]> {
    const room = this.hocuspocus.documents.get(roomNameOf(document));
    const people = new Map<string, LivePerson>();
    for (const connection of room?.getConnections() ?? []) {
      const { userId }: { userId?: unknown } = connection.context ?? {};
      if (room === undefined || typeof userId !== 'string') continue;
      const cursors = [...room.getClients(connection)].map((client) => cursorOf(room.awareness.getStates().get(client), room));
      const cursor = people.get(userId)?.cursor ?? cursors.find((offset) => offset !== null) ?? null;
      people.set(userId, { userId: UserId.create(userId), cursor });
    }
    return [...people.values()];
  }
}
