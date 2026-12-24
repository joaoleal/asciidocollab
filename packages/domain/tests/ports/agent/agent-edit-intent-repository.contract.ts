/**
 * @file Behaviour every `AgentEditIntentRepository` adapter must show, run against the in-memory fake here
 * and against the Prisma adapter in `packages/infrastructure`, through a driver that speaks only strings
 * and dates.
 */

/** An audit record as the contract sees it. */
export interface RecordSnapshot {
  /** Its id. */
  readonly id: string;
  /** How the edit ended, from its metadata. */
  readonly outcome: string;
  /** When it says the edit was. */
  readonly timestamp: Date;
}

/** Drives one adapter, and the audit log it writes to, on behalf of the contract. */
export interface AgentEditIntentContractDriver {
  /**
   * Calls `begin` with a record of an edit whose outcome is `unknown`.
   *
   * @param startedAt - When the edit starts.
   * @returns The id of the record.
   */
  begin(startedAt: Date): Promise<string>;
  /**
   * Calls `settle`.
   *
   * @param id - The edit.
   * @param outcome - The outcome of the new record, or null for none.
   * @returns Resolves once settled.
   */
  settle(id: string, outcome: string | null): Promise<void>;
  /**
   * Calls `recordAbandoned`.
   *
   * @param startedBefore - The latest start.
   * @returns Its answer.
   */
  recordAbandoned(startedBefore: Date): Promise<number>;
  /**
   * Reads the audit log.
   *
   * @returns Every record, the oldest first.
   */
  recorded(): Promise<RecordSnapshot[]>;
}

const T0 = new Date('2026-12-01T10:00:00Z');
const at = (seconds: number): Date => new Date(T0.getTime() + seconds * 1000);

/**
 * Registers the contract's tests.
 *
 * @param makeDriver - Builds a driver over an empty store and audit log; called before every test.
 */
export function describeAgentEditIntentRepositoryContract(makeDriver: () => Promise<AgentEditIntentContractDriver>): void {
  describe('AgentEditIntentRepository contract', () => {
    let driver: AgentEditIntentContractDriver;

    beforeEach(async () => {
      driver = await makeDriver();
    });

    it('records nothing while an edit runs', async () => {
      await driver.begin(T0);
      expect(await driver.recorded()).toEqual([]);
    });

    it('records how an edit ended in place of what was kept for it', async () => {
      const id = await driver.begin(T0);
      await driver.settle(id, 'applied');
      expect(await driver.recordAbandoned(at(100))).toBe(0);
      expect(await driver.recorded()).toMatchObject([{ outcome: 'applied' }]);
    });

    it('records nothing of an edit that changed nothing', async () => {
      const id = await driver.begin(T0);
      await driver.settle(id, null);
      expect(await driver.recordAbandoned(at(100))).toBe(0);
      expect(await driver.recorded()).toEqual([]);
    });

    it('records the edits nobody settled in time as they were kept, once', async () => {
      const old = await driver.begin(T0);
      await driver.begin(at(11));
      expect(await driver.recordAbandoned(at(10))).toBe(1);
      expect(await driver.recordAbandoned(at(10))).toBe(0);
      expect(await driver.recorded()).toEqual([{ id: old, outcome: 'unknown', timestamp: T0 }]);
    });

    it('records each once when several sweeps run together', async () => {
      const ids = await Promise.all(Array.from({ length: 5 }, (_, index) => driver.begin(at(index))));
      const counts = await Promise.all(Array.from({ length: 4 }, () => driver.recordAbandoned(at(100))));
      expect(counts.reduce((sum, count) => sum + count, 0)).toBe(5);
      const recorded = await driver.recorded();
      expect(recorded.map(({ id }) => id)).toEqual(ids);
    });

    it('still records how an edit ended when a sweep gave up on it first', async () => {
      const id = await driver.begin(T0);
      await driver.recordAbandoned(at(100));
      await driver.settle(id, 'applied');
      const recorded = await driver.recorded();
      expect(recorded.map(({ outcome }) => outcome).toSorted()).toEqual(['applied', 'unknown']);
    });
  });
}
