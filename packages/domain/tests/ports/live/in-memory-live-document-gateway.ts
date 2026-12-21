import type { LiveDocumentGateway, LivePerson, LiveRange, LiveTextDocument } from '../../../src/ports/live/live-document-gateway';
import type { ChangeAttribution, LiveDocumentKey } from '../../../src/ports/storage/collaborative-document-service';

interface LiveText {
  text: string;
  readonly anchors: Map<number, LiveRange | null>;
}

/** One change a transaction made, for assertions. */
export interface RecordedChange {
  readonly document: string;
  readonly attribution: ChangeAttribution | null;
  readonly replaces: number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function keyOf(document: LiveDocumentKey): string {
  return `${document.projectId.value}/${document.yjsStateId.value}`;
}

/**
 * Moves a tracked range over one replacement: before it, unchanged; after it, shifted; inside it, grown or
 * shrunk; a removal over one of its ends leaves the rest of it, and any other change there, nothing.
 */
function follow(range: LiveRange, from: number, to: number, insertLength: number): LiveRange | null {
  const delta = insertLength - (to - from);
  if (range.to <= from) return range;
  if (range.from >= to) return { from: range.from + delta, to: range.to + delta };
  // Inside it, the range keeps covering what is there now.
  if (range.from < from && to < range.to) return { from: range.from, to: range.to + delta };
  if (insertLength === 0 && (range.from < from || range.to > to)) return range.from < from ? { from: range.from, to: from } : { from, to: range.to + delta };
  return null;
}

/** Live documents as strings in a `Map`, with a promise queue per document, for domain tests. */
export class InMemoryLiveDocumentGateway implements LiveDocumentGateway {
  private readonly documents = new Map<string, LiveText>();
  private readonly queues = new Map<string, Promise<unknown>>();
  private nextAnchor = 1;
  /** Who has which document open. */
  private readonly present = new Map<string, readonly LivePerson[]>();
  /** Every change made, in order. */
  readonly changes: RecordedChange[] = [];
  /** Runs at the start of every transaction, as a person typing just then would; null for none. */
  beforeTransact: (() => void) | null = null;

  /**
   * Creates or replaces a document's text.
   *
   * @param document - The document.
   * @param text - Its text.
   */
  seed(document: LiveDocumentKey, text: string): void {
    this.documents.set(keyOf(document), { text, anchors: new Map() });
  }

  /**
   * Says who has a document open.
   *
   * @param document - The document.
   * @param people - The people and where their cursors are.
   */
  openFor(document: LiveDocumentKey, people: readonly LivePerson[]): void {
    this.present.set(keyOf(document), people);
  }

  /**
   * Types into a document outside any queue, as a person would.
   *
   * @param document - The document.
   * @param range - Where.
   * @param insert - What.
   */
  type(document: LiveDocumentKey, range: LiveRange, insert: string): void {
    this.replaceIn(this.require(document), range, insert);
  }

  /**
   * Reads a document's text.
   *
   * @param document - The document.
   * @returns Its text.
   */
  textOf(document: LiveDocumentKey): string {
    return this.require(document).text;
  }

  async exclusive<T>(document: LiveDocumentKey, work: () => Promise<T>): Promise<T> {
    const key = keyOf(document);
    const previous = this.queues.get(key) ?? Promise.resolve();
    const run = previous.then(work, work);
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

  async transact<T>(document: LiveDocumentKey, attribution: ChangeAttribution | null, work: (live: LiveTextDocument) => T): Promise<T> {
    this.beforeTransact?.();
    const live = this.documents.get(keyOf(document)) ?? { text: '', anchors: new Map() };
    this.documents.set(keyOf(document), live);
    let replaces = 0;
    const view: LiveTextDocument = {
      text: () => live.text,
      resolve: (anchor) => {
        const id = Number(decoder.decode(anchor));
        return Number.isInteger(id) ? (live.anchors.get(id) ?? null) : null;
      },
      anchorFor: (range) => {
        const id = this.nextAnchor;
        this.nextAnchor += 1;
        live.anchors.set(id, { ...range });
        return encoder.encode(String(id));
      },
      replace: (range, insert) => {
        if (attribution === null) throw new Error('a read may not replace');
        this.replaceIn(live, range, insert);
        replaces += 1;
      },
    };
    try {
      return work(view);
    } finally {
      if (replaces > 0) this.changes.push({ document: keyOf(document), attribution, replaces });
    }
  }

  async isLoaded(document: LiveDocumentKey): Promise<boolean> {
    return this.documents.has(keyOf(document));
  }

  async people(document: LiveDocumentKey): Promise<readonly LivePerson[]> {
    return this.present.get(keyOf(document)) ?? [];
  }

  /**
   * Unloads a document, as when its last editor leaves.
   *
   * @param document - The document.
   */
  unload(document: LiveDocumentKey): void {
    this.documents.delete(keyOf(document));
  }

  private require(document: LiveDocumentKey): LiveText {
    const live = this.documents.get(keyOf(document));
    if (live === undefined) throw new Error(`no document ${keyOf(document)}`);
    return live;
  }

  private replaceIn(live: LiveText, range: LiveRange, insert: string): void {
    live.text = live.text.slice(0, range.from) + insert + live.text.slice(range.to);
    for (const [id, tracked] of live.anchors) {
      live.anchors.set(id, tracked === null ? null : follow(tracked, range.from, range.to, insert.length));
    }
  }
}

