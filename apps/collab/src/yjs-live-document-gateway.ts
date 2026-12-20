import * as Y from 'yjs';
import type { Hocuspocus } from '@hocuspocus/server';
import { packRelativePositionPair, unpackRelativePositionPair } from '@asciidocollab/shared';
import type {
  ChangeAttribution,
  FollowingRange,
  LiveDocumentGateway,
  LiveDocumentKey,
  LiveRange,
  LiveTextDocument,
  YjsStateStore,
} from '@asciidocollab/domain';

/** The Y.Text name the editor binding and persistence use for document content. */
const CODEMIRROR_TEXT = 'codemirror';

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
 * Turns an opaque anchor back into a pair of relative positions.
 *
 * @param anchor - Bytes from {@link YjsLiveText.anchorFor}.
 * @returns The two positions, or null when the bytes are malformed.
 */
function decodeAnchor(anchor: FollowingRange): { start: Y.RelativePosition; end: Y.RelativePosition } | null {
  const unpacked = unpackRelativePositionPair(anchor);
  if (unpacked === null) return null;
  try {
    return { start: Y.decodeRelativePosition(unpacked.start), end: Y.decodeRelativePosition(unpacked.end) };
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
    this.ytext = document.getText(CODEMIRROR_TEXT);
  }

  text(): string {
    return this.ytext.toString();
  }

  resolve(anchor: FollowingRange): LiveRange | null {
    const positions = decodeAnchor(anchor);
    if (positions === null) return null;
    const start = Y.createAbsolutePositionFromRelativePosition(positions.start, this.document);
    const end = Y.createAbsolutePositionFromRelativePosition(positions.end, this.document);
    if (start === null || end === null || start.type !== this.ytext || end.type !== this.ytext) return null;
    return { from: Math.min(start.index, end.index), to: Math.max(start.index, end.index) };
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
 * has never been saved.
 */
export class YjsLiveDocumentGateway implements LiveDocumentGateway {
  private readonly queues = new Map<string, Promise<void>>();

  /**
   * @param hocuspocus - The server owning the live documents.
   * @param yjsStateStore - Saved states, read for a dormant room.
   */
  constructor(
    private readonly hocuspocus: Pick<Hocuspocus, 'openDirectConnection' | 'documents'>,
    private readonly yjsStateStore: Pick<YjsStateStore, 'load'>,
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
          return work(new YjsLiveText(saved, false));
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
}
