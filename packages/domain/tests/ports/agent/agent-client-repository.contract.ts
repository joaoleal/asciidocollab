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
  });
}
