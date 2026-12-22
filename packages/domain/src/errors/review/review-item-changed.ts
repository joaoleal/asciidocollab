import { DomainError } from '../domain-error';

/**
 * A comment, task or reply changed between being read and being changed, so the change was not stored:
 * either somebody else kept changing it, or the person acted on a version that is no longer current.
 */
export class ReviewItemChangedError extends DomainError {
  readonly name = 'ReviewItemChangedError';

  /**
   * @param id - The item that changed.
   */
  constructor(public readonly id: string) {
    super('The review item changed meanwhile; read it again before changing it');
  }
}
