/**
 * @file Behaviour every `NotificationRepository` adapter must show, run against the in-memory fake here
 * and against the Prisma adapter in `packages/infrastructure`, through a driver that speaks only
 * strings and dates.
 */

/** One of the two people a driver prepares. */
export type NotificationContractUser = 'alice' | 'bob';

/** A notice the contract asks a driver to store. */
export interface NotificationInput {
  /** Its id, a UUID. */
  readonly id: string;
  /** The person told. */
  readonly user: NotificationContractUser;
  /** When it was created. */
  readonly createdAt: Date;
}

/** A page the contract asks for. */
export interface NotificationPage {
  /** Only unread notices. */
  readonly unreadOnly: boolean;
  /** Page size. */
  readonly limit: number;
  /** The last notice of the previous page. */
  readonly after?: { readonly createdAt: Date; readonly id: string };
}

/** Drives one adapter instance on behalf of the contract. */
export interface NotificationContractDriver {
  /**
   * Builds unread `MENTIONED` notices about a prepared project and calls `saveMany` once.
   *
   * @param inputs - The notices.
   * @returns Resolves once stored.
   */
  saveMany(inputs: readonly NotificationInput[]): Promise<void>;
  /**
   * Calls `listForUser`.
   *
   * @param user - The person.
   * @param options - Unread only, page size, and the notice to continue after.
   * @returns The ids in the order returned.
   */
  list(user: NotificationContractUser, options: NotificationPage): Promise<string[]>;
  /**
   * Calls `countUnread`.
   *
   * @param user - The person.
   * @returns The count.
   */
  countUnread(user: NotificationContractUser): Promise<number>;
  /**
   * Calls `markRead`.
   *
   * @param user - The person reading.
   * @param ids - The notices.
   * @param at - When.
   * @returns How many changed.
   */
  markRead(user: NotificationContractUser, ids: readonly string[], at: Date): Promise<number>;
  /**
   * Calls `markAllRead`.
   *
   * @param user - The person reading.
   * @param at - When.
   * @returns How many changed.
   */
  markAllRead(user: NotificationContractUser, at: Date): Promise<number>;
}

const T0 = new Date('2026-12-01T10:00:00Z');
const at = (ms: number): Date => new Date(T0.getTime() + ms);
const id = (n: number): string => `550e8400-e29b-41d4-a716-4466554400${String(n).padStart(2, '0')}`;

/**
 * Registers the contract's tests.
 *
 * @param makeDriver - Builds a driver over an empty store; called before every test.
 */
export function describeNotificationRepositoryContract(makeDriver: () => Promise<NotificationContractDriver>): void {
  describe('NotificationRepository contract', () => {
    let driver: NotificationContractDriver;

    beforeEach(async () => {
      driver = await makeDriver();
      await driver.saveMany([
        { id: id(1), user: 'alice', createdAt: at(0) },
        { id: id(2), user: 'alice', createdAt: at(1000) },
        { id: id(3), user: 'alice', createdAt: at(1000) },
        { id: id(4), user: 'alice', createdAt: at(2000) },
        { id: id(5), user: 'bob', createdAt: at(3000) },
      ]);
    });

    it('lists one person’s notices newest first, ties by id', async () => {
      expect(await driver.list('alice', { unreadOnly: false, limit: 10 })).toEqual([id(4), id(3), id(2), id(1)]);
      expect(await driver.list('bob', { unreadOnly: false, limit: 10 })).toEqual([id(5)]);
    });

    it('pages after a cursor', async () => {
      expect(await driver.list('alice', { unreadOnly: false, limit: 2 })).toEqual([id(4), id(3)]);
      expect(
        await driver.list('alice', { unreadOnly: false, limit: 2, after: { createdAt: at(1000), id: id(3) } }),
      ).toEqual([id(2), id(1)]);
    });

    it('counts and marks unread notices, only the reader’s own', async () => {
      expect(await driver.countUnread('alice')).toBe(4);
      expect(await driver.markRead('alice', [id(1), id(5)], at(5000))).toBe(1);
      expect(await driver.markRead('alice', [id(1)], at(6000))).toBe(0);
      expect(await driver.countUnread('alice')).toBe(3);
      expect(await driver.countUnread('bob')).toBe(1);
      expect(await driver.list('alice', { unreadOnly: true, limit: 10 })).toEqual([id(4), id(3), id(2)]);
    });

    it('marks all of one person’s notices read', async () => {
      expect(await driver.markAllRead('alice', at(5000))).toBe(4);
      expect(await driver.countUnread('alice')).toBe(0);
      expect(await driver.countUnread('bob')).toBe(1);
    });
  });
}
