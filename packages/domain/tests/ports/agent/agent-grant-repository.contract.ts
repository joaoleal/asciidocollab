/**
 * @file Behaviour every `AgentGrantRepository` adapter must show, run against the in-memory fake here
 * and against the Prisma adapter in `packages/infrastructure`, through a driver that speaks only
 * strings and dates.
 */

/** One of the two users a driver prepares. */
export type GrantContractUser = 'alice' | 'bob';

/** One of the two clients a driver prepares; `main` unless a test names `other`. */
export type GrantContractClient = 'main' | 'other';

/** One of the three projects a driver prepares. */
export type GrantContractProject = 'first' | 'second' | 'third';

/** A stored grant as the contract inspects it. */
export interface GrantSnapshot {
  readonly state: string;
  readonly pauseReason: string | null;
  readonly revokedReason: string | null;
  readonly scopes: readonly string[];
  readonly pathPatterns: readonly string[];
  readonly allowRequestsFromEditors: boolean;
  readonly expiresAt: Date;
  readonly lastUsedAt: Date;
  readonly createdAt: Date;
  readonly quotas: { editsPerDay: number; openSuggestionsPerProject: number; suggestionsPerProposal: number };
  readonly projects: ReadonlyArray<{ project: GrantContractProject; removedReason: string | null }>;
}

/** The grant the contract asks a driver to store. */
export interface GrantIssueInput {
  /** The user who delegates. */
  readonly user: GrantContractUser;
  /** The covered projects, in order. */
  readonly projects: readonly GrantContractProject[];
  /** When consent was given. */
  readonly createdAt: Date;
  /** When the grant expires. */
  readonly expiresAt: Date;
  /** When the grant was last used. */
  readonly lastUsedAt: Date;
  /** The client the grant is for; `main` when absent. */
  readonly client?: GrantContractClient;
}

/** Drives one adapter instance on behalf of the contract. */
export interface AgentGrantContractDriver {
  /**
   * Builds an active grant with scopes `files:read` and `review:write`, the path pattern `docs/**`,
   * editor requests allowed and quotas 10/20/30, and calls `save`.
   *
   * @param input - The user, the projects in order, and the times.
   * @returns The grant id.
   */
  issue(input: GrantIssueInput): Promise<string>;
  /**
   * Loads the grant, applies the named change through the entity and calls `save`.
   *
   * @param id - The grant id.
   * @param change - `pause` (reason USER), `narrow` (keep only the first live project) or `use` (record a use).
   * @param at - When.
   * @returns Resolves once saved.
   */
  change(id: string, change: 'pause' | 'narrow' | 'use', at: Date): Promise<void>;
  /**
   * Calls `change` once per name, all at the same time.
   *
   * @param id - The grant id.
   * @param changes - `pause` (reason USER), `narrow` (keep only the first live project), `restore`
   *   (cover every project it ever had), `scopes` (keep only
   *   `files:read`), `none` (the stored grant itself) or `throw` (a refusal).
   * @param at - When.
   * @returns For each, `changed`, `missing` or `refused`.
   */
  changeAtomically(id: string, changes: ReadonlyArray<'pause' | 'narrow' | 'restore' | 'scopes' | 'none' | 'throw'>, at: Date): Promise<string[]>;
  /**
   * Loads the grant, then calls `revokeAllForUser` for its user (reason `PASSWORD_CHANGED`), then saves
   * the copy loaded before the revocation with the named change applied: a request racing a revocation.
   *
   * @param id - The grant id.
   * @param user - The grant's user.
   * @param change - `use` (record a use), `pause` (reason USER) or `revoke` (reason USER), applied to the stale copy.
   * @param at - When.
   * @returns Resolves once the stale copy was saved.
   */
  saveStaleAfterRevocation(id: string, user: GrantContractUser, change: 'use' | 'pause' | 'revoke', at: Date): Promise<void>;
  /**
   * Loads the grant, then calls `markProjectRemoved` for its user and the project (reason
   * `MEMBER_REMOVED`), then saves the copy loaded before the removal, paused (reason USER): a change
   * racing a member's removal.
   *
   * @param id - The grant id.
   * @param user - The grant's user.
   * @param project - The project the user is removed from.
   * @param at - When.
   * @returns Resolves once the stale copy was saved.
   */
  saveStaleAfterProjectRemoval(id: string, user: GrantContractUser, project: GrantContractProject, at: Date): Promise<void>;
  /**
   * Calls `recordUse`.
   *
   * @param id - The grant id.
   * @param at - When the agent used it.
   * @returns Resolves once recorded.
   */
  recordUse(id: string, at: Date): Promise<void>;
  /**
   * Loads the grant and saves it paused for its quota (reason QUOTA) at the given time.
   *
   * @param id - The grant id.
   * @param at - When the quota ran out.
   * @returns Resolves once saved.
   */
  pauseForQuota(id: string, at: Date): Promise<void>;
  /**
   * Calls `resumeQuotaPausedBefore`.
   *
   * @param before - The start of the current UTC day.
   * @param at - The sweep time.
   * @returns The returned grant ids, sorted.
   */
  resumeQuotaPausedBefore(before: Date, at: Date): Promise<string[]>;
  /**
   * Calls `listForClient`.
   *
   * @param client - The client.
   * @returns The returned grant ids, sorted.
   */
  listForClient(client: GrantContractClient): Promise<string[]>;
  /**
   * Calls `findById`.
   *
   * @param id - The grant id.
   * @returns The snapshot, or null.
   */
  find(id: string): Promise<GrantSnapshot | null>;
  /**
   * Calls `listForUser`.
   *
   * @param user - The user.
   * @returns The grant ids in the order returned.
   */
  listForUser(user: GrantContractUser): Promise<string[]>;
  /**
   * Calls `findActiveForProject`.
   *
   * @param project - The project.
   * @returns The grant ids, sorted.
   */
  findActiveForProject(project: GrantContractProject): Promise<string[]>;
  /**
   * Calls `listLiveForProject`.
   *
   * @param project - The project.
   * @returns The grant ids in the order returned.
   */
  listLiveForProject(project: GrantContractProject): Promise<string[]>;
  /**
   * Calls `revokeAllForUser` with reason `PASSWORD_CHANGED`.
   *
   * @param user - The user.
   * @param at - When.
   * @returns The returned grant ids, sorted.
   */
  revokeAllForUser(user: GrantContractUser, at: Date): Promise<string[]>;
  /**
   * Calls `listForUser` and keeps the grants that are not revoked, as a page shows them.
   *
   * @param user - The user.
   * @returns Each live grant's id and `updatedAt`, in the order returned.
   */
  listLive(user: GrantContractUser): Promise<Array<{ id: string; updatedAt: Date }>>;
  /**
   * Calls `revokeListedForUser` with reason `REVOKE_ALL`.
   *
   * @param user - The user.
   * @param listed - The grants as shown, ids and `updatedAt`.
   * @param at - When.
   * @returns The revoked grant ids, sorted, or null when the store refused because the list was not current.
   */
  revokeListedForUser(user: GrantContractUser, listed: ReadonlyArray<{ id: string; updatedAt: Date }>, at: Date): Promise<string[] | null>;
  /**
   * Calls `markProjectRemoved` with reason `MEMBER_REMOVED`.
   *
   * @param user - The user, or null for the grants of every user.
   * @param project - The project.
   * @param at - When.
   * @returns The returned grant ids, sorted.
   */
  markProjectRemoved(user: GrantContractUser | null, project: GrantContractProject, at: Date): Promise<string[]>;
  /**
   * Calls `expireBefore`.
   *
   * @param at - The sweep time.
   * @returns The returned grant ids, sorted.
   */
  expireBefore(at: Date): Promise<string[]>;
  /**
   * Calls `idleBefore`.
   *
   * @param before - The idle cut-off.
   * @param at - The sweep time.
   * @returns The returned grant ids, sorted.
   */
  idleBefore(before: Date, at: Date): Promise<string[]>;
}

const T0 = new Date('2026-12-01T10:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const at = (ms: number): Date => new Date(T0.getTime() + ms);
const sorted = (ids: string[]): string[] => ids.toSorted((a, b) => a.localeCompare(b));

/**
 * Registers the contract's tests.
 *
 * @param makeDriver - Builds a driver over an empty store; called before every test.
 */
export function describeAgentGrantRepositoryContract(makeDriver: () => Promise<AgentGrantContractDriver>): void {
  describe('AgentGrantRepository contract', () => {
    let driver: AgentGrantContractDriver;

    beforeEach(async () => {
      driver = await makeDriver();
    });

    const issue = (
      user: GrantContractUser,
      projects: readonly GrantContractProject[],
      options: { expiresAt?: Date; lastUsedAt?: Date; createdAt?: Date; client?: GrantContractClient } = {},
    ): Promise<string> =>
      driver.issue({
        user,
        projects,
        ...(options.client === undefined ? {} : { client: options.client }),
        createdAt: options.createdAt ?? T0,
        expiresAt: options.expiresAt ?? at(30 * DAY),
        lastUsedAt: options.lastUsedAt ?? T0,
      });

    it('round-trips every field with its project rows in order', async () => {
      const id = await issue('alice', ['second', 'first']);
      expect(await driver.find(id)).toEqual({
        state: 'ACTIVE',
        pauseReason: null,
        revokedReason: null,
        scopes: ['files:read', 'review:write'],
        pathPatterns: ['docs/**'],
        allowRequestsFromEditors: true,
        expiresAt: at(30 * DAY),
        lastUsedAt: T0,
        createdAt: T0,
        quotas: { editsPerDay: 10, openSuggestionsPerProject: 20, suggestionsPerProposal: 30 },
        projects: [
          { project: 'second', removedReason: null },
          { project: 'first', removedReason: null },
        ],
      });
    });

    it('answers null for an unknown grant', async () => {
      expect(await driver.find('550e8400-e29b-41d4-a716-446655449999')).toBeNull();
    });

    it('stores state changes, narrowed project rows and recorded use', async () => {
      const id = await issue('alice', ['first', 'second']);
      await driver.change(id, 'narrow', at(1000));
      await driver.change(id, 'use', at(2 * 60_000));
      await driver.change(id, 'pause', at(3 * 60_000));
      const grant = await driver.find(id);
      expect(grant?.state).toBe('PAUSED');
      expect(grant?.pauseReason).toBe('USER');
      expect(grant?.lastUsedAt).toEqual(at(2 * 60_000));
      expect(grant?.projects).toEqual([
        { project: 'first', removedReason: null },
        { project: 'second', removedReason: 'USER_REMOVED' },
      ]);
    });

    it('keeps every one of several changes made at the same time, a recorded use and a removed project included', async () => {
      for (let round = 0; round < 5; round += 1) {
        const id = await issue('alice', ['first', 'second', 'third']);
        const [answers] = await Promise.all([
          driver.changeAtomically(id, ['pause', 'scopes', 'narrow'], at(1000)),
          driver.recordUse(id, at(5 * 60_000)),
          driver.markProjectRemoved('alice', 'third', at(1000)),
        ]);
        expect(answers).toEqual(['changed', 'changed', 'changed']);
        const grant = await driver.find(id);
        expect(grant).toMatchObject({ state: 'PAUSED', scopes: ['files:read'], lastUsedAt: at(5 * 60_000) });
        expect(grant?.projects.map(({ removedReason }) => removedReason !== null)).toEqual([false, true, true]);
      }
    });

    it('gives back a project that had left, in its old place', async () => {
      const id = await issue('alice', ['first', 'second']);
      await driver.changeAtomically(id, ['narrow'], at(1000));
      expect(await driver.changeAtomically(id, ['restore'], at(2000))).toEqual(['changed']);
      const stored = await driver.find(id);
      expect(stored?.projects).toEqual([
        { project: 'first', removedReason: null },
        { project: 'second', removedReason: null },
      ]);
    });

    it('revokes a grant whose last projects are removed at the same time', async () => {
      for (let round = 0; round < 5; round += 1) {
        const id = await issue('alice', ['first', 'second']);
        await Promise.all([driver.markProjectRemoved('alice', 'first', at(1000)), driver.markProjectRemoved('alice', 'second', at(1000))]);
        expect(await driver.find(id)).toMatchObject({ state: 'REVOKED', revokedReason: 'NO_PROJECTS' });
      }
    });

    it('stores nothing for a refused change, an unchanged grant or one that does not exist', async () => {
      const id = await issue('alice', ['first']);
      expect(await driver.changeAtomically(id, ['throw', 'none'], at(1000))).toEqual(['refused', 'changed']);
      expect(await driver.find(id)).toMatchObject({ state: 'ACTIVE', scopes: ['files:read', 'review:write'] });
      expect(await driver.changeAtomically('550e8400-e29b-41d4-a716-446655449999', ['pause'], at(1000))).toEqual(['missing']);
    });

    it.each(['use', 'pause'] as const)('never brings a revoked grant back when a stale copy is saved (%s)', async (change) => {
      const id = await issue('alice', ['first']);
      await driver.saveStaleAfterRevocation(id, 'alice', change, at(2 * 60_000));
      expect(await driver.find(id)).toMatchObject({ state: 'REVOKED', revokedReason: 'PASSWORD_CHANGED', pauseReason: null });
    });

    it('never restores a project removed while a stale copy of the grant was held', async () => {
      const id = await issue('alice', ['first', 'second']);
      await driver.saveStaleAfterProjectRemoval(id, 'alice', 'first', at(2 * 60_000));
      expect(await driver.find(id)).toMatchObject({
        projects: [
          { project: 'first', removedReason: 'MEMBER_REMOVED' },
          { project: 'second', removedReason: null },
        ],
      });
    });

    it('records a use without touching the state, and never on a revoked grant or backwards', async () => {
      const paused = await issue('alice', ['first']);
      await driver.change(paused, 'pause', at(1000));
      await driver.recordUse(paused, at(5 * 60_000));
      await driver.recordUse(paused, at(2 * 60_000));
      expect(await driver.find(paused)).toMatchObject({ state: 'PAUSED', lastUsedAt: at(5 * 60_000) });
      const revoked = await issue('bob', ['first']);
      await driver.revokeAllForUser('bob', at(1000));
      await driver.recordUse(revoked, at(5 * 60_000));
      expect(await driver.find(revoked)).toMatchObject({ state: 'REVOKED', lastUsedAt: T0 });
    });

    it('resumes the grants paused for their quota on an earlier day, once, and no other paused grant', async () => {
      const yesterday = await issue('alice', ['first']);
      const byUser = await issue('alice', ['first']);
      const today = await issue('bob', ['first']);
      await driver.pauseForQuota(yesterday, at(2 * 60_000));
      await driver.change(byUser, 'pause', at(2 * 60_000));
      await driver.pauseForQuota(today, at(DAY + 60_000));
      expect(await driver.resumeQuotaPausedBefore(at(DAY), at(DAY + 120_000))).toEqual([yesterday]);
      expect(await driver.find(yesterday)).toMatchObject({ state: 'ACTIVE', pauseReason: null });
      expect(await driver.find(byUser)).toMatchObject({ state: 'PAUSED', pauseReason: 'USER' });
      expect(await driver.find(today)).toMatchObject({ state: 'PAUSED', pauseReason: 'QUOTA' });
      expect(await driver.resumeQuotaPausedBefore(at(DAY), at(DAY + 180_000))).toEqual([]);
    });

    it('resumes a grant paused for its quota on an earlier day though it was narrowed or lost a project after midnight', async () => {
      const narrowed = await issue('alice', ['first', 'second']);
      const shrunk = await issue('bob', ['first', 'second']);
      await driver.pauseForQuota(narrowed, at(DAY - 60_000));
      await driver.pauseForQuota(shrunk, at(DAY - 60_000));
      await driver.change(narrowed, 'narrow', at(DAY + 60_000));
      await driver.markProjectRemoved('bob', 'second', at(DAY + 60_000));
      expect(await driver.find(narrowed)).toMatchObject({ state: 'PAUSED', pauseReason: 'QUOTA' });
      expect(await driver.resumeQuotaPausedBefore(at(DAY), at(DAY + 120_000))).toEqual([narrowed, shrunk].toSorted());
      expect(await driver.find(narrowed)).toMatchObject({ state: 'ACTIVE', pauseReason: null });
      expect(await driver.find(shrunk)).toMatchObject({ state: 'ACTIVE', pauseReason: null });
    });

    it('lists the grants of a client that are not revoked', async () => {
      const live = await issue('alice', ['first']);
      const paused = await issue('alice', ['second']);
      await driver.change(paused, 'pause', at(1000));
      await issue('bob', ['first']);
      await driver.revokeAllForUser('bob', at(1000));
      const other = await issue('alice', ['first'], { client: 'other' });
      expect(await driver.listForClient('main')).toEqual(sorted([live, paused]));
      expect(await driver.listForClient('other')).toEqual([other]);
    });

    it('keeps the first revocation reason when a grant is revoked again', async () => {
      const id = await issue('alice', ['first']);
      await driver.saveStaleAfterRevocation(id, 'alice', 'revoke', at(2 * 60_000));
      expect(await driver.find(id)).toMatchObject({ state: 'REVOKED', revokedReason: 'PASSWORD_CHANGED' });
    });

    it('lists a user’s grants, newest first, revoked ones included', async () => {
      const older = await issue('alice', ['first'], { createdAt: T0 });
      const newer = await issue('alice', ['first'], { createdAt: at(1000) });
      await issue('bob', ['first']);
      await driver.revokeAllForUser('alice', at(2000));
      expect(await driver.listForUser('alice')).toEqual([newer, older]);
    });

    it('finds the active grants still covering a project', async () => {
      const covering = await issue('alice', ['first', 'second']);
      const paused = await issue('bob', ['first']);
      const removed = await issue('bob', ['first', 'third']);
      const third = await issue('alice', ['third']);
      await driver.change(paused, 'pause', at(1000));
      await driver.markProjectRemoved('bob', 'first', at(1000));
      expect(await driver.findActiveForProject('first')).toEqual([covering]);
      expect(await driver.findActiveForProject('third')).toEqual(sorted([removed, third]));
    });

    it('lists the active and paused grants still covering a project, newest first', async () => {
      await issue('alice', ['first', 'second'], { createdAt: T0 });
      const paused = await issue('bob', ['first'], { createdAt: at(1000) });
      const removed = await issue('bob', ['first', 'third'], { createdAt: at(2000) });
      const revoked = await issue('alice', ['first'], { createdAt: at(3000) });
      await driver.change(paused, 'pause', at(4000));
      await driver.markProjectRemoved('bob', 'first', at(4000));
      await driver.saveStaleAfterRevocation(revoked, 'alice', 'use', at(5000));
      expect(await driver.listLiveForProject('first')).toEqual([]);
      const fresh = await issue('alice', ['first'], { createdAt: at(6000) });
      const keptPaused = await issue('bob', ['first'], { createdAt: at(7000) });
      await driver.change(keptPaused, 'pause', at(8000));
      expect(await driver.listLiveForProject('first')).toEqual([keptPaused, fresh]);
      expect(await driver.listLiveForProject('third')).toEqual([removed]);
    });

    it('revokes every live grant of a user once', async () => {
      const first = await issue('alice', ['first']);
      const second = await issue('alice', ['second']);
      const other = await issue('bob', ['first']);
      expect(await driver.revokeAllForUser('alice', at(1000))).toEqual(sorted([first, second]));
      expect(await driver.find(first)).toMatchObject({ revokedReason: 'PASSWORD_CHANGED' });
      expect(await driver.find(other)).toMatchObject({ state: 'ACTIVE' });
      expect(await driver.revokeAllForUser('alice', at(2000))).toEqual([]);
    });

    it('revokes exactly the listed grants when they are every live grant of the user, unchanged', async () => {
      const first = await issue('alice', ['first']);
      const second = await issue('alice', ['second']);
      const other = await issue('bob', ['first']);
      const listed = await driver.listLive('alice');
      expect(await driver.revokeListedForUser('alice', listed, at(1000))).toEqual(sorted([first, second]));
      expect(await driver.find(first)).toMatchObject({ state: 'REVOKED', revokedReason: 'REVOKE_ALL' });
      expect(await driver.find(second)).toMatchObject({ state: 'REVOKED', revokedReason: 'REVOKE_ALL' });
      expect(await driver.find(other)).toMatchObject({ state: 'ACTIVE' });
      expect(await driver.revokeListedForUser('alice', [], at(2000))).toEqual([]);
    });

    it('revokes a listed grant its agent used after it was listed: a use is no change', async () => {
      const used = await issue('alice', ['first']);
      const listed = await driver.listLive('alice');
      await driver.recordUse(used, at(5 * 60_000));
      expect(await driver.revokeListedForUser('alice', listed, at(6 * 60_000))).toEqual([used]);
    });

    it('refuses and revokes nothing when a listed grant changed after it was listed', async () => {
      const first = await issue('alice', ['first']);
      const second = await issue('alice', ['second']);
      const listed = await driver.listLive('alice');
      await driver.change(second, 'pause', at(1000));
      expect(await driver.revokeListedForUser('alice', listed, at(2000))).toBeNull();
      expect(await driver.find(first)).toMatchObject({ state: 'ACTIVE' });
      expect(await driver.find(second)).toMatchObject({ state: 'PAUSED' });
    });

    it('refuses and revokes nothing when a live grant is missing from the list', async () => {
      const first = await issue('alice', ['first']);
      const listed = await driver.listLive('alice');
      const later = await issue('alice', ['second'], { createdAt: at(1000) });
      expect(await driver.revokeListedForUser('alice', listed, at(2000))).toBeNull();
      expect(await driver.find(first)).toMatchObject({ state: 'ACTIVE' });
      expect(await driver.find(later)).toMatchObject({ state: 'ACTIVE' });
    });

    it('refuses a list naming another user’s grant, a revoked grant or one grant twice', async () => {
      const mine = await issue('alice', ['first']);
      const theirs = await issue('bob', ['first']);
      const [shown] = await driver.listLive('alice');
      const [bobs] = await driver.listLive('bob');
      if (shown === undefined || bobs === undefined) throw new Error('expected listed grants');
      expect(await driver.revokeListedForUser('alice', [shown, bobs], at(1000))).toBeNull();
      expect(await driver.revokeListedForUser('alice', [shown, shown], at(1000))).toBeNull();
      expect(await driver.find(mine)).toMatchObject({ state: 'ACTIVE' });
      expect(await driver.find(theirs)).toMatchObject({ state: 'ACTIVE' });
      await driver.revokeAllForUser('bob', at(1000));
      expect(await driver.revokeListedForUser('alice', [shown, { id: theirs, updatedAt: at(1000) }], at(2000))).toBeNull();
      expect(await driver.find(mine)).toMatchObject({ state: 'ACTIVE' });
    });

    it('revokes all of the list or none of it when a listed grant changes at the same moment', async () => {
      for (let round = 0; round < 5; round += 1) {
        const grants = [await issue('alice', ['first']), await issue('alice', ['second']), await issue('alice', ['third'])];
        const listed = await driver.listLive('alice');
        const racing = grants[round % grants.length] ?? grants[0];
        if (racing === undefined) throw new Error('expected a grant');
        const [outcome] = await Promise.all([
          driver.revokeListedForUser('alice', listed, at(1000 + round)),
          // A pause that loads the grant after the revocation is refused by the entity: also a valid order.
          driver.change(racing, 'pause', at(1000 + round)).catch(() => undefined),
        ]);
        const snapshots = await Promise.all(grants.map((id) => driver.find(id)));
        const states = snapshots.map((snapshot) => snapshot?.state);
        if (outcome === null) {
          expect(states).not.toContain('REVOKED');
          expect(await driver.find(racing)).toMatchObject({ state: 'PAUSED' });
        } else {
          expect(outcome).toEqual(sorted(grants));
          expect(states).toEqual(['REVOKED', 'REVOKED', 'REVOKED']);
        }
        await driver.revokeAllForUser('alice', at(5000 + round));
      }
    });

    it('removes a project from a user’s grants and revokes a grant left without one', async () => {
      const both = await issue('alice', ['first', 'second']);
      const only = await issue('alice', ['first']);
      const unrelated = await issue('alice', ['second']);
      const otherUser = await issue('bob', ['first']);
      expect(await driver.markProjectRemoved('alice', 'first', at(1000))).toEqual(sorted([both, only]));
      expect(await driver.find(both)).toMatchObject({
        projects: [
          { project: 'first', removedReason: 'MEMBER_REMOVED' },
          { project: 'second', removedReason: null },
        ],
      });
      expect(await driver.find(only)).toMatchObject({ state: 'REVOKED' });
      expect(await driver.find(only)).toMatchObject({ revokedReason: 'NO_PROJECTS' });
      expect(await driver.find(unrelated)).toMatchObject({ projects: [{ project: 'second', removedReason: null }] });
      expect(await driver.find(otherUser)).toMatchObject({ state: 'ACTIVE' });
    });

    it('removes a project from the grants of every user', async () => {
      const both = await issue('alice', ['first', 'second']);
      const otherUser = await issue('bob', ['first']);
      await issue('bob', ['second']);
      expect(await driver.markProjectRemoved(null, 'first', at(1000))).toEqual(sorted([both, otherUser]));
      expect(await driver.find(both)).toMatchObject({ state: 'ACTIVE' });
      expect(await driver.find(otherUser)).toMatchObject({ state: 'REVOKED', revokedReason: 'NO_PROJECTS' });
      expect(await driver.markProjectRemoved(null, 'first', at(2000))).toEqual([]);
    });

    it('expires grants at or past their expiry, once', async () => {
      const due = await issue('alice', ['first'], { expiresAt: at(DAY) });
      await issue('alice', ['first'], { expiresAt: at(2 * DAY) });
      expect(await driver.expireBefore(at(DAY))).toEqual([due]);
      expect(await driver.find(due)).toMatchObject({ revokedReason: 'EXPIRED' });
      expect(await driver.expireBefore(at(DAY))).toEqual([]);
    });

    it('revokes grants idle since before the cut-off, once', async () => {
      const idle = await issue('alice', ['first'], { lastUsedAt: T0 });
      await issue('alice', ['first'], { lastUsedAt: at(10 * DAY) });
      expect(await driver.idleBefore(at(5 * DAY), at(6 * DAY))).toEqual([idle]);
      expect(await driver.find(idle)).toMatchObject({ revokedReason: 'IDLE' });
      expect(await driver.idleBefore(at(5 * DAY), at(6 * DAY))).toEqual([]);
    });
  });
}
