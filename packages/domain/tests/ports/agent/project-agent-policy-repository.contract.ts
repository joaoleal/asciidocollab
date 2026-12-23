/**
 * @file Behaviour every `ProjectAgentPolicyRepository` adapter must show, run against the in-memory
 * fake here and against the Prisma adapter in `packages/infrastructure`, through a driver that speaks
 * only strings, numbers and booleans.
 */

/** A stored policy as the contract inspects it. */
export interface PolicySnapshot {
  readonly mode: string;
  readonly allowDirectEdits: boolean;
  readonly allowNewFiles: boolean;
  readonly allowGitCommits: boolean;
  readonly allowPushRequests: boolean;
  readonly deleteMove: string;
  readonly deletionThresholdPercent: number;
  readonly deletionThresholdChars: number;
  readonly allowedClients: readonly string[] | null;
}

/** One of the two projects a driver prepares. */
export type PolicyContractProject = 'first' | 'second';

/** A change the contract asks a driver to make. */
export type PolicyContractChange = 'disable' | 'noNewFiles' | 'none' | 'throw';

/** Drives one adapter instance on behalf of the contract. */
export interface ProjectAgentPolicyContractDriver {
  /**
   * Builds a policy from the snapshot and calls `save`.
   *
   * @param project - The project.
   * @param policy - The fields; `allowedClients` holds client ids the driver prepared (`'a'`, `'b'`).
   * @returns Resolves once saved.
   */
  save(project: PolicyContractProject, policy: PolicySnapshot): Promise<void>;
  /**
   * Calls `findByProject`.
   *
   * @param project - The project.
   * @returns The snapshot, with clients mapped back to `'a'`/`'b'`, or null.
   */
  find(project: PolicyContractProject): Promise<PolicySnapshot | null>;
  /**
   * Calls `change` once per name, all at the same time, on a project with a stored policy.
   *
   * @param project - The project.
   * @param changes - `disable` (mode DISABLED), `noNewFiles` (new files refused), `none` (the stored policy itself)
   *   or `throw` (a refusal).
   * @returns For each, `changed` or `refused`.
   */
  changeAtomically(project: PolicyContractProject, changes: readonly PolicyContractChange[]): Promise<string[]>;
  /**
   * Calls `change` with a function that answers null, on a project with no stored policy.
   *
   * @param project - The project.
   * @returns Whether both the policy before and after were null.
   */
  changeNothing(project: PolicyContractProject): Promise<boolean>;
}

const BASE: PolicySnapshot = {
  mode: 'ALLOWED',
  allowDirectEdits: true,
  allowNewFiles: false,
  allowGitCommits: true,
  allowPushRequests: true,
  deleteMove: 'WITHOUT_APPROVAL',
  deletionThresholdPercent: 35,
  deletionThresholdChars: 900,
  allowedClients: ['a', 'b'],
};

/**
 * Registers the contract's tests.
 *
 * @param makeDriver - Builds a driver over an empty store; called before every test.
 */
export function describeProjectAgentPolicyRepositoryContract(
  makeDriver: () => Promise<ProjectAgentPolicyContractDriver>,
): void {
  describe('ProjectAgentPolicyRepository contract', () => {
    let driver: ProjectAgentPolicyContractDriver;

    beforeEach(async () => {
      driver = await makeDriver();
    });

    it('answers null for a project with no stored policy', async () => {
      expect(await driver.find('first')).toBeNull();
    });

    it('round-trips every field', async () => {
      await driver.save('first', BASE);
      expect(await driver.find('first')).toEqual(BASE);
      expect(await driver.find('second')).toBeNull();
    });

    it('replaces the stored policy, including clearing the client list', async () => {
      await driver.save('first', BASE);
      const next: PolicySnapshot = { ...BASE, mode: 'SUGGEST_ONLY', allowedClients: null, deleteMove: 'NEVER' };
      await driver.save('first', next);
      expect(await driver.find('first')).toEqual(next);
    });

    it('keeps both of two changes made at once', async () => {
      await driver.save('first', { ...BASE, allowNewFiles: true });
      expect(await driver.changeAtomically('first', ['disable', 'noNewFiles'])).toEqual(['changed', 'changed']);
      expect(await driver.find('first')).toEqual({ ...BASE, mode: 'DISABLED', allowNewFiles: false });
    });

    it('stores nothing when a change is refused, keeps the policy or answers null', async () => {
      await driver.save('first', BASE);
      expect(await driver.changeAtomically('first', ['throw', 'none'])).toEqual(['refused', 'changed']);
      expect(await driver.find('first')).toEqual(BASE);
      expect(await driver.changeNothing('second')).toBe(true);
      expect(await driver.find('second')).toBeNull();
    });

    it('keeps an empty client list apart from no list', async () => {
      await driver.save('first', { ...BASE, allowedClients: [] });
      expect(await driver.find('first')).toMatchObject({ allowedClients: [] });
    });
  });
}
