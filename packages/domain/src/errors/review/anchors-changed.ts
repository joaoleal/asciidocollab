import { DomainError } from '../domain-error';

/** One change that no longer fits its document. */
export interface ChangedAnchor {
  /** Its position in the request. */
  readonly index: number;
  /** The text that is there now, or null when the place itself is gone or the caller may not have the text. */
  readonly current: string | null;
}

/**
 * Returned when changes were made against text that is no longer there. Nothing was stored; each is
 * named with the current text, so the caller can read again and correct it.
 */
export class AnchorsChangedError extends DomainError {
  readonly name = 'AnchorsChangedError';

  /**
   * @param changes - Every change that does not fit, in the order of the request.
   */
  constructor(public readonly changes: readonly ChangedAnchor[]) {
    super(`${changes.length} of the changes no longer match the document`);
  }
}
