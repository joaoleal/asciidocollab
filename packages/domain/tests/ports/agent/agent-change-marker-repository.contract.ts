/**
 * @file Behaviour every `AgentChangeMarkerRepository` adapter must show, run against the in-memory fake
 * here and against the Prisma adapter in `packages/infrastructure`, through a driver that speaks only
 * strings, bytes and dates.
 */

/** One of the two documents a driver prepares. */
export type MarkedDocument = 'first' | 'second';

/** A mark as the contract sees it. */
export interface MarkerSnapshot {
  /** The agent's name, which the contract tells marks apart by. */
  readonly agentName: string;
  /** Its place. */
  readonly anchor: readonly number[];
  /** When the change landed. */
  readonly appliedAt: Date;
}

/** Drives one adapter on behalf of the contract. */
export interface AgentChangeMarkerContractDriver {
  /** Calls `saveAll` with new marks in one document. */
  save(document: MarkedDocument, markers: readonly MarkerSnapshot[]): Promise<void>;
  /** Calls `listForDocument`. */
  list(document: MarkedDocument, limit: number): Promise<MarkerSnapshot[]>;
  /** Calls `expireBefore`. */
  expireBefore(cutoff: Date): Promise<number>;
}

const T0 = new Date('2026-12-01T10:00:00Z');
const at = (minutes: number): Date => new Date(T0.getTime() + minutes * 60_000);
const mark = (agentName: string, minutes: number): MarkerSnapshot => ({ agentName, anchor: [1, 0, 255], appliedAt: at(minutes) });

/**
 * Registers the contract's tests.
 *
 * @param makeDriver - Builds a driver over an empty store; called before every test.
 */
export function describeAgentChangeMarkerRepositoryContract(makeDriver: () => Promise<AgentChangeMarkerContractDriver>): void {
  describe('AgentChangeMarkerRepository contract', () => {
    let driver: AgentChangeMarkerContractDriver;

    beforeEach(async () => {
      driver = await makeDriver();
    });

    it('lists the latest marks of a document first, as they were stored', async () => {
      await driver.save('first', [mark('a', 1), mark('b', 3)]);
      await driver.save('first', [mark('c', 2)]);
      await driver.save('second', [mark('d', 4)]);
      expect(await driver.list('first', 10)).toEqual([mark('b', 3), mark('c', 2), mark('a', 1)]);
      expect(await driver.list('first', 2)).toEqual([mark('b', 3), mark('c', 2)]);
    });

    it('stores nothing for no marks', async () => {
      await driver.save('first', []);
      expect(await driver.list('first', 10)).toEqual([]);
    });

    it('deletes the marks of changes made before a time and keeps the rest', async () => {
      await driver.save('first', [mark('a', 1), mark('b', 2), mark('c', 3)]);
      expect(await driver.expireBefore(at(2))).toBe(1);
      const left = await driver.list('first', 10);
      expect(left.map(({ agentName }) => agentName)).toEqual(['c', 'b']);
    });
  });
}
