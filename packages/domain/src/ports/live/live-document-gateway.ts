import type { UserId } from '../../value-objects/ids/user-id';
import type { ChangeAttribution, FollowingRange, LiveDocumentKey } from '../storage/collaborative-document-service';

/** A range of a live text, in character offsets. */
export interface LiveRange {
  /** First character. */
  readonly from: number;
  /** Just past the last character. */
  readonly to: number;
}

/** A person who has a document open. */
export interface LivePerson {
  /** Who, as they signed in; nothing their browser says about itself. */
  readonly userId: UserId;
  /** Where their cursor is in the current text, or null when it is not in it. */
  readonly cursor: number | null;
}

/**
 * One live document inside a transaction: its text as it is now, anchors that follow ranges through
 * later edits, and replacements. Used synchronously; nothing else changes the text meanwhile.
 */
export interface LiveTextDocument {
  /**
   * Reads the text.
   *
   * @returns The whole text, line breaks as `\n`.
   */
  text(): string;

  /**
   * Finds where an anchor made earlier is now.
   *
   * @param anchor - An anchor from `anchorFor`, possibly made in an earlier transaction.
   * @returns The range, or null when it cannot be resolved (malformed, or made in another document). A
   *   range whose text was removed comes back empty or null; callers check the expected text either way.
   */
  resolve(anchor: FollowingRange): LiveRange | null;

  /**
   * Makes an anchor that follows a range through later edits.
   *
   * @param range - The range in the current text.
   * @returns The opaque anchor.
   */
  anchorFor(range: LiveRange): FollowingRange;

  /**
   * Replaces a range; every replace of one transaction lands as one change.
   *
   * @param range - The range in the current text (after earlier replaces of this transaction).
   * @param insert - The text that takes its place.
   * @throws {Error} In a transaction without an attribution, which is a read.
   */
  replace(range: LiveRange, insert: string): void;
}

/**
 * The live editor behind the live use cases; the only port that knows one exists. `exclusive` runs work
 * with no other `exclusive` work on the same document at the same time (the work may await other ports);
 * `transact` runs synchronous work on the live text as one change, loading a dormant document on demand.
 * People can still type between two `transact` calls, which is why every write re-checks the expected
 * text inside `transact`.
 */
export interface LiveDocumentGateway {
  /**
   * Runs work alone on a document: later `exclusive` work on it waits until this one settles.
   *
   * @param document - The live document.
   * @param work - The work; its failure is passed on and frees the document.
   * @returns What the work returns.
   * @throws {Error} Whatever the work throws.
   */
  exclusive<T>(document: LiveDocumentKey, work: () => Promise<T>): Promise<T>;

  /**
   * Runs synchronous work on the live text as one change attributed to a person or an agent.
   *
   * @param document - The live document; loaded when nobody has it open.
   * @param attribution - Who the replaces are attributed to, or null for a read, which may not replace.
   * @param work - The work on the text. It decides before it replaces: a throw after a replace leaves
   *   the replaces made so far applied, as one change.
   * @returns What the work returns.
   * @throws {Error} When the document cannot be loaded, or whatever the work throws.
   */
  transact<T>(document: LiveDocumentKey, attribution: ChangeAttribution | null, work: (live: LiveTextDocument) => T): Promise<T>;

  /**
   * Tells whether the document is loaded now (someone has it open, or work is running on it).
   *
   * @param document - The live document.
   * @returns True while it is loaded.
   * @throws {Error} Never in practice; asynchronous for a shared adapter.
   */
  isLoaded(document: LiveDocumentKey): Promise<boolean>;

  /**
   * Lists the people who have the document open, each once however many windows they use.
   *
   * @param document - The live document.
   * @returns Them, in the order they came; nobody for a document that is not loaded.
   * @throws {Error} Never in practice; asynchronous for a shared adapter.
   */
  people(document: LiveDocumentKey): Promise<readonly LivePerson[]>;
}
