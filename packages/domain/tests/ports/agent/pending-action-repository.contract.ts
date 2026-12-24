/**
 * @file Behaviour every `PendingActionRepository` adapter must show, run against the in-memory fake
 * here and against the Prisma adapter in `packages/infrastructure`. It speaks only strings and dates,
 * through a driver each side implements over its own build of the domain, so the two module
 * instances never meet.
 */

/** One of the two projects a driver prepares. */
export type ContractProject = 'first' | 'second';

/** The action the contract asks a driver to store. */
export interface PendingInput {
  /** Its project. */
  readonly project: ContractProject;
  /** When the agent asked. */
  readonly createdAt: Date;
  /** When it expires. */
  readonly expiresAt: Date;
  /** Which agent asks; the first when left out. */
  readonly agent?: 'first' | 'second';
  /** What its request names as `fileNodeId` or `fileNodeIds`; one file when left out. */
  readonly names?: { readonly fileNodeId: string } | { readonly fileNodeIds: readonly string[] };
  /** The line that says what it does; a short one when left out. */
  readonly effect?: string;
}

/** Drives one adapter instance on behalf of the contract. */
export interface PendingActionContractDriver {
  /**
   * Stores a new `PENDING` action.
   *
   * @param input - Its project, creation time and expiry.
   * @returns The new action's id.
   */
  createPending(input: PendingInput): Promise<string>;
  /**
   * Calls `create` for a new action of the same agent, with a limit on how many of its actions may wait.
   *
   * @param input - Its project, creation time and expiry.
   * @param openLimit - How many may wait.
   * @param byteLimit - How many bytes they may take together; plenty when left out.
   * @returns The new action's id, or null when a limit stood in the way.
   */
  createWithin(input: PendingInput, openLimit: number, byteLimit?: number): Promise<string | null>;
  /**
   * Calls `failUnsettled`.
   *
   * @param approvedBefore - Up to which decision time.
   * @param reason - What the actions say afterwards.
   * @returns The ids of the actions it ended.
   */
  failUnsettled(approvedBefore: Date, reason: string): Promise<string[]>;
  /**
   * Calls `claimForDecision`.
   *
   * @param project - The project the decider acts in.
   * @param id - The action id.
   * @param state - The decision.
   * @param at - When.
   * @returns The returned action's state, or null when the claim lost.
   */
  claim(project: ContractProject, id: string, state: 'APPROVED' | 'REJECTED', at: Date): Promise<string | null>;
  /**
   * Calls `cancelPendingForProject`.
   *
   * @param project - The project.
   * @returns The ids of the cancelled actions.
   */
  cancelForProject(project: ContractProject): Promise<string[]>;
  /**
   * Calls `expireBefore`.
   *
   * @param at - The sweep time.
   * @returns The ids of the expired actions.
   */
  expireBefore(at: Date): Promise<string[]>;
  /**
   * Calls `listOpenKeys`.
   *
   * @param project - The project.
   * @param filter - Which of them.
   * @param filter.agent - Only the actions this agent asked for.
   * @param filter.fileNodeId - Only the actions whose request names this file.
   * @returns The ids of the open actions in the order returned.
   */
  listOpen(project: ContractProject, filter?: { readonly agent?: 'first' | 'second'; readonly fileNodeId?: string }): Promise<string[]>;
  /**
   * Calls `countOpenForProject`.
   *
   * @param project - The project.
   * @returns The answer.
   */
  countOpen(project: ContractProject): Promise<number>;
  /**
   * Calls `findSummaries`.
   *
   * @param project - The project.
   * @param ids - The actions wanted.
   * @returns What each says, and the names of the fields that came with it.
   */
  summaries(project: ContractProject, ids: readonly string[]): Promise<{ id: string; effects: readonly string[]; fields: string[] }[]>;
  /**
   * Calls `findById` and reads the state.
   *
   * @param project - The project to look in.
   * @param id - The action id.
   * @returns The stored state, or null when not found in that project.
   */
  stateOf(project: ContractProject, id: string): Promise<string | null>;
  /**
   * Loads the action, marks it applied through the entity and saves it.
   *
   * @param project - The project.
   * @param id - The action id.
   * @returns Resolves once saved.
   */
  applyAndSave(project: ContractProject, id: string): Promise<void>;
}

const T0 = new Date('2026-12-01T10:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const SUMMARY_FIELDS = ['createdAt', 'effects', 'expiresAt', 'failureReason', 'grantId', 'id', 'kind', 'projectId', 'requestedById', 'state'];
const at = (ms: number): Date => new Date(T0.getTime() + ms);

/**
 * Registers the contract's tests.
 *
 * @param makeDriver - Builds a driver over an empty store; called before every test.
 */
export function describePendingActionRepositoryContract(makeDriver: () => Promise<PendingActionContractDriver>): void {
  describe('PendingActionRepository contract', () => {
    let driver: PendingActionContractDriver;

    beforeEach(async () => {
      driver = await makeDriver();
    });

    const pending = (project: ContractProject = 'first', createdAt: Date = T0): Promise<string> =>
      driver.createPending({ project, createdAt, expiresAt: new Date(createdAt.getTime() + DAY) });

    it('stores an action and finds it only within its project', async () => {
      const id = await pending();
      expect(await driver.stateOf('first', id)).toBe('PENDING');
      expect(await driver.stateOf('second', id)).toBeNull();
    });

    it('lists a project’s open actions, oldest first', async () => {
      const older = await pending('first', T0);
      const newer = await pending('first', at(1000));
      await pending('second');
      const decided = await pending('first', at(2000));
      await driver.claim('first', decided, 'REJECTED', at(3000));
      expect(await driver.listOpen('first')).toEqual([older, newer]);
      expect(await driver.countOpen('first')).toBe(2);
      expect(await driver.countOpen('second')).toBe(1);
    });

    it('lists only the open actions of an agent, or that name a file', async () => {
      const [one, two] = ['550e8400-e29b-41d4-a716-4466554400f1', '550e8400-e29b-41d4-a716-4466554400f2'];
      const input = { project: 'first' as const, createdAt: T0, expiresAt: at(DAY) };
      const single = await driver.createPending({ ...input, names: { fileNodeId: one } });
      const several = await driver.createPending({ ...input, createdAt: at(1), agent: 'second', names: { fileNodeIds: [two, one] } });
      const other = await driver.createPending({ ...input, createdAt: at(2), names: { fileNodeId: two }, effect: `Deletes ${one}` });
      expect(await driver.listOpen('first', { fileNodeId: one })).toEqual([single, several]);
      expect(await driver.listOpen('first', { fileNodeId: two })).toEqual([several, other]);
      expect(await driver.listOpen('first', { agent: 'first' })).toEqual([single, other]);
      expect(await driver.listOpen('first', { agent: 'second', fileNodeId: two })).toEqual([several]);
      expect(await driver.listOpen('second', { fileNodeId: one })).toEqual([]);
    });

    it('says what actions do without the request they carry, whatever became of them, only within their project', async () => {
      const id = await driver.createPending({ project: 'first', createdAt: T0, expiresAt: at(DAY), effect: 'Deletes the introduction' });
      const other = await pending('second');
      await driver.claim('first', id, 'REJECTED', at(1000));
      const found = await driver.summaries('first', [other, id]);
      expect(found).toEqual([{ id, effects: ['Deletes the introduction'], fields: SUMMARY_FIELDS }]);
      expect(await driver.summaries('first', [])).toEqual([]);
    });

    it('decides a pending action once', async () => {
      const id = await pending();
      expect(await driver.claim('first', id, 'APPROVED', at(1000))).toBe('APPROVED');
      expect(await driver.claim('first', id, 'REJECTED', at(2000))).toBeNull();
      expect(await driver.stateOf('first', id)).toBe('APPROVED');
    });

    it('refuses a decision from another project, or after the expiry', async () => {
      const id = await pending();
      expect(await driver.claim('second', id, 'APPROVED', at(1000))).toBeNull();
      expect(await driver.claim('first', id, 'APPROVED', at(DAY))).toBeNull();
      expect(await driver.stateOf('first', id)).toBe('PENDING');
    });

    it('records the outcome of a claimed action', async () => {
      const id = await pending();
      await driver.claim('first', id, 'APPROVED', at(1000));
      await driver.applyAndSave('first', id);
      expect(await driver.stateOf('first', id)).toBe('APPLIED');
    });

    it('cancels only a project’s pending actions', async () => {
      const open = await pending('first');
      const approved = await pending('first');
      const elsewhere = await pending('second');
      await driver.claim('first', approved, 'APPROVED', at(1000));
      expect(await driver.cancelForProject('first')).toEqual([open]);
      expect(await driver.stateOf('first', open)).toBe('CANCELLED');
      expect(await driver.stateOf('first', approved)).toBe('APPROVED');
      expect(await driver.stateOf('second', elsewhere)).toBe('PENDING');
    });

    it('expires only pending actions whose expiry has passed', async () => {
      const due = await pending('first', T0);
      const notDue = await pending('first', at(DAY));
      expect(await driver.expireBefore(at(DAY))).toEqual([due]);
      expect(await driver.stateOf('first', due)).toBe('EXPIRED');
      expect(await driver.stateOf('first', notDue)).toBe('PENDING');
    });

    it('lets exactly one of a racing approval and cancellation win', async () => {
      const ids = await Promise.all(Array.from({ length: 10 }, () => pending()));
      const [claims, cancelled] = await Promise.all([
        Promise.all(ids.map((id) => driver.claim('first', id, 'APPROVED', at(1000)))),
        driver.cancelForProject('first'),
      ]);
      for (const [index, id] of ids.entries()) {
        const approved = claims[index] === 'APPROVED';
        expect(approved).toBe(!cancelled.includes(id));
        expect(await driver.stateOf('first', id)).toBe(approved ? 'APPROVED' : 'CANCELLED');
      }
    });

    it('lets exactly one of two racing decisions win', async () => {
      const id = await pending();
      const results = await Promise.all([
        driver.claim('first', id, 'APPROVED', at(1000)),
        driver.claim('first', id, 'REJECTED', at(1000)),
        driver.claim('first', id, 'APPROVED', at(1000)),
      ]);
      const winners = results.filter((result) => result !== null);
      expect(winners).toHaveLength(1);
      expect(await driver.stateOf('first', id)).toBe(winners[0]);
    });

    it('holds no more waiting actions of one agent than allowed, in all its projects together', async () => {
      const input = { project: 'first' as const, createdAt: T0, expiresAt: at(DAY) };
      const first = await driver.createWithin(input, 2);
      const second = await driver.createWithin({ ...input, project: 'second' }, 2);
      expect(first).not.toBeNull();
      expect(second).not.toBeNull();
      expect(await driver.createWithin(input, 2)).toBeNull();
      await driver.claim('first', first ?? '', 'REJECTED', at(1000));
      expect(await driver.createWithin(input, 2)).not.toBeNull();
    });

    it('keeps no more bytes of one agent waiting than allowed, but always one action', async () => {
      const input = { project: 'first' as const, createdAt: T0, expiresAt: at(DAY), effect: 'ä'.repeat(1000) };
      const first = await driver.createWithin(input, 10, 100);
      expect(first).not.toBeNull();
      expect(await driver.createWithin({ ...input, effect: 'x' }, 10, 2000)).toBeNull();
      expect(await driver.createWithin({ ...input, project: 'second' }, 10, 4500)).not.toBeNull();
      expect(await driver.createWithin(input, 10, 4500)).toBeNull();
      expect(await driver.createWithin({ ...input, agent: 'second' }, 10, 4500)).not.toBeNull();
      await driver.claim('first', first ?? '', 'REJECTED', at(1000));
      expect(await driver.createWithin(input, 10, 4500)).not.toBeNull();
    });

    it('lets no more bytes in than allowed when many are asked for at once', async () => {
      const input = { project: 'first' as const, createdAt: T0, expiresAt: at(DAY), effect: 'x'.repeat(1000) };
      const created = await Promise.all(Array.from({ length: 6 }, () => driver.createWithin(input, 10, 3500)));
      expect(created.filter((id) => id !== null)).toHaveLength(3);
    });

    it('does not count an action that expired, even before a sweep noticed', async () => {
      await driver.createWithin({ project: 'first', createdAt: T0, expiresAt: at(DAY) }, 1);
      const later = { project: 'first' as const, createdAt: at(DAY), expiresAt: at(2 * DAY) };
      expect(await driver.createWithin(later, 1)).not.toBeNull();
      expect(await driver.createWithin(later, 1)).toBeNull();
    });

    it('lets no more than allowed in when many are asked for at once', async () => {
      const input = { project: 'first' as const, createdAt: T0, expiresAt: at(DAY) };
      const created = await Promise.all(Array.from({ length: 256 }, () => driver.createWithin(input, 128)));
      expect(created.filter((id) => id !== null)).toHaveLength(128);
      expect(await driver.listOpen('first')).toHaveLength(128);
    });

    it('ends only approved actions nobody settled in time, and says why', async () => {
      const [stuck, recent, open, applied] = await Promise.all([pending(), pending(), pending(), pending()]);
      await driver.claim('first', stuck, 'APPROVED', at(1000));
      await driver.claim('first', applied, 'APPROVED', at(1000));
      await driver.applyAndSave('first', applied);
      await driver.claim('first', recent, 'APPROVED', at(5000));
      expect(await driver.failUnsettled(at(1000), 'Nobody knows.')).toEqual([stuck]);
      expect(await driver.failUnsettled(at(1000), 'Nobody knows.')).toEqual([]);
      const states = await Promise.all([stuck, recent, open, applied].map((id) => driver.stateOf('first', id)));
      expect(states).toEqual(['FAILED', 'APPROVED', 'PENDING', 'APPLIED']);
    });

    it('ends an unsettled action once when two sweeps run together', async () => {
      const id = await pending();
      await driver.claim('first', id, 'APPROVED', at(1000));
      const ended = await Promise.all([driver.failUnsettled(at(2000), 'Nobody knows.'), driver.failUnsettled(at(2000), 'Nobody knows.')]);
      expect(ended.flat()).toEqual([id]);
    });
  });
}
