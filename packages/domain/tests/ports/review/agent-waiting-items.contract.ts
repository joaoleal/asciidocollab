/**
 * @file Behaviour every `AgentWaitingItemsRepository` must show, run against the in-memory fake here and
 * against the Prisma adapter in `packages/infrastructure`. It speaks only strings and dates, through a
 * driver each side implements over its own build of the domain.
 */

/** One of the two projects a driver prepares. */
export type WaitingProject = 'first' | 'second';
/** One of the two grants a driver prepares. */
export type WaitingAgent = 'agent' | 'other-agent';

/** An item as the contract names it. */
export interface SeenItem {
  /** What it is. */
  readonly kind: 'suggestion' | 'pending-action';
  /** Its id. */
  readonly id: string;
  /** The version seen. */
  readonly updatedAt: Date;
}

/** Drives one adapter with the stores it works on. */
export interface WaitingItemsDriver {
  // Stores an open suggestion of the agent, or an outdated one.
  suggest(project: WaitingProject, agent: WaitingAgent, outcome?: 'OPEN' | 'OUTDATED'): Promise<string>;
  // Stores an undecided action of the agent that expires at the time given.
  ask(project: WaitingProject, agent: WaitingAgent, expiresAt: Date): Promise<string>;
  // Claims a suggestion for an accept, in its current version; says whether that succeeded.
  startAccept(project: WaitingProject, id: string): Promise<boolean>;
  // Reads `OPEN`, `ACCEPTING`, `OUTDATED` or null for a suggestion that is gone.
  suggestionState(project: WaitingProject, id: string): Promise<string | null>;
  // Reads the state and decider of an action.
  actionState(project: WaitingProject, id: string): Promise<{ state: string; decidedBy: string | null }>;
  // Calls `list` for the first grant.
  list(projects: readonly WaitingProject[], at: Date): Promise<SeenItem[]>;
  // Calls `declineListed` for the first grant; returns the declined ids, sorted, or null.
  decline(projects: readonly WaitingProject[], at: Date, listed: readonly SeenItem[]): Promise<string[] | null>;
  // The person who declines.
  readonly decider: string;
}

const NOW = new Date('2026-12-01T10:00:00Z');
const TOMORROW = new Date('2026-12-02T10:00:00Z');
const BOTH: readonly WaitingProject[] = ['first', 'second'];

/** The ids of items, sorted. */
function idsOf(items: readonly SeenItem[]): string[] {
  return items.map(({ id }) => id).toSorted();
}

/**
 * Describes the contract for one implementation.
 *
 * @param prepare - Builds a driver over empty stores.
 */
export function describeAgentWaitingItemsContract(prepare: () => Promise<WaitingItemsDriver>): void {
  describe('AgentWaitingItemsRepository contract', () => {
    let driver: WaitingItemsDriver;

    beforeEach(async () => {
      driver = await prepare();
    });

    it('lists what waits of one agent in the given projects, and nothing else', async () => {
      const open = await driver.suggest('first', 'agent');
      const outdated = await driver.suggest('second', 'agent', 'OUTDATED');
      const action = await driver.ask('first', 'agent', TOMORROW);
      await driver.ask('first', 'agent', NOW);
      await driver.suggest('first', 'other-agent');
      await driver.ask('first', 'other-agent', TOMORROW);
      const accepting = await driver.suggest('first', 'agent');
      expect(await driver.startAccept('first', accepting)).toBe(true);

      expect(idsOf(await driver.list(BOTH, NOW))).toEqual([open, outdated, action].toSorted());
      expect(idsOf(await driver.list(['second'], NOW))).toEqual([outdated]);
      expect(await driver.list([], NOW)).toEqual([]);
    });

    it('declines the whole list, and leaves alone what is not on it', async () => {
      const open = await driver.suggest('first', 'agent');
      const outdated = await driver.suggest('second', 'agent', 'OUTDATED');
      const action = await driver.ask('second', 'agent', TOMORROW);
      const other = await driver.suggest('first', 'other-agent');
      const otherAction = await driver.ask('second', 'other-agent', TOMORROW);

      const listed = await driver.list(BOTH, NOW);
      expect(await driver.decline(BOTH, NOW, listed)).toEqual([open, outdated, action].toSorted());
      expect(await driver.suggestionState('first', open)).toBeNull();
      expect(await driver.suggestionState('second', outdated)).toBeNull();
      expect(await driver.actionState('second', action)).toEqual({ state: 'REJECTED', decidedBy: driver.decider });
      expect(await driver.suggestionState('first', other)).toBe('OPEN');
      expect(await driver.actionState('second', otherAction)).toEqual({ state: 'PENDING', decidedBy: null });
    });

    it('declines nothing when something arrived that the list does not show', async () => {
      const seen = await driver.suggest('first', 'agent');
      const listed = await driver.list(BOTH, NOW);
      const later = await driver.ask('second', 'agent', TOMORROW);
      expect(await driver.decline(BOTH, NOW, listed)).toBeNull();
      expect(await driver.suggestionState('first', seen)).toBe('OPEN');
      expect(await driver.actionState('second', later)).toEqual({ state: 'PENDING', decidedBy: null });
    });

    it('declines nothing when a listed item changed, was decided, expired, is listed twice or is another agent’s', async () => {
      const first = await driver.suggest('first', 'agent');
      const action = await driver.ask('first', 'agent', TOMORROW);
      const foreign = await driver.suggest('first', 'other-agent');
      const listed = await driver.list(BOTH, NOW);
      const older = listed.map((item) => ({ ...item, updatedAt: new Date(item.updatedAt.getTime() - 1) }));
      expect(await driver.decline(BOTH, NOW, older)).toBeNull();
      expect(await driver.decline(BOTH, NOW, [...listed, ...listed.slice(0, 1)])).toBeNull();
      expect(await driver.decline(BOTH, NOW, [...listed, { kind: 'suggestion', id: foreign, updatedAt: NOW }])).toBeNull();
      expect(await driver.decline(BOTH, TOMORROW, listed)).toBeNull();
      expect(await driver.decline(['second'], NOW, listed)).toBeNull();
      expect(await driver.startAccept('first', first)).toBe(true);
      expect(await driver.decline(BOTH, NOW, listed)).toBeNull();
      expect(await driver.suggestionState('first', first)).toBe('ACCEPTING');
      expect(await driver.actionState('first', action)).toEqual({ state: 'PENDING', decidedBy: null });
    });

    it('lets one of two people declining the same list at once succeed', async () => {
      await driver.suggest('first', 'agent');
      await driver.ask('first', 'agent', TOMORROW);
      const listed = await driver.list(BOTH, NOW);
      const answers = await Promise.all([driver.decline(BOTH, NOW, listed), driver.decline(BOTH, NOW, listed)]);
      expect(answers.filter((answer) => answer !== null)).toEqual([idsOf(listed)]);
    });

    it('never declines a part of the list when somebody accepts one of its suggestions at the same time', async () => {
      for (let round = 0; round < 5; round += 1) {
        const suggestions = [await driver.suggest('first', 'agent'), await driver.suggest('first', 'agent')];
        const [taken = ''] = suggestions;
        const listed = await driver.list(['first'], NOW);
        const [declined, accepted] = await Promise.all([driver.decline(['first'], NOW, listed), driver.startAccept('first', taken)]);
        const states = await Promise.all(suggestions.map((id) => driver.suggestionState('first', id)));
        expect(accepted).toBe(declined === null);
        expect(states).toEqual(declined === null ? ['ACCEPTING', 'OPEN'] : [null, null]);
        const rest = await driver.list(['first'], NOW);
        if (rest.length > 0) expect(await driver.decline(['first'], NOW, rest)).toEqual(idsOf(rest));
      }
    });
  });
}
