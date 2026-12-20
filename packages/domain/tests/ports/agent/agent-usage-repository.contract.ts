/**
 * @file Behaviour every `AgentUsageRepository` adapter must show, run against the in-memory fake here
 * and against the Prisma adapter in `packages/infrastructure`, through a driver that speaks only
 * strings and numbers.
 */

/** One of the two grants a driver prepares. */
export type ContractGrant = 'first' | 'second';

/** Drives one adapter instance on behalf of the contract. */
export interface AgentUsageContractDriver {
  /**
   * Calls `consume`.
   *
   * @param grant - The grant.
   * @param day - The UTC day.
   * @param limit - The daily limit.
   * @returns What the adapter answered.
   */
  consume(grant: ContractGrant, day: string, limit: number): Promise<{ consumed: boolean; used: number }>;
  /**
   * Calls `usedOn`.
   *
   * @param grant - The grant.
   * @param day - The UTC day.
   * @returns The day's count.
   */
  usedOn(grant: ContractGrant, day: string): Promise<number>;
}

/**
 * Registers the contract's tests.
 *
 * @param makeDriver - Builds a driver over an empty store; called before every test.
 */
export function describeAgentUsageRepositoryContract(makeDriver: () => Promise<AgentUsageContractDriver>): void {
  describe('AgentUsageRepository contract', () => {
    let driver: AgentUsageContractDriver;

    beforeEach(async () => {
      driver = await makeDriver();
    });

    it('reads 0 for a day with no writes', async () => {
      expect(await driver.usedOn('first', '2026-12-01')).toBe(0);
    });

    it('counts writes up to the limit and refuses the next', async () => {
      expect(await driver.consume('first', '2026-12-01', 2)).toEqual({ consumed: true, used: 1 });
      expect(await driver.consume('first', '2026-12-01', 2)).toEqual({ consumed: true, used: 2 });
      expect(await driver.consume('first', '2026-12-01', 2)).toEqual({ consumed: false, used: 2 });
      expect(await driver.usedOn('first', '2026-12-01')).toBe(2);
    });

    it('keeps days and grants apart', async () => {
      await driver.consume('first', '2026-12-01', 1);
      expect(await driver.consume('first', '2026-12-02', 1)).toEqual({ consumed: true, used: 1 });
      expect(await driver.consume('second', '2026-12-01', 1)).toEqual({ consumed: true, used: 1 });
    });

    it('lets a raised limit count again on the same day', async () => {
      await driver.consume('first', '2026-12-01', 1);
      expect(await driver.consume('first', '2026-12-01', 1)).toEqual({ consumed: false, used: 1 });
      expect(await driver.consume('first', '2026-12-01', 3)).toEqual({ consumed: true, used: 2 });
    });

    it('never passes the limit under a race, and counts exactly the writes it allowed', async () => {
      const results = await Promise.all(Array.from({ length: 25 }, () => driver.consume('first', '2026-12-01', 7)));
      expect(results.filter((result) => result.consumed)).toHaveLength(7);
      expect(await driver.usedOn('first', '2026-12-01')).toBe(7);
    });
  });
}
