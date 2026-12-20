import { DomainError } from '../domain-error';

/** Returned when a session or an address typed too many wrong device codes and must wait. */
export class DeviceCodeLockedError extends DomainError {
  readonly name = 'DeviceCodeLockedError';

  /**
   * @param lockedUntil - When codes may be entered again.
   */
  constructor(public readonly lockedUntil: Date) {
    super('Too many wrong codes; wait before trying again');
  }
}
