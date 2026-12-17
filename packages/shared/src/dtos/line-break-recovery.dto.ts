/**
 * What the correction of a document saved while editors miscounted Windows line breaks found: `repaired`
 * when the one misplaced character was put back where it was typed, `may-be-affected` when the saved
 * state cannot tell where its text belongs.
 */
export type LineBreakVerdictDto = 'repaired' | 'may-be-affected';

/** A file of a project corrected for misplaced line breaks that nobody has said is right yet. */
export interface LineBreakRecoveryListingDto {
  /** The file. */
  readonly fileNodeId: string;
  /** Its path in the project. */
  readonly path: string;
  /** What the correction found. */
  readonly verdict: LineBreakVerdictDto;
  /** When the file was corrected, as an ISO 8601 timestamp. */
  readonly recordedAt: string;
}

/** The copy kept of a file before its line breaks were corrected; every text has `\n` line breaks. */
export interface LineBreakRecoveryDto {
  /** What the correction found. */
  readonly verdict: LineBreakVerdictDto;
  /** When the file was corrected, as an ISO 8601 timestamp. */
  readonly recordedAt: string;
  /** The text as it was saved, before anything was corrected. */
  readonly asSaved: string;
  /** The text the file had before anybody edited it, when the saved state still held all of it. */
  readonly firstOpened: string | null;
  /** The text right after an automatic repair, when there was one. */
  readonly repaired: string | null;
  /** The text the last restore replaced, when there was one. */
  readonly replaced: string | null;
  /** When somebody said the text is right, as an ISO 8601 timestamp; null until then. */
  readonly reviewedAt: string | null;
}

/** Body of a restore: the text to put into the file, and the one the comparison showed it holding. */
export interface RestoreLineBreakTextRequestDto {
  /** The text the file is to hold. */
  readonly text: string;
  /** The text the file held when the comparison was shown; the server refuses when it holds another. */
  readonly shownCurrent: string;
}
