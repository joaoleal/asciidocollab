/**
 * @file Behaviour every `AgentAuthorizationCodeRepository` adapter must show, run against the
 * in-memory fake here and against the Prisma adapter in `packages/infrastructure`.
 */
import { randomUUID } from 'node:crypto';
import type { AuthorizationCodeConsumption } from '../../../src/ports/agent/agent-authorization-code.repository';
import type { AgentCredentialFixtures, CodeShape, ContractIds, ContractSubject } from './agent-credential-contract-fixtures';

/** The repository as the contract drives it, over the adapter's id classes. */
export interface CodeRepositoryShape<I extends ContractIds> {
  save(code: CodeShape<I>): Promise<void>;
  findByHash(codeHash: string): Promise<CodeShape<I> | null>;
  consume(
    codeHash: string,
    at: Date,
  ): Promise<{ readonly outcome: AuthorizationCodeConsumption['outcome']; readonly code?: CodeShape<I> }>;
  expireBefore(at: Date): Promise<number>;
}

const NOW = new Date('2026-12-20T12:00:00.000Z');
const EXPIRY = new Date('2026-12-20T12:01:00.000Z');

/**
 * Builds a code record.
 *
 * @param fixtures - The seeded rows it references.
 * @param change - Fields to set.
 * @returns The record.
 */
function code<I extends ContractIds>(fixtures: AgentCredentialFixtures<I>, change: Partial<CodeShape<I>> = {}): CodeShape<I> {
  return {
    id: randomUUID(),
    codeHash: randomUUID(),
    agentClientId: fixtures.clientId,
    userId: fixtures.userId,
    grantId: fixtures.grants.first,
    requested: {
      scopes: ['files:read', 'review:write'],
      projectIds: [fixtures.projectId],
      pathPatterns: ['docs/**'],
      expiresAt: new Date('2027-01-20T12:00:00.000Z'),
    },
    redirectUri: 'https://agent.example.com/callback',
    codeChallenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    dpopJkt: 'thumbprint-a',
    resource: 'AGENT_API',
    expiresAt: EXPIRY,
    usedAt: null,
    ...change,
  };
}

/**
 * Registers the contract's tests.
 *
 * @param makeSubject - Builds the adapter over a store holding only the fixtures; called before every test.
 */
export function describeAgentAuthorizationCodeRepositoryContract<I extends ContractIds>(
  makeSubject: () => Promise<ContractSubject<CodeRepositoryShape<I>, I>>,
): void {
  describe('AgentAuthorizationCodeRepository contract', () => {
    let codes: CodeRepositoryShape<I>;
    let fixtures: AgentCredentialFixtures<I>;

    beforeEach(async () => {
      ({ repository: codes, fixtures } = await makeSubject());
    });

    it('hands a code out once, with everything stored, then reports it as reused', async () => {
      const stored = code(fixtures);
      await codes.save(stored);
      expect(await codes.consume(stored.codeHash, NOW)).toEqual({ outcome: 'consumed', code: { ...stored, usedAt: NOW } });
      const again = await codes.consume(stored.codeHash, NOW);
      expect(again.outcome).toBe('reused');
    });

    it('reads a code by its hash without using it, and finds no unknown one', async () => {
      const stored = code(fixtures);
      await codes.save(stored);
      expect(await codes.findByHash(stored.codeHash)).toEqual(stored);
      expect(await codes.findByHash(stored.codeHash)).toEqual(stored);
      expect(await codes.consume(stored.codeHash, NOW)).toEqual(expect.objectContaining({ outcome: 'consumed' }));
      expect(await codes.findByHash(stored.codeHash)).toEqual({ ...stored, usedAt: NOW });
      expect(await codes.findByHash('unknown')).toBeNull();
    });

    it('lets exactly one of many racing exchanges use a code', async () => {
      const stored = code(fixtures);
      await codes.save(stored);
      const outcomes = await Promise.all(Array.from({ length: 20 }, () => codes.consume(stored.codeHash, NOW)));
      expect(outcomes.filter((outcome) => outcome.outcome === 'consumed')).toHaveLength(1);
      expect(outcomes.filter((outcome) => outcome.outcome === 'reused')).toHaveLength(19);
    });

    it('reports an expired code and an unknown one', async () => {
      const stored = code(fixtures, { dpopJkt: null });
      await codes.save(stored);
      expect(await codes.consume(stored.codeHash, EXPIRY)).toEqual(expect.objectContaining({ outcome: 'expired' }));
      expect(await codes.consume('unknown', NOW)).toEqual({ outcome: 'unknown' });
    });

    it('refuses a second code with the same hash', async () => {
      const stored = code(fixtures);
      await codes.save(stored);
      await expect(codes.save({ ...stored, id: randomUUID() })).rejects.toThrow();
    });

    it('forgets the codes that expired at or before a time', async () => {
      const expired = code(fixtures, { expiresAt: NOW });
      const live = code(fixtures);
      await codes.save(expired);
      await codes.save(live);
      expect(await codes.expireBefore(NOW)).toBe(1);
      expect(await codes.consume(expired.codeHash, NOW)).toEqual({ outcome: 'unknown' });
      expect(await codes.consume(live.codeHash, NOW)).toEqual(expect.objectContaining({ outcome: 'consumed' }));
    });
  });
}
