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
  consume(grant: ContractGrant, day: string, limit: number): Promise<{ consumed: boolean; used: number; inFlight: number }>;
  /**
   * Calls `reserve`.
   *
   * @param grant - The grant.
   * @param day - The UTC day.
   * @param limit - The daily limit.
   * @returns What the adapter answered.
   */
  reserve(grant: ContractGrant, day: string, limit: number): Promise<{ consumed: boolean; used: number; inFlight: number }>;
  /**
   * Calls `settle`.
   *
   * @param grant - The grant.
   * @param day - The UTC day.
   * @returns Resolves once settled.
   */
  settle(grant: ContractGrant, day: string): Promise<void>;
  /**
   * Calls `usedOn`.
   *
   * @param grant - The grant.
   * @param day - The UTC day.
   * @returns The day's count.
   */
  usedOn(grant: ContractGrant, day: string): Promise<number>;
  /**
   * Calls `release`.
   *
   * @param grant - The grant.
   * @param day - The UTC day.
   * @returns Resolves once released.
   */
  release(grant: ContractGrant, day: string): Promise<void>;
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
      expect(await driver.consume('first', '2026-12-01', 2)).toEqual({ consumed: true, used: 1, inFlight: 0 });
      expect(await driver.consume('first', '2026-12-01', 2)).toEqual({ consumed: true, used: 2, inFlight: 0 });
      expect(await driver.consume('first', '2026-12-01', 2)).toEqual({ consumed: false, used: 2, inFlight: 0 });
      expect(await driver.usedOn('first', '2026-12-01')).toBe(2);
    });

    it('keeps days and grants apart', async () => {
      await driver.consume('first', '2026-12-01', 1);
      expect(await driver.consume('first', '2026-12-02', 1)).toEqual({ consumed: true, used: 1, inFlight: 0 });
      expect(await driver.consume('second', '2026-12-01', 1)).toEqual({ consumed: true, used: 1, inFlight: 0 });
    });

    it('lets a raised limit count again on the same day', async () => {
      await driver.consume('first', '2026-12-01', 1);
      expect(await driver.consume('first', '2026-12-01', 1)).toEqual({ consumed: false, used: 1, inFlight: 0 });
      expect(await driver.consume('first', '2026-12-01', 3)).toEqual({ consumed: true, used: 2, inFlight: 0 });
    });

    it('gives one reserved write back, never going below zero, and leaves other days and grants alone', async () => {
      await driver.reserve('first', '2026-12-01', 3);
      await driver.reserve('first', '2026-12-01', 3);
      await driver.reserve('first', '2026-12-02', 3);
      await driver.reserve('second', '2026-12-01', 3);
      await driver.release('first', '2026-12-01');
      expect(await driver.usedOn('first', '2026-12-01')).toBe(1);
      await driver.release('first', '2026-12-01');
      await driver.release('first', '2026-12-01');
      await driver.release('first', '2026-12-03');
      expect(await driver.usedOn('first', '2026-12-01')).toBe(0);
      expect(await driver.usedOn('first', '2026-12-03')).toBe(0);
      expect(await driver.usedOn('first', '2026-12-02')).toBe(1);
      expect(await driver.usedOn('second', '2026-12-01')).toBe(1);
      expect(await driver.consume('first', '2026-12-01', 1)).toEqual({ consumed: true, used: 1, inFlight: 0 });
    });

    it('keeps the count exact when writes are counted and given back at once', async () => {
      for (let index = 0; index < 5; index += 1) await driver.reserve('first', '2026-12-01', 5);
      const [counted] = await Promise.all([
        Promise.all(Array.from({ length: 8 }, () => driver.reserve('first', '2026-12-01', 5))),
        Promise.all(Array.from({ length: 5 }, () => driver.release('first', '2026-12-01'))),
      ]);
      const allowed = counted.filter((result) => result.consumed).length;
      expect(allowed).toBeLessThanOrEqual(5);
      expect(await driver.usedOn('first', '2026-12-01')).toBe(allowed);
    });

    it('counts a reserved write as in flight until it is settled or given back', async () => {
      expect(await driver.reserve('first', '2026-12-01', 2)).toEqual({ consumed: true, used: 1, inFlight: 1 });
      expect(await driver.reserve('first', '2026-12-01', 2)).toEqual({ consumed: true, used: 2, inFlight: 2 });
      expect(await driver.reserve('first', '2026-12-01', 2)).toEqual({ consumed: false, used: 2, inFlight: 2 });
      expect(await driver.consume('first', '2026-12-01', 2)).toEqual({ consumed: false, used: 2, inFlight: 2 });
      await driver.settle('first', '2026-12-01');
      expect(await driver.reserve('first', '2026-12-01', 2)).toEqual({ consumed: false, used: 2, inFlight: 1 });
      await driver.release('first', '2026-12-01');
      expect(await driver.usedOn('first', '2026-12-01')).toBe(1);
      expect(await driver.consume('first', '2026-12-01', 2)).toEqual({ consumed: true, used: 2, inFlight: 0 });
      expect(await driver.reserve('first', '2026-12-01', 2)).toEqual({ consumed: false, used: 2, inFlight: 0 });
    });

    it('never lowers the writes in flight below zero, and settles only the day and grant named', async () => {
      await driver.reserve('first', '2026-12-01', 5);
      await driver.reserve('second', '2026-12-01', 5);
      await driver.settle('first', '2026-12-01');
      await driver.settle('first', '2026-12-01');
      await driver.settle('first', '2026-12-02');
      expect(await driver.reserve('first', '2026-12-01', 5)).toEqual({ consumed: true, used: 2, inFlight: 1 });
      expect(await driver.reserve('second', '2026-12-01', 5)).toEqual({ consumed: true, used: 2, inFlight: 2 });
      expect(await driver.usedOn('first', '2026-12-02')).toBe(0);
    });

    it('keeps the writes in flight exact when writes are reserved and settled at once', async () => {
      for (let index = 0; index < 5; index += 1) await driver.reserve('first', '2026-12-01', 20);
      await Promise.all([
        Promise.all(Array.from({ length: 8 }, () => driver.reserve('first', '2026-12-01', 20))),
        Promise.all(Array.from({ length: 5 }, () => driver.settle('first', '2026-12-01'))),
      ]);
      expect(await driver.reserve('first', '2026-12-01', 13)).toEqual({ consumed: false, used: 13, inFlight: 8 });
    });

    it('never passes the limit under a race, and counts exactly the writes it allowed', async () => {
      const results = await Promise.all(Array.from({ length: 25 }, () => driver.consume('first', '2026-12-01', 7)));
      expect(results.filter((result) => result.consumed)).toHaveLength(7);
      expect(await driver.usedOn('first', '2026-12-01')).toBe(7);
    });
  });
}
