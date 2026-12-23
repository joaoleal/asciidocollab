import { InstanceAgentSettings, ValidationError } from '../../src';
import type { AgentInstanceDefaults } from '../../src';
import { InMemorySystemSettingRepository } from '../ports/admin/in-memory-system-setting.repository';

const CONFIGURED: AgentInstanceDefaults = {
  readMaxBytes: 1_048_576,
  batchMaxChanges: 100,
  batchMaxBytes: 262_144,
  searchMaxResults: 200,
  editsPerDay: 2000,
  openSuggestionsPerProject: 500,
  suggestionsPerProposal: 200,
  maxGrantLifetimeDays: 90,
  idleRevokeDays: 30,
  deletionThresholdPercent: 20,
  deletionThresholdChars: 2000,
};

function setUp(): { settings: InstanceAgentSettings; store: InMemorySystemSettingRepository } {
  const store = new InMemorySystemSettingRepository();
  return { settings: new InstanceAgentSettings(store, CONFIGURED), store };
}

describe('InstanceAgentSettings', () => {
  it('starts with agents off and self-registration closed on a new install', async () => {
    const { settings } = setUp();
    expect(await settings.mode()).toBe('off');
    expect(await settings.clientSelfRegistration()).toBe(false);
  });

  it('reads anything unrecognised in the mode as off', async () => {
    const { settings, store } = setUp();
    await store.set('agents.mode', 'everything');
    expect(await settings.mode()).toBe('off');
  });

  it('stores the mode and the self-registration switch', async () => {
    const { settings, store } = setUp();
    await settings.setMode('approval_required');
    await settings.setClientSelfRegistration(true);
    expect(await settings.mode()).toBe('approval_required');
    expect(await settings.clientSelfRegistration()).toBe(true);
    expect(await store.get('agents.mode')).toBe('approval_required');
    expect(await store.get('agents.clientSelfRegistration')).toBe('true');
  });

  it('uses the configured defaults until the administrator overrides them', async () => {
    const { settings } = setUp();
    expect(await settings.defaults()).toEqual(CONFIGURED);
    await settings.setDefaults({ editsPerDay: 50, maxGrantLifetimeDays: 30 });
    expect(await settings.defaults()).toEqual({ ...CONFIGURED, editsPerDay: 50, maxGrantLifetimeDays: 30 });
    await settings.setDefaults({ idleRevokeDays: 7 });
    expect(await settings.defaults()).toEqual({ ...CONFIGURED, editsPerDay: 50, maxGrantLifetimeDays: 30, idleRevokeDays: 7 });
  });

  it('keeps a configured default the administrator never overrode when the configuration changes', async () => {
    const store = new InMemorySystemSettingRepository();
    await new InstanceAgentSettings(store, CONFIGURED).setDefaults({ editsPerDay: 50 });
    const reconfigured = new InstanceAgentSettings(store, { ...CONFIGURED, searchMaxResults: 99 });
    expect(await reconfigured.defaults()).toEqual({ ...CONFIGURED, editsPerDay: 50, searchMaxResults: 99 });
  });

  it.each([
    ['a zero limit', { editsPerDay: 0 }],
    ['a fractional limit', { readMaxBytes: 1.5 }],
    ['a percentage over 100', { deletionThresholdPercent: 101 }],
    ['a negative character threshold', { deletionThresholdChars: -1 }],
    ['a character threshold the database cannot keep', { deletionThresholdChars: 2_147_483_648 }],
    ['more idle days than ten years', { idleRevokeDays: 3651 }],
    ['a longer grant than ten years', { maxGrantLifetimeDays: 999_999_999 }],
  ])('refuses %s', async (_case, change) => {
    const { settings } = setUp();
    await expect(settings.setDefaults(change)).rejects.toThrow(ValidationError);
  });

  it('takes the largest limits', async () => {
    const { settings } = setUp();
    const largest = { deletionThresholdChars: 2_147_483_647, idleRevokeDays: 3650, maxGrantLifetimeDays: 3650 };
    await settings.setDefaults(largest);
    expect(await settings.defaults()).toMatchObject(largest);
  });

  it('ignores stored overrides that are unknown or malformed', async () => {
    const { settings, store } = setUp();
    await store.set('agents.defaults', JSON.stringify({ editsPerDay: 'many', unknown: 4, batchMaxChanges: 10 }));
    expect(await settings.defaults()).toEqual({ ...CONFIGURED, batchMaxChanges: 10 });
    await store.set('agents.defaults', 'not json');
    expect(await settings.defaults()).toEqual(CONFIGURED);
  });

  it('refuses configured defaults that are out of range', () => {
    expect(() => new InstanceAgentSettings(new InMemorySystemSettingRepository(), { ...CONFIGURED, idleRevokeDays: 0 })).toThrow(
      ValidationError,
    );
  });
});
