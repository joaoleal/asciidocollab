import type { Clock } from '@asciidocollab/domain';

/** The host's clock, wired into every composition root that runs time rules. */
export class SystemClock implements Clock {
  /** @returns The host's current instant. */
  now(): Date {
    return new Date();
  }
}
