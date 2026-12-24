/**
 * @file Behaviour every `AgentClientRepository` adapter must show, run against the in-memory fake here
 * and against the Prisma adapter in `packages/infrastructure`, through a driver that speaks only
 * strings and dates.
 */

/** A stored client as the contract inspects it. */
export interface ClientSnapshot {
  readonly id: string;
  readonly clientId: string;
  readonly name: string;
  readonly state: string;
  readonly redirectUris: readonly string[];
  readonly grantTypes: readonly string[];
  readonly secretHash: string | null;
  readonly createdVia: string;
  readonly createdAt: Date;
}

/** The fields of a client the contract registers. */
export interface ClientRegistration {
  /** Public identifier. */
  readonly clientId: string;
  /** Display name. */
  readonly name: string;
  /** Secret hash, or null for a public client. */
  readonly secretHash: string | null;
  /** Registration time. */
  readonly createdAt: Date;
}

/** Everything an ID page adds to a stored client. */
export interface PageSnapshot {
  readonly state: string;
  readonly createdVia: string;
  readonly redirectUris: readonly string[];
  readonly requestedBy: string | null;
  readonly reviewedAt: Date | null;
  readonly fetchedAt: Date | null;
  readonly fetchTriedAt: Date | null;
  readonly changedSinceReview: boolean;
}

/** One request the contract makes for a program with an ID page. */
export interface ClientRequestInput {
  /** The page's address. */
  readonly address: string;
  /** Who asks. */
  readonly user: 'alice' | 'bob';
}

/** Drives one adapter instance on behalf of the contract. */
export interface AgentClientContractDriver {
  /**
   * Builds a pending client created by an administrator, with the redirect URIs
   * `https://agent.example.com/callback` and `http://127.0.0.1/cb` and the grant types
   * `authorization_code` and `refresh_token`, and calls `save`.
   *
   * @param input - Its public id, name, secret hash and registration time.
   * @returns The client's internal id.
   */
  register(input: ClientRegistration): Promise<string>;
  /**
   * Loads the client, approves it through the entity and calls `save`.
   *
   * @param id - The internal id.
   * @param at - When.
   * @returns Resolves once saved.
   */
  approve(id: string, at: Date): Promise<void>;
  /**
   * Calls `change` once per name, all at the same time.
   *
   * @param id - The internal id.
   * @param changes - `approve` (refused for a client that is not pending), or `remove`.
   * @param at - When.
   * @returns For each, `changed`, `missing` or `refused`.
   */
  changeAtomically(id: string, changes: ReadonlyArray<'approve' | 'remove'>, at: Date): Promise<string[]>;
  /**
   * Calls `findById`.
   *
   * @param id - The internal id.
   * @returns The snapshot, or null.
   */
  findById(id: string): Promise<ClientSnapshot | null>;
  /**
   * Calls `findByClientId`.
   *
   * @param clientId - The public id.
   * @returns The snapshot, or null.
   */
  findByClientId(clientId: string): Promise<ClientSnapshot | null>;
  /**
   * Calls `listAll`.
   *
   * @returns The public ids in the order returned.
   */
  listAll(): Promise<string[]>;
  /**
   * Calls `add` once per name with a preconfigured, approved client under the given address, all at the same time.
   *
   * @param address - The ID page's address.
   * @param names - The display name of each.
   * @returns What each call answered.
   */
  addPreconfigured(address: string, names: readonly string[]): Promise<boolean[]>;
  /**
   * Calls `addRequest` once per request, all at the same time, each with a pending client that was never reviewed.
   *
   * @param requests - The addresses and who asks for each.
   * @param limits - How many requests may wait.
   * @param limits.perUser - Of one person.
   * @param limits.inInstance - Of everybody.
   * @returns What each call answered.
   */
  request(requests: readonly ClientRequestInput[], limits: { perUser: number; inInstance: number }): Promise<string[]>;
  /**
   * Through `change`, reviews the client's page with one return address, approves it, claims a read and stores an
   * automatic read with another name.
   *
   * @param address - The ID page's address.
   * @param times - The two moments.
   * @param times.reviewed - When it is reviewed and approved.
   * @param times.readAgain - When it is read again, more than 24 hours later.
   * @returns Resolves once stored.
   */
  readTwice(address: string, times: { reviewed: Date; readAgain: Date }): Promise<void>;
  /**
   * Calls `findByClientId` for a client with an ID page.
   *
   * @param address - The ID page's address.
   * @returns The snapshot, or null.
   */
  findPage(address: string): Promise<PageSnapshot | null>;
}

const T0 = new Date('2026-12-01T10:00:00Z');

/**
 * Registers the contract's tests.
 *
 * @param makeDriver - Builds a driver over an empty store; called before every test.
 */
export function describeAgentClientRepositoryContract(makeDriver: () => Promise<AgentClientContractDriver>): void {
  describe('AgentClientRepository contract', () => {
    let driver: AgentClientContractDriver;

    beforeEach(async () => {
      driver = await makeDriver();
    });

    it('round-trips every field', async () => {
      const id = await driver.register({ clientId: 'writer-agent', name: 'Writer', secretHash: 'f'.repeat(64), createdAt: T0 });
      expect(await driver.findById(id)).toEqual({
        id,
        clientId: 'writer-agent',
        name: 'Writer',
        state: 'PENDING',
        redirectUris: ['https://agent.example.com/callback', 'http://127.0.0.1/cb'],
        grantTypes: ['authorization_code', 'refresh_token'],
        secretHash: 'f'.repeat(64),
        createdVia: 'ADMIN',
        createdAt: T0,
      });
    });

    it('finds a client by its public id and stores a state change', async () => {
      const id = await driver.register({ clientId: 'reader-agent', name: 'Reader', secretHash: null, createdAt: T0 });
      await driver.approve(id, new Date(T0.getTime() + 1000));
      const found = await driver.findByClientId('reader-agent');
      expect(found?.id).toBe(id);
      expect(found?.state).toBe('APPROVED');
      expect(found?.secretHash).toBeNull();
    });

    it('never brings a removed client back with an approval made at the same time', async () => {
      const id = await driver.register({ clientId: 'raced-agent', name: 'Raced', secretHash: null, createdAt: T0 });
      const [approved, removed] = await driver.changeAtomically(id, ['approve', 'remove'], new Date(T0.getTime() + 1000));
      expect(['changed', 'refused']).toContain(approved);
      expect(removed).toBe('changed');
      expect(await driver.findById(id)).toMatchObject({ state: 'REMOVED' });
      expect(await driver.changeAtomically(id, ['approve'], new Date(T0.getTime() + 2000))).toEqual(['refused']);
      expect(await driver.findById(id)).toMatchObject({ state: 'REMOVED' });
    });

    it('changes no unknown client', async () => {
      expect(await driver.changeAtomically('550e8400-e29b-41d4-a716-446655449999', ['approve'], T0)).toEqual(['missing']);
    });

    it('answers null for unknown clients', async () => {
      expect(await driver.findById('550e8400-e29b-41d4-a716-446655449999')).toBeNull();
      expect(await driver.findByClientId('nobody-agent')).toBeNull();
    });

    it('lists every client, newest first', async () => {
      await driver.register({ clientId: 'older-agent', name: 'Older', secretHash: null, createdAt: T0 });
      await driver.register({ clientId: 'newer-agent', name: 'Newer', secretHash: null, createdAt: new Date(T0.getTime() + 1000) });
      expect(await driver.listAll()).toEqual(['newer-agent', 'older-agent']);
    });

    const PAGE = 'https://agent.example.com/id.json';
    const ROOM = { perUser: 5, inInstance: 100 };

    it('adds a client once when servers start together, and never replaces it', async () => {
      const added = await driver.addPreconfigured(PAGE, ['One', 'Two', 'Three', 'Four']);
      expect(added.filter(Boolean)).toHaveLength(1);
      const before = await driver.findByClientId(PAGE);
      expect(await driver.addPreconfigured(PAGE, ['Five'])).toEqual([false]);
      expect(await driver.findByClientId(PAGE)).toEqual(before);
      expect(await driver.listAll()).toEqual([PAGE]);
    });

    it('stores a request once, whoever asks at the same time', async () => {
      const answers = await driver.request(
        [
          { address: PAGE, user: 'alice' },
          { address: PAGE, user: 'bob' },
          { address: PAGE, user: 'alice' },
        ],
        ROOM,
      );
      expect(answers.toSorted((a, b) => a.localeCompare(b))).toEqual(['added', 'exists', 'exists']);
      expect(await driver.findPage(PAGE)).toMatchObject({
        state: 'PENDING',
        createdVia: 'METADATA_DOCUMENT',
        redirectUris: [],
        reviewedAt: null,
        fetchedAt: null,
        fetchTriedAt: null,
        changedSinceReview: false,
      });
    });

    it('never passes the limit of one person with requests made at the same time', async () => {
      const own = Array.from({ length: 8 }, (_, index): ClientRequestInput => ({ address: `${PAGE}/${index}`, user: 'alice' }));
      const answers = await driver.request(own, { perUser: 3, inInstance: 100 });
      expect(answers.filter((answer) => answer === 'added')).toHaveLength(3);
      expect(answers.filter((answer) => answer === 'limit')).toHaveLength(5);
      expect(await driver.request([{ address: `${PAGE}/bob`, user: 'bob' }], { perUser: 3, inInstance: 100 })).toEqual(['added']);
    });

    it('never passes the limit of the instance with requests made at the same time', async () => {
      const mixed = Array.from({ length: 8 }, (_, index): ClientRequestInput => ({ address: `${PAGE}/${index}`, user: index % 2 === 0 ? 'alice' : 'bob' }));
      const answers = await driver.request(mixed, { perUser: 100, inInstance: 3 });
      expect(answers.filter((answer) => answer === 'added')).toHaveLength(3);
      const known = mixed.find((_, index) => answers[index] === 'added');
      if (known === undefined) throw new Error('nothing was added');
      expect(await driver.request([known], { perUser: 100, inInstance: 3 })).toEqual(['exists']);
    });

    it('counts only requests that wait: not a client added by hand, nor a decided request', async () => {
      await driver.register({ clientId: 'manual-agent', name: 'Manual', secretHash: null, createdAt: T0 });
      const limits = { perUser: 1, inInstance: 1 };
      expect(await driver.request([{ address: PAGE, user: 'alice' }], limits)).toEqual(['added']);
      expect(await driver.request([{ address: `${PAGE}/2`, user: 'bob' }], limits)).toEqual(['limit']);
      await driver.readTwice(PAGE, { reviewed: T0, readAgain: new Date(T0.getTime() + 90_000_000) });
      expect(await driver.request([{ address: `${PAGE}/2`, user: 'bob' }], limits)).toEqual(['added']);
    });

    it('round-trips who asked, the reads of the page and the flag', async () => {
      const readAgain = new Date(T0.getTime() + 90_000_000);
      await driver.request([{ address: PAGE, user: 'alice' }], ROOM);
      await driver.readTwice(PAGE, { reviewed: T0, readAgain });
      expect(await driver.findPage(PAGE)).toEqual({
        state: 'APPROVED',
        createdVia: 'METADATA_DOCUMENT',
        redirectUris: ['http://127.0.0.1/cb'],
        requestedBy: 'alice',
        reviewedAt: T0,
        fetchedAt: readAgain,
        fetchTriedAt: readAgain,
        changedSinceReview: true,
      });
    });
  });
}
