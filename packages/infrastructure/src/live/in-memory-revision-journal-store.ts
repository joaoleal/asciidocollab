import { ContentVersion, REVISION_COALESCE_MS, Revision, composeEdits } from '@asciidocollab/domain';
import type { JournalChange, JournalSince, LiveDocumentKey, RevisionAuthor, RevisionJournalStore, TextEdit } from '@asciidocollab/domain';

/** Revisions kept per document by default before the oldest are dropped. */
export const DEFAULT_MAX_REVISIONS_PER_DOCUMENT = 10_000;

/** The revision being gathered from one person's typing. */
interface OpenRevision {
  readonly seq: number;
  readonly version: ContentVersion;
  readonly author: RevisionAuthor;
  readonly openedAt: number;
  lastAt: Date;
  edits: TextEdit[];
}

/** One document's journal. */
interface Journal {
  readonly document: LiveDocumentKey;
  /** The version of the content the oldest kept revision applies to. */
  start: ContentVersion;
  current: ContentVersion;
  readonly revisions: Revision[];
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
 * version is never issued twice. A journal keeps at most `maxRevisionsPerDocument` revisions; dropping the
 * oldest makes versions before them too old.
 */
export class InMemoryRevisionJournalStore implements RevisionJournalStore {
  private readonly journals = new Map<string, Journal>();
  private highWater: ContentVersion | null = null;

  /**
   * @param maxRevisionsPerDocument - Revisions kept per document before the oldest are dropped.
   */
  constructor(private readonly maxRevisionsPerDocument: number = DEFAULT_MAX_REVISIONS_PER_DOCUMENT) {}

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
      journal.open.edits = composeEdits(journal.open.edits, change.edits);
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
    const journal: Journal = { document, start, current: start, revisions: [], open: null, nextSeq: 1 };
    this.journals.set(key, journal);
    return journal;
  }

  private close(journal: Journal): void {
    const open = journal.open;
    if (open === null) return;
    journal.open = null;
    this.keep(journal, Revision.create({ seq: open.seq, version: open.version, author: open.author, at: open.lastAt, edits: open.edits }));
  }

  /** Adds a closed revision, dropping the oldest past the cap; the journal then starts at the dropped one's version. */
  private keep(journal: Journal, revision: Revision): void {
    journal.revisions.push(revision);
    while (journal.revisions.length > this.maxRevisionsPerDocument) {
      const dropped = journal.revisions.shift();
      if (dropped !== undefined) journal.start = dropped.version;
    }
  }
}
