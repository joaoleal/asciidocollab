import { AGENT_INSTANCE_DEFAULT_KEYS, AGENT_LIMIT_MAX, AGENT_LIMIT_MAX_DAYS, isAgentInstanceMode } from '@asciidocollab/primitives';
import type { AgentInstanceDefaultKey, AgentInstanceMode } from '@asciidocollab/primitives';
import { ValidationError } from '../errors/common/validation-error';
import type { SystemSettingRepository } from '../ports/admin/system-setting.repository';

/** System setting key for whether agents work on the instance at all. */
export const SETTING_AGENTS_MODE = 'agents.mode';

/** System setting key for whether agent applications may register themselves (they still wait for approval). */
export const SETTING_AGENTS_CLIENT_SELF_REGISTRATION = 'agents.clientSelfRegistration';

/** System setting key for the administrator's overrides of the configured agent defaults, as a JSON object. */
export const SETTING_AGENTS_DEFAULTS = 'agents.defaults';

/** The instance's agent limits: configuration seeds them, the administrator overrides them one by one. */
export interface AgentInstanceDefaults {
  /** Largest file an agent reads in one response, in bytes. */
  readonly readMaxBytes: number;
  /** Most changes one batch may carry. */
  readonly batchMaxChanges: number;
  /** Largest batch body, in bytes. */
  readonly batchMaxBytes: number;
  /** Most results one search returns. */
  readonly searchMaxResults: number;
  /** Default applied writes per grant and day. */
  readonly editsPerDay: number;
  /** Default open suggestions per grant and project. */
  readonly openSuggestionsPerProject: number;
  /** Default suggestions per proposal. */
  readonly suggestionsPerProposal: number;
  /** Longest grant lifetime a user may consent to, in days. */
  readonly maxGrantLifetimeDays: number;
  /** Days without use after which a grant is revoked. */
  readonly idleRevokeDays: number;
  /** Default share of a file's text whose removal needs approval, in whole percent. */
  readonly deletionThresholdPercent: number;
  /** Default characters whose removal needs approval. */
  readonly deletionThresholdChars: number;
}

/** The keys of the defaults, in a fixed order; the browser's form reads the same list. */
const DEFAULT_KEYS = AGENT_INSTANCE_DEFAULT_KEYS satisfies ReadonlyArray<keyof AgentInstanceDefaults>;

type DefaultKey = AgentInstanceDefaultKey;

/**
 * Tells whether a value is acceptable for one default.
 *
 * @param key - Which of the limits the value is for; the thresholds and the days have their own ranges.
 * @param value - The candidate.
 * @returns True for a whole number in the key's range.
 */
function isValidDefault(key: DefaultKey, value: unknown): value is number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value > AGENT_LIMIT_MAX) return false;
  if (key === 'deletionThresholdPercent') return value >= 1 && value <= 100;
  if (key === 'deletionThresholdChars') return value >= 0;
  if (key === 'maxGrantLifetimeDays' || key === 'idleRevokeDays') return value >= 1 && value <= AGENT_LIMIT_MAX_DAYS;
  return value >= 1;
}

/**
 * Throws on the first default out of range.
 *
 * @param values - Defaults to check.
 */
function assertDefaults(values: Partial<AgentInstanceDefaults>): void {
  for (const key of DEFAULT_KEYS) {
    const value = values[key];
    if (value !== undefined && !isValidDefault(key, value)) {
      throw new ValidationError(`Invalid agent default ${key}: ${String(value)}`);
    }
  }
}

/**
 * Reads the stored overrides, keeping only known keys with valid values, so a hand-edited row never
 * breaks agent requests.
 *
 * @param stored - The stored JSON text, or null.
 * @returns The valid overrides.
 */
function parseOverrides(stored: string | null): Partial<Record<DefaultKey, number>> {
  if (stored === null) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    return {};
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const overrides: Partial<Record<DefaultKey, number>> = {};
  for (const key of DEFAULT_KEYS) {
    const value: unknown = Reflect.get(parsed, key);
    if (isValidDefault(key, value)) overrides[key] = value;
  }
  return overrides;
}

/**
 * The instance-wide agent settings an administrator controls, over the system settings table: the
 * mode (off until an administrator turns agents on, on new installs and on upgrade alike), whether
 * agent applications may register themselves, and the limits. Values from configuration are the
 * defaults; a stored override replaces one key and leaves the others following configuration.
 */
export class InstanceAgentSettings {
  /**
   * @param settings - The system settings store.
   * @param configured - The defaults read from configuration.
   * @throws {ValidationError} If a configured default is out of range.
   */
  constructor(
    private readonly settings: SystemSettingRepository,
    private readonly configured: AgentInstanceDefaults,
  ) {
    assertDefaults(configured);
  }

  /**
   * Reads whether agents work on the instance.
   *
   * @returns The stored mode; `off` when none is stored or the stored value is unknown.
   * @throws {Error} Only on a storage failure.
   */
  async mode(): Promise<AgentInstanceMode> {
    const stored = await this.settings.get(SETTING_AGENTS_MODE);
    return isAgentInstanceMode(stored) ? stored : 'off';
  }

  /**
   * Stores whether agents work on the instance.
   *
   * @param mode - `off`, `approval_required` or `on`.
   * @returns Resolves once stored.
   * @throws {Error} Only on a storage failure.
   */
  async setMode(mode: AgentInstanceMode): Promise<void> {
    await this.settings.set(SETTING_AGENTS_MODE, mode);
  }

  /**
   * Reads whether agent applications may register themselves.
   *
   * @returns True only when `true` is stored.
   * @throws {Error} Only on a storage failure.
   */
  async clientSelfRegistration(): Promise<boolean> {
    return (await this.settings.get(SETTING_AGENTS_CLIENT_SELF_REGISTRATION)) === 'true';
  }

  /**
   * Stores whether agent applications may register themselves.
   *
   * @param open - True to let them register; each still waits for approval.
   * @returns Resolves once stored.
   * @throws {Error} Only on a storage failure.
   */
  async setClientSelfRegistration(open: boolean): Promise<void> {
    await this.settings.set(SETTING_AGENTS_CLIENT_SELF_REGISTRATION, String(open));
  }

  /**
   * Reads the effective limits.
   *
   * @returns The configured defaults with every valid stored override applied.
   * @throws {Error} Only on a storage failure.
   */
  async defaults(): Promise<AgentInstanceDefaults> {
    const overrides = parseOverrides(await this.settings.get(SETTING_AGENTS_DEFAULTS));
    return { ...this.configured, ...overrides };
  }

  /**
   * Overrides some limits, keeping earlier overrides of the others.
   *
   * @param change - The limits to override.
   * @returns Resolves once stored.
   * @throws {ValidationError} If a value is out of range; nothing is stored then.
   */
  async setDefaults(change: Partial<AgentInstanceDefaults>): Promise<void> {
    assertDefaults(change);
    const overrides = { ...parseOverrides(await this.settings.get(SETTING_AGENTS_DEFAULTS)), ...change };
    await this.settings.set(SETTING_AGENTS_DEFAULTS, JSON.stringify(overrides));
  }
}
