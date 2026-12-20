import type { JournalChange, JournalSince, RevisionJournalStore } from '../../../src/ports/live/revision-journal-store';
import type { LiveDocumentKey, RevisionAuthor } from '../../../src/ports/storage/collaborative-document-service';
import type { TextEdit } from '../../../src/text/carry-over';
import { composeEdits } from '../../../src/text/compose-edits';
import { ContentVersion } from '../../../src/value-objects/live/content-version';
import { REVISION_COALESCE_MS } from '../../../src/value-objects/live/journal-retention';
import { Revision } from '../../../src/value-objects/live/revision';

interface OpenRevision {
  readonly seq: number;
  readonly version: ContentVersion;
  readonly author: RevisionAuthor;
  readonly openedAt: number;
  lastAt: Date;
  edits: TextEdit[];
}

interface Journal {
  readonly document: LiveDocumentKey;
  readonly start: ContentVersion;
  current: ContentVersion;
  readonly revisions: Revision[];
  open: OpenRevision | null;
  nextSeq: number;
}

function keyOf(document: LiveDocumentKey): string {
  return `${document.projectId.value}/${document.yjsStateId.value}`;
}

function sameAuthor(a: RevisionAuthor, b: RevisionAuthor): boolean {
  return a.kind === b.kind && a.userId.equals(b.userId) && (a.grantId?.value ?? null) === (b.grantId?.value ?? null);
}

/** The revision journal in a `Map` keyed by document, for domain tests. */
export class InMemoryRevisionJournalStore implements RevisionJournalStore {
  private readonly journals = new Map<string, Journal>();
  private highWater: ContentVersion | null = null;

  async append(document: LiveDocumentKey, change: JournalChange, now: Date): Promise<ContentVersion> {
    const journal = this.journalFor(document, now);
    const open = journal.open;
    if (open !== null && (change.author.kind === 'agent' || !sameAuthor(open.author, change.author) || now.getTime() - open.openedAt >= REVISION_COALESCE_MS)) {
      this.close(journal);
    }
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
      journal.revisions.push(Revision.create({ seq, version, author: change.author, at: now, edits: change.edits }));
    } else {
      journal.open = { seq, version, author: change.author, openedAt: now.getTime(), lastAt: now, edits: [...change.edits] };
    }
    return version;
  }

  async current(document: LiveDocumentKey, now: Date): Promise<ContentVersion> {
    const journal = this.journalFor(document, now);
    this.close(journal);
    return journal.current;
  }

  async since(document: LiveDocumentKey, version: number, now: Date): Promise<JournalSince> {
    const journal = this.journalFor(document, now);
    this.close(journal);
    if (version < journal.start.value || version > journal.current.value) return { kind: 'too_old', version: journal.current };
    return { kind: 'revisions', version: journal.current, revisions: journal.revisions.filter((revision) => revision.version.value > version) };
  }

  async discard(document: LiveDocumentKey): Promise<void> {
    this.journals.delete(keyOf(document));
  }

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
    journal.revisions.push(Revision.create({ seq: open.seq, version: open.version, author: open.author, at: open.lastAt, edits: open.edits }));
    journal.open = null;
  }
}
