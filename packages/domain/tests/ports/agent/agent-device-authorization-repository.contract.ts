/**
 * @file Behaviour every `AgentDeviceAuthorizationRepository` adapter must show, run against the
 * in-memory fake here and against the Prisma adapter in `packages/infrastructure`.
 */
import { randomUUID } from 'node:crypto';
import type { DevicePollPacing } from '../../../src/ports/agent/agent-device-authorization.repository';
import type { AgentCredentialFixtures, ContractIds, ContractSubject, DeviceShape } from './agent-credential-contract-fixtures';

/** The repository as the contract drives it, over the adapter's id classes. */
export interface DeviceRepositoryShape<I extends ContractIds> {
  save(authorization: DeviceShape<I>): Promise<void>;
  findById(id: string): Promise<DeviceShape<I> | null>;
  findByDeviceCodeHash(deviceCodeHash: string): Promise<DeviceShape<I> | null>;
  findByUserCodeHash(userCodeHash: string): Promise<DeviceShape<I> | null>;
  approveOnce(id: string, grantId: I['grant'], at: Date): Promise<boolean>;
  deny(id: string, at: Date): Promise<boolean>;
  recordPoll(id: string, at: Date): Promise<DevicePollPacing>;
  consumeApproved(id: string): Promise<boolean>;
  expireBefore(at: Date): Promise<number>;
}

const NOW = new Date('2026-12-20T12:00:00.000Z');
const EXPIRY = new Date('2026-12-20T12:10:00.000Z');

/**
 * Builds a pending request.
 *
 * @param fixtures - The seeded rows it references.
 * @param change - Fields to set.
 * @returns The record.
 */
function request<I extends ContractIds>(
  fixtures: AgentCredentialFixtures<I>,
  change: Partial<DeviceShape<I>> = {},
): DeviceShape<I> {
  return {
    id: randomUUID(),
    deviceCodeHash: randomUUID(),
    userCodeHash: randomUUID(),
    agentClientId: fixtures.clientId,
    requested: {
      scopes: ['files:read'],
      projectIds: [fixtures.projectId],
      pathPatterns: [],
      expiresInSeconds: 86_400,
      resource: 'AGENT_API',
    },
    state: 'PENDING',
    approvedGrantId: null,
    expiresAt: EXPIRY,
    lastPolledAt: null,
    interval: 5,
    ...change,
  };
}

/**
 * Registers the contract's tests.
 *
 * @param makeSubject - Builds the adapter over a store holding only the fixtures; called before every test.
 */
export function describeAgentDeviceAuthorizationRepositoryContract<I extends ContractIds>(
  makeSubject: () => Promise<ContractSubject<DeviceRepositoryShape<I>, I>>,
): void {
  describe('AgentDeviceAuthorizationRepository contract', () => {
    let devices: DeviceRepositoryShape<I>;
    let fixtures: AgentCredentialFixtures<I>;

    beforeEach(async () => {
      ({ repository: devices, fixtures } = await makeSubject());
    });

    it('finds a request by its id and by either code hash', async () => {
      const stored = request(fixtures);
      await devices.save(stored);
      expect(await devices.findById(stored.id)).toEqual(stored);
      expect(await devices.findByDeviceCodeHash(stored.deviceCodeHash)).toEqual(stored);
      expect(await devices.findByUserCodeHash(stored.userCodeHash)).toEqual(stored);
      expect(await devices.findByUserCodeHash('unknown')).toBeNull();
    });

    it('refuses a second request with the same user code', async () => {
      const stored = request(fixtures);
      await devices.save(stored);
      await expect(devices.save(request(fixtures, { userCodeHash: stored.userCodeHash }))).rejects.toThrow();
    });

    it('approves a pending request once, recording the grant', async () => {
      const stored = request(fixtures);
      await devices.save(stored);
      expect(await devices.approveOnce(stored.id, fixtures.grants.first, NOW)).toBe(true);
      expect(await devices.approveOnce(stored.id, fixtures.grants.second, NOW)).toBe(false);
      expect(await devices.deny(stored.id, NOW)).toBe(false);
      expect(await devices.findById(stored.id)).toEqual({ ...stored, state: 'APPROVED', approvedGrantId: fixtures.grants.first });
    });

    it('lets exactly one of a racing approval and denial decide', async () => {
      const stored = request(fixtures);
      await devices.save(stored);
      const decisions = await Promise.all([
        devices.approveOnce(stored.id, fixtures.grants.first, NOW),
        devices.deny(stored.id, NOW),
        devices.approveOnce(stored.id, fixtures.grants.second, NOW),
        devices.deny(stored.id, NOW),
      ]);
      expect(decisions.filter(Boolean)).toHaveLength(1);
    });

    it('decides nothing once the request has expired', async () => {
      const stored = request(fixtures);
      await devices.save(stored);
      expect(await devices.approveOnce(stored.id, fixtures.grants.first, EXPIRY)).toBe(false);
      expect(await devices.deny(stored.id, EXPIRY)).toBe(false);
    });

    it('lets a poll through once per interval, and exactly one of racing polls', async () => {
      const stored = request(fixtures);
      await devices.save(stored);
      const racing = await Promise.all(Array.from({ length: 10 }, () => devices.recordPoll(stored.id, NOW)));
      expect(racing.filter((pacing) => pacing === 'ok')).toHaveLength(1);
      expect(await devices.recordPoll(stored.id, new Date(NOW.getTime() + 4999))).toBe('too_fast');
      expect(await devices.recordPoll(stored.id, new Date(NOW.getTime() + 5000))).toBe('ok');
      expect(await devices.recordPoll(randomUUID(), NOW)).toBe('unknown');
    });

    it('hands an approved request out once, even to racing polls', async () => {
      const stored = request(fixtures);
      await devices.save(stored);
      expect(await devices.consumeApproved(stored.id)).toBe(false);
      await devices.approveOnce(stored.id, fixtures.grants.first, NOW);
      const handed = await Promise.all(Array.from({ length: 10 }, () => devices.consumeApproved(stored.id)));
      expect(handed.filter(Boolean)).toHaveLength(1);
      expect(await devices.findById(stored.id)).toBeNull();
    });

    it('forgets the requests that expired at or before a time', async () => {
      const expired = request(fixtures, { expiresAt: NOW });
      const live = request(fixtures);
      await devices.save(expired);
      await devices.save(live);
      expect(await devices.expireBefore(NOW)).toBe(1);
      expect(await devices.findById(expired.id)).toBeNull();
      expect(await devices.findById(live.id)).toEqual(live);
    });
  });
}
