import type { RegionClaim } from '../../value-objects/live/region-claim';
import type { LiveDocumentKey } from '../storage/collaborative-document-service';

/** What came of asking for a claim. */
export type ClaimAttempt =
  | {
      /** The claim is held from now on. */
      readonly kind: 'taken';
    }
  | {
      /** Another grant's live claim is in the way; nothing was taken. */
      readonly kind: 'refused';
      /** The claim in the way. */
      readonly by: RegionClaim;
    };

/** Some of a session's claims, by id. */
export type ClaimSelection = { readonly only: readonly string[] } | { readonly except: readonly string[] };

/**
 * Tells whether a selection names a claim.
 *
 * @param selection - The selection; every claim when undefined.
 * @param id - The claim's id.
 * @returns True when it is one of those meant.
 */
export function selectsClaim(selection: ClaimSelection | undefined, id: string): boolean {
  if (selection === undefined) return true;
  return 'only' in selection ? selection.only.includes(id) : !selection.except.includes(id);
}

/**
 * The regions agents have claimed in live documents. A claim that lapsed counts for nothing and is
 * dropped when the store next takes one. The store compares ranges as last recorded, so a caller first
 * brings the held claims up to date with `refresh`. Every method is asynchronous, so a shared store has
 * the same shape.
 */
export interface RegionClaimStore {
  /**
   * Takes a claim unless another grant holds an overlapping live one. Checking and taking are one step:
   * of two overlapping claims asked for at once, exactly one is taken. Claims of one grant may overlap.
   *
   * @param document - The live document.
   * @param claim - The region asked for, and who asks.
   * @param now - The current time.
   * @returns Whether it was taken, or which claim is in the way.
   * @throws {Error} Only on a storage failure.
   */
  tryClaim(document: LiveDocumentKey, claim: RegionClaim, now: Date): Promise<ClaimAttempt>;

  /**
   * Replaces a claim that is still held by its renewed or moved self, matched by its id.
   *
   * @param document - The live document.
   * @param claim - The claim as it should be from now on.
   * @param now - The current time.
   * @returns False when the claim lapsed or was released, in which case it stays gone.
   * @throws {Error} Only on a storage failure.
   */
  refresh(document: LiveDocumentKey, claim: RegionClaim, now: Date): Promise<boolean>;

  /**
   * Gives up claims of an edit session, in all documents.
   *
   * @param sessionId - Whose claims are given up.
   * @param claims - Which of them: only those with these ids, or all except those; all when left out.
   * @returns Once they are gone.
   * @throws {Error} Only on a storage failure.
   */
  release(sessionId: string, claims?: ClaimSelection): Promise<void>;

  /**
   * Lists the live claims in a document.
   *
   * @param document - The live document.
   * @param now - The current time.
   * @returns The claims in the order they were taken.
   * @throws {Error} Only on a storage failure.
   */
  liveFor(document: LiveDocumentKey, now: Date): Promise<readonly RegionClaim[]>;
}
