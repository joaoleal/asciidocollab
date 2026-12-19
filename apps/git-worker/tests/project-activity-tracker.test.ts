import { createProjectActivityTracker } from '../src/project-activity-tracker.js';

const PROJECT_A = '550e8400-e29b-41d4-a716-446655440201';
const PROJECT_B = '550e8400-e29b-41d4-a716-446655440202';

describe('project activity tracker', () => {
  it('counts a project as open from its first read until the activity window lapses', () => {
    let now = 1000;
    const tracker = createProjectActivityTracker({ activeWindowMs: 500, now: () => now });

    expect(tracker.isActive(PROJECT_A)).toBe(false);
    tracker.recordActivity(PROJECT_A);
    expect(tracker.isActive(PROJECT_A)).toBe(true);

    now += 499;
    expect(tracker.isActive(PROJECT_A)).toBe(true);
    now += 1;
    expect(tracker.isActive(PROJECT_A)).toBe(false);
  });

  it('keeps each project separate, so one open project never makes another look open', () => {
    const tracker = createProjectActivityTracker({ activeWindowMs: 500, now: () => 0 });

    tracker.recordActivity(PROJECT_A);

    expect(tracker.isActive(PROJECT_A)).toBe(true);
    expect(tracker.isActive(PROJECT_B)).toBe(false);
  });

  it('extends the window with every read, however many members or tabs make them', () => {
    let now = 0;
    const tracker = createProjectActivityTracker({ activeWindowMs: 500, now: () => now });

    for (let read = 0; read < 50; read += 1) {
      tracker.recordActivity(PROJECT_A);
      now += 100;
    }

    expect(tracker.isActive(PROJECT_A)).toBe(true);
  });

  it('forgets lapsed projects, so the map does not grow with every project ever opened', () => {
    let now = 0;
    const tracker = createProjectActivityTracker({ activeWindowMs: 500, now: () => now });
    tracker.recordActivity(PROJECT_A);
    now = 10_000;
    tracker.recordActivity(PROJECT_B);

    expect(tracker.size()).toBe(1);
  });
});
