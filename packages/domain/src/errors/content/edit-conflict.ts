import type { ClaimHolder } from '../../ports/storage/collaborative-document-service';
import { DomainError } from '../domain-error';

/** One change of a batch that could not be made. */
export interface EditConflict {
  /** Its position in the request. */
  readonly index: number;
  /** `changed`: the text is another by now; `claimed`: another agent is working on it. */
  readonly reason: 'changed' | 'claimed';
  /** The text there now, or null when the place is gone, it is claimed, or the caller may not have the text. */
  readonly current: string | null;
  /** Who works on it, when it is claimed. */
  readonly heldBy: ClaimHolder | null;
}

/** Returned when changes to a file no longer fit it. Nothing was changed. */
export class EditConflictError extends DomainError {
  readonly name = 'EditConflictError';

  /**
   * @param conflicts - Every change that does not fit, in the order of the request.
   */
  constructor(public readonly conflicts: readonly EditConflict[]) {
    super(`${conflicts.length} of the changes no longer fit the document`);
  }
}
