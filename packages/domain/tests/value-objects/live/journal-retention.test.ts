import {
  AGENT_ACTIVITY_WINDOW_MS,
  journalRetained,
  REVISION_COALESCE_MS,
} from '../../../src/value-objects/live/journal-retention';

describe('journal retention', () => {
  const now = new Date('2026-12-20T12:00:00.000Z');
  const ago = (ms: number): Date => new Date(now.getTime() - ms);

  it('keeps the journal of a loaded room', () => {
    expect(journalRetained({ roomLoaded: true, lastAgentActivityAt: null }, now)).toBe(true);
  });

  it('keeps the journal of a file an agent used in the last ten minutes', () => {
    expect(journalRetained({ roomLoaded: false, lastAgentActivityAt: ago(AGENT_ACTIVITY_WINDOW_MS - 1) }, now)).toBe(true);
  });

  it('drops the journal of an unloaded file no agent used for ten minutes', () => {
    expect(journalRetained({ roomLoaded: false, lastAgentActivityAt: ago(AGENT_ACTIVITY_WINDOW_MS) }, now)).toBe(false);
    expect(journalRetained({ roomLoaded: false, lastAgentActivityAt: null }, now)).toBe(false);
  });

  it('states the windows', () => {
    expect(AGENT_ACTIVITY_WINDOW_MS).toBe(600_000);
    expect(REVISION_COALESCE_MS).toBe(1000);
  });
});
