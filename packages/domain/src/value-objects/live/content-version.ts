import { ValidationError } from '../../errors/common/validation-error';

/**
 * The version of a live document's content: a time-based number that only increases, so a later
 * version always means later content, across a restart too (as long as the host clock does not go back
 * across it).
 */
export class ContentVersion {
  private constructor(private readonly version: number) {}

  /**
   * Wraps a version number.
   *
   * @param value - A non-negative safe integer.
   * @returns A version holding that number.
   * @throws {ValidationError} When the number is negative, fractional or beyond the safe integers.
   */
  static create(value: number): ContentVersion {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new ValidationError('A content version is a non-negative whole number');
    }
    return new ContentVersion(value);
  }

  /**
   * The version a new revision takes: the current time in milliseconds, or one past the previous version
   * when the clock has not moved past it. An empty journal (a room just loaded, or collab restarted)
   * starts at the current time, so every version is higher than any issued before.
   *
   * @param previous - The latest version issued for the document, or null for an empty journal.
   * @param now - The current time.
   * @returns The version the new revision takes.
   * @throws {ValidationError} When the clock reads before 1970.
   */
  static next(previous: ContentVersion | null, now: Date): ContentVersion {
    const time = now.getTime();
    return ContentVersion.create(previous === null ? time : Math.max(previous.version + 1, time));
  }

  /** @returns The version number. */
  get value(): number {
    return this.version;
  }

  /**
   * Tells whether this version is later than another.
   *
   * @param other - The version to compare with.
   * @returns True when this one is strictly greater.
   */
  isAfter(other: ContentVersion): boolean {
    return this.version > other.version;
  }

  /**
   * Compares by number.
   *
   * @param other - Any value.
   * @returns True when `other` is a version with the same number.
   */
  equals(other: unknown): boolean {
    return other instanceof ContentVersion && other.version === this.version;
  }
}
