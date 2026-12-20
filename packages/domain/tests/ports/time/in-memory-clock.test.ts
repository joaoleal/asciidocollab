import { InMemoryClock } from './in-memory-clock';

describe('InMemoryClock', () => {
  it('reports the time it was set to, as a fresh copy each call', () => {
    const clock = new InMemoryClock(new Date('2026-12-20T10:00:00.000Z'));
    const first = clock.now();
    first.setUTCFullYear(1999);

    expect(clock.now().toISOString()).toBe('2026-12-20T10:00:00.000Z');
  });

  it('moves only when told to', () => {
    const clock = new InMemoryClock(new Date('2026-12-20T10:00:00.000Z'));
    clock.advance(90_000);
    expect(clock.now().toISOString()).toBe('2026-12-20T10:01:30.000Z');
    clock.set(new Date('2027-01-01T00:00:00.000Z'));
    expect(clock.now().toISOString()).toBe('2027-01-01T00:00:00.000Z');
  });
});
