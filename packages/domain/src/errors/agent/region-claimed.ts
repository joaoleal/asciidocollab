import type { ClaimHolder } from '../../ports/storage/collaborative-document-service';
import { DomainError } from '../domain-error';

/** Returned when an agent wants to claim a region another agent is working on. Nothing was claimed. */
export class RegionClaimedError extends DomainError {
  readonly name = 'RegionClaimedError';

  /**
   * @param index - Position of the region in the request; the first one, when several are held.
   * @param heldBy - Who works on it, and until when.
   */
  constructor(
    public readonly index: number,
    public readonly heldBy: ClaimHolder,
  ) {
    super('Another agent is working on this region');
  }
}
