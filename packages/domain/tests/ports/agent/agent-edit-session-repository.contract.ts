/**
 * @file Behaviour every `AgentEditSessionRepository` adapter must show, run against the in-memory fake
 * here and against the Prisma adapter in `packages/infrastructure`, through a driver that speaks only
 * strings, numbers and dates.
 */

/** One of the two grants a driver prepares; they have different users and one client. */
export type SessionGrant = 'first' | 'second';

/** One of the two projects a driver prepares. */
export type SessionProject = 'first' | 'second';

/** One of the files the sessions name. */
export type SessionFile = 'a' | 'b';

/** Which sessions a test closes together. */
export type SessionSelector =
  | { readonly kind: 'grant'; readonly grant: SessionGrant }
  | { readonly kind: 'user'; readonly grant: SessionGrant }
  | { readonly kind: 'project'; readonly project: SessionProject }
  | { readonly kind: 'member'; readonly grant: SessionGrant; readonly project: SessionProject }
  | { readonly kind: 'grantInProject'; readonly grant: SessionGrant; readonly project: SessionProject }
  | { readonly kind: 'client' }
  | { readonly kind: 'all' };

/** A session as the contract sees it. */
export interface SessionSnapshot {
  /** Its id. */
  readonly id: string;
  /** Its files' last seen versions; null for one never seen. */
  readonly lastSeen: Readonly<Record<SessionFile, number | null>>;
  /** What the agent does. */
  readonly activity: string;
  /** When it ends without another request. */
  readonly expiresAt: Date;
}

/** Drives one adapter on behalf of the contract. */
export interface AgentEditSessionContractDriver {
  // Calls `create` with a new session over both files, the first seen at version 100; null when refused.
  open(grant: SessionGrant, project: SessionProject, at: Date, openLimit?: number): Promise<string | null>;
  // Calls `findOpen`.
  find(grant: SessionGrant, id: string, now: Date): Promise<SessionSnapshot | null>;
  // Calls `listOpen`, giving the ids in the order returned.
  listOpen(project: SessionProject, now: Date): Promise<string[]>;
  // Calls `renewOpen`, giving the ids in the order returned.
  renew(grant: SessionGrant, now: Date): Promise<SessionSnapshot[]>;
  // Calls `changeActivity`.
  changeActivity(grant: SessionGrant, id: string, activity: 'READING' | 'PROPOSING', now: Date): Promise<SessionSnapshot | null>;
  // Calls `markSeen`.
  markSeen(grant: SessionGrant, file: SessionFile, version: number, now: Date): Promise<void>;
  // Calls `close`; true when it was open.
  close(grant: SessionGrant, id: string, now: Date): Promise<boolean>;
  // Calls `closeAll`, giving the ids closed.
  closeAll(selector: SessionSelector, now: Date): Promise<string[]>;
  // Calls `deleteEnded`.
  deleteEnded(now: Date): Promise<number>;
}

const T0 = new Date('2026-12-01T10:00:00Z');
const at = (minutes: number): Date => new Date(T0.getTime() + minutes * 60_000);

/**
 * Registers the contract's tests.
 *
 * @param makeDriver - Builds a driver over an empty store; called before every test.
 */
export function describeAgentEditSessionRepositoryContract(makeDriver: () => Promise<AgentEditSessionContractDriver>): void {
  describe('AgentEditSessionRepository contract', () => {
    let driver: AgentEditSessionContractDriver;

    beforeEach(async () => {
      driver = await makeDriver();
    });

    const opened = async (...parameters: Parameters<AgentEditSessionContractDriver['open']>): Promise<string> => {
      const id = await driver.open(...parameters);
      if (id === null) throw new Error('The session was refused');
      return id;
    };

    it('gives an agent its own open session back, and nobody else', async () => {
      const id = await opened('first', 'first', T0);
      expect(await driver.find('first', id, at(1))).toEqual({
        id,
        lastSeen: { a: 100, b: null },
        activity: 'EDITING',
        expiresAt: at(10),
      });
      expect(await driver.find('second', id, at(1))).toBeNull();
      expect(await driver.find('first', id, at(10))).toBeNull();
    });

    it('holds an agent to the limit of open sessions, counting only its own open ones', async () => {
      await opened('first', 'first', T0, 2);
      const second = await opened('first', 'second', T0, 2);
      expect(await driver.open('first', 'first', at(1), 2)).toBeNull();
      expect(await driver.open('second', 'first', at(1), 2)).not.toBeNull();
      await driver.close('first', second, at(1));
      expect(await driver.open('first', 'first', at(1), 2)).not.toBeNull();
      expect(await driver.open('first', 'first', at(10), 2)).not.toBeNull();
    });

    it('lets only as many through as the limit allows when they come at once', async () => {
      const ids = await Promise.all(Array.from({ length: 96 }, async () => driver.open('first', 'first', T0, 48)));
      expect(ids.filter((id) => id !== null)).toHaveLength(48);
    });

    it('renews every open session of an agent and lists them oldest first, bringing back none that ended', async () => {
      const older = await opened('first', 'first', T0);
      const newer = await opened('first', 'second', at(1));
      const closed = await opened('first', 'first', at(1));
      await driver.close('first', closed, at(2));
      await opened('second', 'first', at(1));
      const renewed = await driver.renew('first', at(9));
      expect(renewed.map(({ id, expiresAt }) => [id, expiresAt])).toEqual([[older, at(19)], [newer, at(19)]]);
      expect(await driver.renew('first', at(19))).toEqual([]);
      expect(await driver.find('first', older, at(18))).toMatchObject({ expiresAt: at(19) });
    });

    it('lists the open sessions in a project, of every agent, newest first', async () => {
      const older = await opened('first', 'first', T0);
      const closed = await opened('first', 'first', at(1));
      await opened('first', 'second', at(2));
      const newer = await opened('second', 'first', at(3));
      await driver.close('first', closed, at(4));
      expect(await driver.listOpen('first', at(4))).toEqual([newer, older]);
      expect(await driver.listOpen('first', at(10))).toEqual([newer]);
    });

    it('never shortens a session when an earlier request is renewed late', async () => {
      await opened('first', 'first', at(5));
      const [session] = await driver.renew('first', at(1));
      expect(session.expiresAt).toEqual(at(15));
    });

    it('changes what an agent does in its own open session', async () => {
      const id = await opened('first', 'first', T0);
      expect(await driver.changeActivity('first', id, 'PROPOSING', at(1))).toMatchObject({ id, activity: 'PROPOSING' });
      expect(await driver.changeActivity('second', id, 'READING', at(1))).toBeNull();
      expect(await driver.changeActivity('first', id, 'READING', at(10))).toBeNull();
      expect(await driver.find('first', id, at(1))).toMatchObject({ activity: 'PROPOSING' });
    });

    it('notes the version an agent saw in each of its open sessions, only forward', async () => {
      const id = await opened('first', 'first', T0);
      const other = await opened('first', 'first', T0);
      const foreign = await opened('second', 'first', T0);
      await driver.markSeen('first', 'a', 150, at(1));
      await driver.markSeen('first', 'a', 120, at(1));
      await driver.markSeen('first', 'b', 90, at(1));
      expect(await driver.find('first', id, at(1))).toMatchObject({ lastSeen: { a: 150, b: 90 } });
      expect(await driver.find('first', other, at(1))).toMatchObject({ lastSeen: { a: 150, b: 90 } });
      expect(await driver.find('second', foreign, at(1))).toMatchObject({ lastSeen: { a: 100, b: null } });
    });

    it('loses no version when two files are seen at once', async () => {
      const id = await opened('first', 'first', T0);
      await Promise.all([
        driver.markSeen('first', 'a', 201, at(1)),
        driver.markSeen('first', 'b', 202, at(1)),
        driver.changeActivity('first', id, 'READING', at(1)),
        driver.renew('first', at(2)),
      ]);
      expect(await driver.find('first', id, at(1))).toEqual({ id, lastSeen: { a: 201, b: 202 }, activity: 'READING', expiresAt: at(12) });
    });

    it('closes an own open session once', async () => {
      const id = await opened('first', 'first', T0);
      expect(await driver.close('second', id, at(1))).toBe(false);
      const closed = await Promise.all([driver.close('first', id, at(1)), driver.close('first', id, at(1))]);
      expect(closed.toSorted()).toEqual([false, true]);
      expect(await driver.find('first', id, at(1))).toBeNull();
    });

    it.each<[SessionSelector, string[]]>([
      [{ kind: 'grant', grant: 'first' }, ['1in1', '1in2']],
      [{ kind: 'user', grant: 'second' }, ['2in1']],
      [{ kind: 'project', project: 'first' }, ['1in1', '2in1']],
      [{ kind: 'member', grant: 'first', project: 'second' }, ['1in2']],
      [{ kind: 'grantInProject', grant: 'first', project: 'first' }, ['1in1']],
      [{ kind: 'client' }, ['1in1', '1in2', '2in1']],
      [{ kind: 'all' }, ['1in1', '1in2', '2in1']],
    ])('closes together exactly the sessions of %j', async (selector, expected) => {
      const names = new Map([
        [await opened('first', 'first', T0), '1in1'],
        [await opened('first', 'second', T0), '1in2'],
        [await opened('second', 'first', T0), '2in1'],
      ]);
      const closed = await driver.closeAll(selector, at(1));
      expect(closed.map((id) => names.get(id)).toSorted()).toEqual(expected);
      expect(await driver.closeAll(selector, at(1))).toEqual([]);
    });

    it('deletes the sessions that ended, however they did', async () => {
      const closed = await opened('first', 'first', T0);
      await opened('first', 'first', T0);
      const open = await opened('first', 'first', at(5));
      await driver.close('first', closed, at(6));
      expect(await driver.deleteEnded(at(10))).toBe(2);
      expect(await driver.find('first', open, at(10))).toMatchObject({ id: open });
    });
  });
}
