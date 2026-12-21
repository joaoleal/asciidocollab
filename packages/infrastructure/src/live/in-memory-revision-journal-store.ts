import { ContentVersion, REVISION_COALESCE_MS, Revision, composeJournaledEdits } from '@asciidocollab/domain';
import type { JournalChange, JournalSince, JournaledEdit, LiveDocumentKey, RevisionAuthor, RevisionJournalStore } from '@asciidocollab/domain';

/** Revisions kept per document by default before the oldest are dropped. */
export const DEFAULT_MAX_REVISIONS_PER_DOCUMENT = 10_000;

/** Bytes the closed revisions of one document may hold by default before the oldest are dropped: 4 MiB. */
export const DEFAULT_MAX_JOURNAL_BYTES_PER_DOCUMENT = 4 * 1024 * 1024;

/** What a revision, and each of its edits, is counted for besides its text, so ones without text still add up. */
const RECORD_OVERHEAD_BYTES = 64;

/** The revision being gathered from one person's typing. */
interface OpenRevision {
  readonly seq: number;
  readonly version: ContentVersion;
  readonly author: RevisionAuthor;
  readonly openedAt: number;
  lastAt: Date;
  edits: JournaledEdit[];
}

/** One document's journal. */
interface Journal {
  readonly document: LiveDocumentKey;
  /** The version of the content the oldest kept revision applies to. */
  start: ContentVersion;
  current: ContentVersion;
  readonly revisions: Revision[];
  /** What the kept revisions count for against the byte budget. */
  bytes: number;
  open: OpenRevision | null;
  nextSeq: number;
}

/**
 * Builds the map key of a document.
 *
 * @param document - The live document.
 * @returns `<projectId>/<yjsStateId>`, the room name.
 */
function keyOf(document: LiveDocumentKey): string {
  return `${document.projectId.value}/${document.yjsStateId.value}`;
}

/**
 * Measures what a revision counts for against the byte budget.
 *
 * @param revision - The closed revision.
 * @returns The UTF-8 size of the text it added and removed plus a fixed cost for the revision and each edit.
 */
function bytesOf(revision: Revision): number {
  let bytes = RECORD_OVERHEAD_BYTES;
  for (const edit of revision.edits) bytes += RECORD_OVERHEAD_BYTES + Buffer.byteLength(edit.insert, 'utf8') + Buffer.byteLength(edit.removed, 'utf8');
  return bytes;
}

/**
 * Tells whether two revision authors are the same person or agent.
 *
 * @param a - One author.
 * @param b - The other.
 * @returns True for the same kind, person and grant.
 */
function sameAuthor(a: RevisionAuthor, b: RevisionAuthor): boolean {
  return a.kind === b.kind && a.userId.equals(b.userId) && (a.grantId?.value ?? null) === (b.grantId?.value ?? null);
}

/**
 * The revision journal in this collaboration process's memory, lost on restart (agents then re-read).
 * Every method runs without awaiting, so each is atomic in the process: two changes landing at once
 * never share a version. One version counter serves every document and survives a dropped journal, so a
 * version is never issued twice. A journal keeps at most `maxRevisionsPerDocument` revisions and
 * `maxBytesPerDocument` bytes of them; dropping the oldest makes versions before them too old.
 */
export class InMemoryRevisionJournalStore implements RevisionJournalStore {
  private readonly journals = new Map<string, Journal>();
  private highWater: ContentVersion | null = null;

  /**
   * @param maxRevisionsPerDocument - Revisions kept per document before the oldest are dropped.
   * @param maxBytesPerDocument - Bytes those revisions may hold before the oldest are dropped.
   */
  constructor(
    private readonly maxRevisionsPerDocument: number = DEFAULT_MAX_REVISIONS_PER_DOCUMENT,
    private readonly maxBytesPerDocument: number = DEFAULT_MAX_JOURNAL_BYTES_PER_DOCUMENT,
  ) {}

  /**
   * Journals a change, gathering a person's typing into the open revision.
   *
   * @param document - The live document.
   * @param change - Its author and edits.
   * @param now - When it landed.
   * @returns The version covering the content with the change in it.
   * @throws {Error} Never in practice.
   */
  async append(document: LiveDocumentKey, change: JournalChange, now: Date): Promise<ContentVersion> {
    const journal = this.journalFor(document, now);
    const open = journal.open;
    const closesOpen =
      change.author.kind === 'agent' || (open !== null && (!sameAuthor(open.author, change.author) || now.getTime() - open.openedAt >= REVISION_COALESCE_MS));
    if (closesOpen) this.close(journal);
    if (journal.open !== null) {
      journal.open.edits = composeJournaledEdits(journal.open.edits, change.edits);
      journal.open.lastAt = now;
      return journal.open.version;
    }
    const version = this.issue(now);
    journal.current = version;
    const seq = journal.nextSeq;
    journal.nextSeq += 1;
    if (change.author.kind === 'agent') {
      this.keep(journal, Revision.create({ seq, version, author: change.author, at: now, edits: change.edits }));
    } else {
      journal.open = { seq, version, author: change.author, openedAt: now.getTime(), lastAt: now, edits: [...change.edits] };
    }
    return version;
  }

  /**
   * Reads the current version after closing the open revision.
   *
   * @param document - The live document.
   * @param now - The time of the read.
   * @returns The current version.
   * @throws {Error} Never in practice.
   */
  async current(document: LiveDocumentKey, now: Date): Promise<ContentVersion> {
    const journal = this.journalFor(document, now);
    this.close(journal);
    return journal.current;
  }

  /**
   * Lists the revisions after a version after closing the open revision.
   *
   * @param document - The live document.
   * @param version - The version the caller has.
   * @param now - The time of the read.
   * @returns The revisions, or too old.
   * @throws {Error} Never in practice.
   */
  async since(document: LiveDocumentKey, version: number, now: Date): Promise<JournalSince> {
    const journal = this.journalFor(document, now);
    this.close(journal);
    if (version < journal.start.value || version > journal.current.value) return { kind: 'too_old', version: journal.current };
    return { kind: 'revisions', version: journal.current, revisions: journal.revisions.filter((revision) => revision.version.value > version) };
  }

  /**
   * Drops a journal.
   *
   * @param document - The live document.
   * @throws {Error} Never in practice.
   */
  async discard(document: LiveDocumentKey): Promise<void> {
    this.journals.delete(keyOf(document));
  }

  /**
   * Lists the documents with a journal.
   *
   * @returns Their keys.
   * @throws {Error} Never in practice.
   */
  async journaled(): Promise<readonly LiveDocumentKey[]> {
    return [...this.journals.values()].map((journal) => journal.document);
  }

  private issue(now: Date): ContentVersion {
    const version = ContentVersion.next(this.highWater, now);
    this.highWater = version;
    return version;
  }

  private journalFor(document: LiveDocumentKey, now: Date): Journal {
    const key = keyOf(document);
    const existing = this.journals.get(key);
    if (existing !== undefined) return existing;
    const start = this.issue(now);
    const journal: Journal = { document, start, current: start, revisions: [], bytes: 0, open: null, nextSeq: 1 };
    this.journals.set(key, journal);
    return journal;
  }

  private close(journal: Journal): void {
    const open = journal.open;
    if (open === null) return;
    journal.open = null;
    this.keep(journal, Revision.create({ seq: open.seq, version: open.version, author: open.author, at: open.lastAt, edits: open.edits }));
  }

  /** Adds a closed revision, dropping the oldest past either limit; the journal then starts at the dropped one's version. */
  private keep(journal: Journal, revision: Revision): void {
    journal.revisions.push(revision);
    journal.bytes += bytesOf(revision);
    while (journal.revisions.length > this.maxRevisionsPerDocument || journal.bytes > this.maxBytesPerDocument) {
      const dropped = journal.revisions.shift();
      if (dropped === undefined) return;
      journal.start = dropped.version;
      journal.bytes -= bytesOf(dropped);
    }
  }
}
