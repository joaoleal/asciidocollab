import { ProjectId } from '../../value-objects/ids/project-id';
import { YjsStateId } from '../../value-objects/ids/yjs-state-id';

/**
 * What became of a document whose shared text was saved while editors counted a Windows line break as one
 * character and the shared text as two: `repaired` when the one misplaced character could be put back
 * where it was typed, `may-be-affected` when the saved state cannot tell where its text belongs.
 */
export type LineBreakVerdict = 'repaired' | 'may-be-affected';

/**
 * The copy kept of a document before its line breaks were corrected, with the versions a person compares
 * it against. Every text has `\n` line breaks.
 */
export interface LineBreakRecovery {
  /** What the correction found. */
  readonly verdict: LineBreakVerdict;
  /** When the document was corrected. */
  readonly recordedAt: Date;
  /** The text as it was saved, before anything was corrected. */
  readonly asSaved: string;
  /** The text the document had before anybody edited it, when the saved state still held all of it. */
  readonly firstOpened: string | null;
  /** The text right after an automatic repair; null when nothing was repaired. */
  readonly repaired: string | null;
  /** The text a person's last restore replaced, so that the restore can be taken back; null before one. */
  readonly replaced: string | null;
  /** When somebody said the text is right; null until then. */
  readonly reviewedAt: Date | null;
}

/** Keeps the {@link LineBreakRecovery} of each corrected document, beside its shared state. */
export interface LineBreakRecoveryStore {
  /**
   * Reads the copy kept of one document.
   *
   * @param projectId - The project that owns the document.
   * @param yjsStateId - The document's shared state.
   * @returns The copy, or null when the document was never corrected.
   * @throws {Error} When the copy cannot be read.
   */
  load(projectId: ProjectId, yjsStateId: YjsStateId): Promise<LineBreakRecovery | null>;

  /**
   * Keeps a copy, replacing an earlier one of the same document; it is durable once this resolves.
   *
   * @param projectId - The project that owns the document.
   * @param yjsStateId - The document's shared state.
   * @param recovery - The copy.
   * @returns Nothing.
   * @throws {Error} When the copy cannot be written.
   */
  save(projectId: ProjectId, yjsStateId: YjsStateId, recovery: LineBreakRecovery): Promise<void>;

  /**
   * Lists the copies kept for one project.
   *
   * @param projectId - ID of the project whose copies are listed.
   * @returns Each corrected document's state id with its copy, in no particular order.
   * @throws {Error} When the copies cannot be read.
   */
  list(projectId: ProjectId): Promise<Array<{ yjsStateId: YjsStateId; recovery: LineBreakRecovery }>>;
}
