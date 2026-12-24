/**
 * @file Behaviour every `AgentTokenRepository` adapter must show, run against the in-memory fake here
 * and against the Prisma adapter in `packages/infrastructure`.
 */
import { randomUUID } from 'node:crypto';
import type { RefreshRotation } from '../../../src/ports/agent/agent-token.repository';
import type { AgentCredentialFixtures, ContractIds, ContractSubject, TokenShape } from './agent-credential-contract-fixtures';

/** The repository as the contract drives it, over the adapter's id classes. */
export interface TokenRepositoryShape<I extends ContractIds> {
  save(token: TokenShape<I>): Promise<void>;
  findByHash(tokenHash: string): Promise<TokenShape<I> | null>;
  findById(id: string): Promise<TokenShape<I> | null>;
  rotateRefresh(
    tokenHash: string,
    at: Date,
  ): Promise<{ readonly outcome: RefreshRotation['outcome']; readonly token?: TokenShape<I> }>;
  revoke(tokenHash: string): Promise<TokenShape<I> | null>;
  revokeAllForGrant(grantId: I['grant']): Promise<number>;
  moveRefreshExpiry(grantId: I['grant'], expiresAt: Date): Promise<void>;
  expireBefore(at: Date): Promise<number>;
}

const NOW = new Date('2026-12-20T12:00:00.000Z');
const LATER = new Date('2026-12-20T12:10:00.000Z');

/**
 * Builds a token record.
 *
 * @param grantId - The grant it belongs to.
 * @param change - Fields to set.
 * @returns The record.
 */
function token<I extends ContractIds>(grantId: I['grant'], change: Partial<TokenShape<I>> = {}): TokenShape<I> {
  return {
    id: randomUUID(),
    tokenHash: randomUUID(),
    grantId,
    kind: 'REFRESH',
    audience: 'AGENT_API',
    familyId: randomUUID(),
    expiresAt: LATER,
    usedAt: null,
    subjectTokenId: null,
    ...change,
  };
}

/**
 * Registers the contract's tests.
 *
 * @param makeSubject - Builds the adapter over a store holding only the fixtures; called before every test.
 */
export function describeAgentTokenRepositoryContract<I extends ContractIds>(
  makeSubject: () => Promise<ContractSubject<TokenRepositoryShape<I>, I>>,
): void {
  describe('AgentTokenRepository contract', () => {
    let tokens: TokenRepositoryShape<I>;
    let fixtures: AgentCredentialFixtures<I>;

    beforeEach(async () => {
      ({ repository: tokens, fixtures } = await makeSubject());
    });

    it('finds a stored token by its hash, and nothing for an unknown hash', async () => {
      const stored = token<I>(fixtures.grants.first, { kind: 'ACCESS', audience: 'MCP' });
      await tokens.save(stored);
      expect(await tokens.findByHash(stored.tokenHash)).toEqual(stored);
      expect(await tokens.findByHash('unknown')).toBeNull();
    });

    it('finds a stored token by its id, and nothing once it or the token it was exchanged from is revoked', async () => {
      const mcpToken = token<I>(fixtures.grants.first, { kind: 'ACCESS', audience: 'MCP' });
      const exchanged = token<I>(fixtures.grants.first, { kind: 'ACCESS', subjectTokenId: mcpToken.id });
      await tokens.save(mcpToken);
      await tokens.save(exchanged);
      expect(await tokens.findById(exchanged.id)).toEqual(exchanged);
      expect(await tokens.findById(randomUUID())).toBeNull();

      await tokens.revoke(mcpToken.tokenHash);

      expect(await tokens.findById(mcpToken.id)).toBeNull();
      expect(await tokens.findById(exchanged.id)).toBeNull();
    });

    it('refuses a second token with the same hash', async () => {
      const stored = token<I>(fixtures.grants.first);
      await tokens.save(stored);
      await expect(tokens.save({ ...stored, id: randomUUID() })).rejects.toThrow();
    });

    it('spends a refresh token once, then reports every later renewal with it as reuse', async () => {
      const stored = token<I>(fixtures.grants.first);
      await tokens.save(stored);
      const first = await tokens.rotateRefresh(stored.tokenHash, NOW);
      expect(first).toEqual({ outcome: 'rotated', token: { ...stored, usedAt: NOW } });
      const second = await tokens.rotateRefresh(stored.tokenHash, NOW);
      expect(second.outcome).toBe('reused');
    });

    it('lets exactly one of many racing renewals spend a refresh token', async () => {
      const stored = token<I>(fixtures.grants.first);
      await tokens.save(stored);
      const outcomes = await Promise.all(Array.from({ length: 20 }, () => tokens.rotateRefresh(stored.tokenHash, NOW)));
      expect(outcomes.filter((outcome) => outcome.outcome === 'rotated')).toHaveLength(1);
      expect(outcomes.filter((outcome) => outcome.outcome === 'reused')).toHaveLength(19);
    });

    it('does not spend an expired refresh token, and never treats an access token as one', async () => {
      const expired = token<I>(fixtures.grants.first, { expiresAt: NOW });
      const access = token<I>(fixtures.grants.first, { kind: 'ACCESS' });
      await tokens.save(expired);
      await tokens.save(access);
      expect(await tokens.rotateRefresh(expired.tokenHash, NOW)).toEqual(expect.objectContaining({ outcome: 'expired' }));
      expect(await tokens.rotateRefresh(access.tokenHash, NOW)).toEqual({ outcome: 'unknown' });
      expect(await tokens.rotateRefresh('unknown', NOW)).toEqual({ outcome: 'unknown' });
    });

    it('revokes one token with every token exchanged from it, and leaves the rest', async () => {
      const subject = token<I>(fixtures.grants.first, { kind: 'ACCESS', audience: 'MCP' });
      const exchanged = token<I>(fixtures.grants.first, { kind: 'ACCESS', subjectTokenId: subject.id });
      const other = token<I>(fixtures.grants.first, { kind: 'ACCESS' });
      for (const stored of [subject, exchanged, other]) await tokens.save(stored);
      expect(await tokens.revoke(subject.tokenHash)).toEqual(subject);
      expect(await tokens.findByHash(subject.tokenHash)).toBeNull();
      expect(await tokens.findByHash(exchanged.tokenHash)).toBeNull();
      expect(await tokens.findByHash(other.tokenHash)).toEqual(other);
      expect(await tokens.revoke(subject.tokenHash)).toBeNull();
    });

    it("revokes every token of one grant and only that grant's", async () => {
      const mine = [token<I>(fixtures.grants.first), token<I>(fixtures.grants.first, { kind: 'ACCESS' })];
      const theirs = token<I>(fixtures.grants.second);
      for (const stored of [...mine, theirs]) await tokens.save(stored);
      expect(await tokens.revokeAllForGrant(fixtures.grants.first)).toBe(2);
      expect(await tokens.findByHash(mine[0].tokenHash)).toBeNull();
      expect(await tokens.findByHash(theirs.tokenHash)).toEqual(theirs);
    });

    it("moves the end of one grant's unspent refresh tokens and of nothing else", async () => {
      const unspent = token<I>(fixtures.grants.first);
      const spent = token<I>(fixtures.grants.first, { usedAt: NOW });
      const access = token<I>(fixtures.grants.first, { kind: 'ACCESS' });
      const theirs = token<I>(fixtures.grants.second);
      for (const stored of [unspent, spent, access, theirs]) await tokens.save(stored);
      const end = new Date('2027-03-01T00:00:00.000Z');
      await tokens.moveRefreshExpiry(fixtures.grants.first, end);
      expect(await tokens.findByHash(unspent.tokenHash)).toEqual({ ...unspent, expiresAt: end });
      for (const same of [spent, access, theirs]) expect(await tokens.findByHash(same.tokenHash)).toEqual(same);
    });

    it('forgets the tokens that expired at or before a time', async () => {
      const expired = token<I>(fixtures.grants.first, { expiresAt: NOW });
      const live = token<I>(fixtures.grants.first);
      await tokens.save(expired);
      await tokens.save(live);
      expect(await tokens.expireBefore(NOW)).toBe(1);
      expect(await tokens.findByHash(expired.tokenHash)).toBeNull();
      expect(await tokens.findByHash(live.tokenHash)).toEqual(live);
    });
  });
}
