import { SystemClock } from '../../src/live/system-clock';

describe('SystemClock', () => {
  it('reads the host clock', () => {
    const before = Date.now();
    const read = new SystemClock().now().getTime();
    const after = Date.now();

    expect(read).toBeGreaterThanOrEqual(before);
    expect(read).toBeLessThanOrEqual(after);
  });

  it('hands out a fresh instant each call', () => {
    const clock = new SystemClock();
    const first = clock.now();
    first.setUTCFullYear(1999);

    expect(clock.now().getUTCFullYear()).not.toBe(1999);
  });
});
