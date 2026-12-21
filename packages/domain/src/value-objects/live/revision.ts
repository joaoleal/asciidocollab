import { ValidationError } from '../../errors/common/validation-error';
import type { RevisionAuthor } from '../../ports/storage/collaborative-document-service';
import type { JournaledEdit } from '../../text/journaled-edit';
import type { ContentVersion } from './content-version';

/** What a revision is made of. */
export interface RevisionProperties {
  /** Position in the document's journal, from 1. */
  readonly seq: number;
  /** The version the document is at once this revision is in. */
  readonly version: ContentVersion;
  /** Who made it. */
  readonly author: RevisionAuthor;
  /** When it closed (or, while open, when its last change came). */
  readonly at: Date;
  /** Its edits, in the coordinates of the text before it, ordered and not overlapping. */
  readonly edits: readonly JournaledEdit[];
}

/**
 * One journaled change to a live document: a person's typing coalesced over at most a second, or one
 * agent edit batch.
 *
 * @invariant `seq` is a whole number from 1.
 * @invariant The edits are ordered by position and do not overlap; each has `from <= to` and
 *   holds exactly the characters it removed.
 * @invariant An agent revision names its grant; a person's names none.
 */
export class Revision {
  private constructor(private readonly properties: RevisionProperties) {}

  /**
   * Builds a revision.
   *
   * @param properties - Sequence number, version, author, time and edits.
   * @returns A revision holding copies of the edits and the time.
   * @throws {ValidationError} When an invariant does not hold.
   */
  static create(properties: RevisionProperties): Revision {
    if (!Number.isSafeInteger(properties.seq) || properties.seq < 1) throw new ValidationError('A revision number starts at 1');
    if ((properties.author.kind === 'agent') !== (properties.author.grantId !== null)) {
      throw new ValidationError('An agent revision names its grant, and only an agent revision does');
    }
    let end = 0;
    for (const edit of properties.edits) {
      if (edit.from < end || edit.to < edit.from) {
        throw new ValidationError('A revision holds ordered edits that do not overlap');
      }
      if (edit.removed.length !== edit.to - edit.from) throw new ValidationError('A revision knows what each of its edits removed');
      end = edit.to;
    }
    return new Revision({ ...properties, at: new Date(properties.at), edits: properties.edits.map((edit) => ({ ...edit })) });
  }

  /** @returns Position in the journal. */
  get seq(): number {
    return this.properties.seq;
  }

  /** @returns The version once this revision is in. */
  get version(): ContentVersion {
    return this.properties.version;
  }

  /** @returns Who made it. */
  get author(): RevisionAuthor {
    return this.properties.author;
  }

  /** @returns A copy of when it closed. */
  get at(): Date {
    return new Date(this.properties.at);
  }

  /** @returns Its edits with what they removed, in the coordinates of the text before it. */
  get edits(): readonly JournaledEdit[] {
    return this.properties.edits;
  }
}
