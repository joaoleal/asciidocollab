import type { Clock } from '../../../src/ports/time/clock';

/** A clock that stands still until a test sets or advances it. */
export class InMemoryClock implements Clock {
  private current: Date;

  /**
   * @param start - The instant the clock reads until it is moved.
   */
  constructor(start: Date = new Date('2026-12-20T12:00:00.000Z')) {
    this.current = new Date(start);
  }

  /** @returns A copy of the current instant. */
  now(): Date {
    return new Date(this.current);
  }

  /**
   * Moves the clock to an instant.
   *
   * @param instant - The new current instant.
   */
  set(instant: Date): void {
    this.current = new Date(instant);
  }

  /**
   * Moves the clock forward.
   *
   * @param milliseconds - How far to move; a negative value moves it back.
   */
  advance(milliseconds: number): void {
    this.current = new Date(this.current.getTime() + milliseconds);
  }
}
