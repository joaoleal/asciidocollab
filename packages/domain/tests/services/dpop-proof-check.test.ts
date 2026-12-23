import { DpopNonceRequiredError } from '../../src/errors/agent/dpop-nonce-required';
import { InvalidDpopProofError } from '../../src/errors/agent/invalid-dpop-proof';
import { DpopProofCheck } from '../../src/services/dpop-proof-check';
import { accessTokenHash, fakeDpopProof, FakeDpopProofVerifier } from '../ports/agent/fake-dpop-proof-verifier';
import { InMemoryDpopNonceIssuer } from '../ports/agent/in-memory-dpop-nonce-issuer';
import { InMemoryDpopReplayCache } from '../ports/agent/in-memory-dpop-replay-cache';
import { InMemoryClock } from '../ports/time/in-memory-clock';

const URL = 'https://docs.example.com/agent/v1/projects';
const NOW = new Date('2026-12-20T12:00:00.000Z');

/** The pieces one test drives. */
interface Harness {
  check: DpopProofCheck;
  replays: InMemoryDpopReplayCache;
  nonce: string;
}

/**
 * Builds a check over fakes at a fixed time.
 *
 * @returns The check, its replay cache and the current nonce.
 */
async function harness(): Promise<Harness> {
  const replays = new InMemoryDpopReplayCache();
  const nonces = new InMemoryDpopNonceIssuer();
  const check = new DpopProofCheck({ verifier: new FakeDpopProofVerifier(), nonces, replays, clock: new InMemoryClock(NOW) });
  return { check, replays, nonce: await nonces.issue(NOW) };
}

/**
 * Writes a proof for a GET of {@link URL} now.
 *
 * @param overrides - Claims to change.
 * @returns The proof.
 */
function proof(overrides: Partial<Parameters<typeof fakeDpopProof>[0]> = {}): string {
  return fakeDpopProof({ jkt: 'key-a', jti: 'jti-1', htm: 'GET', htu: URL, iat: NOW.getTime() / 1000, ...overrides });
}

describe('DpopProofCheck', () => {
  it('accepts a valid proof with the current nonce once, and refuses its replay', async () => {
    const { check, nonce } = await harness();
    const input = { proof: proof({ nonce }), method: 'GET', url: URL };
    const first = await check.check(input);
    expect(first).toEqual({ success: true, value: expect.objectContaining({ jkt: 'key-a', jti: 'jti-1' }) });
    const second = await check.check(input);
    expect(second.success).toBe(false);
    if (!second.success) expect(second.error).toEqual(new InvalidDpopProofError('replayed'));
  });

  it('refuses a missing proof', async () => {
    const { check } = await harness();
    const result = await check.check({ proof: null, method: 'GET', url: URL });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(InvalidDpopProofError);
  });

  it('asks for the current nonce when the proof carries none or a stale one, without recording it', async () => {
    const { check, nonce, replays } = await harness();
    for (const stale of [undefined, 'nonce-1']) {
      const result = await check.check({ proof: proof({ nonce: stale }), method: 'GET', url: URL });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toBeInstanceOf(DpopNonceRequiredError);
        if (result.error instanceof DpopNonceRequiredError) expect(result.error.nonce).toBe(nonce);
      }
    }
    expect(replays.size()).toBe(0);
  });

  it('refuses a proof for another method, another URL, or with the wrong access token hash', async () => {
    const { check, nonce } = await harness();
    const wrongMethod = await check.check({ proof: proof({ nonce, htm: 'POST' }), method: 'GET', url: URL });
    const wrongUrl = await check.check({ proof: proof({ nonce, jti: 'j2', htu: `${URL}/x` }), method: 'GET', url: URL });
    const wrongToken = await check.check({
      proof: proof({ nonce, jti: 'j3', ath: accessTokenHash('other') }),
      method: 'GET',
      url: URL,
      accessToken: 'token',
    });
    for (const result of [wrongMethod, wrongUrl, wrongToken]) expect(result.success).toBe(false);
  });

  it('remembers an accepted proof until 60 seconds after it was issued', async () => {
    const { check, nonce, replays } = await harness();
    await check.check({ proof: proof({ nonce }), method: 'GET', url: URL });
    expect(await replays.expireBefore(new Date(NOW.getTime() + 59_999))).toBe(0);
    expect(await replays.expireBefore(new Date(NOW.getTime() + 60_000))).toBe(1);
  });

  it('offers the current nonce', async () => {
    const { check, nonce } = await harness();
    expect(await check.currentNonce()).toBe(nonce);
  });

  describe('a proof the agent sent to the MCP server, forwarded with a token exchange', () => {
    const MCP_URL = 'https://docs.example.com/mcp';

    it('accepts it without a server nonce, since the MCP server issues none, and only once', async () => {
      const { check } = await harness();
      const input = {
        proof: proof({ htm: 'POST', htu: MCP_URL, ath: accessTokenHash('mcp-token') }),
        methods: ['POST'],
        url: MCP_URL,
        accessToken: 'mcp-token',
      };

      const first = await check.checkForwarded(input);
      const replayed = await check.checkForwarded(input);

      expect(first).toEqual({ success: true, value: expect.objectContaining({ jkt: 'key-a', jti: 'jti-1' }) });
      expect(replayed).toEqual({ success: false, error: new InvalidDpopProofError('replayed') });
    });

    it('accepts a proof whose method is any of those the forwarding server serves, and refuses any other', async () => {
      const { check } = await harness();
      const forwarded = (jti: string, htm: string) =>
        check.checkForwarded({
          proof: proof({ jti, htm, htu: MCP_URL, ath: accessTokenHash('mcp-token') }),
          methods: ['GET', 'POST', 'DELETE'],
          url: MCP_URL,
          accessToken: 'mcp-token',
        });
      const listening = await forwarded('jti-get', 'GET');
      const ending = await forwarded('jti-delete', 'DELETE');
      expect(listening.success).toBe(true);
      expect(ending.success).toBe(true);
      expect(await forwarded('jti-put', 'PUT')).toEqual({ success: false, error: new InvalidDpopProofError('method') });
    });

    it('refuses one that is missing, for another address, or bound to another token', async () => {
      const { check } = await harness();
      const missing = await check.checkForwarded({ proof: null, methods: ['POST'], url: MCP_URL, accessToken: 'mcp-token' });
      const elsewhere = await check.checkForwarded({
        proof: proof({ htm: 'POST', ath: accessTokenHash('mcp-token') }),
        methods: ['POST'],
        url: MCP_URL,
        accessToken: 'mcp-token',
      });
      const otherToken = await check.checkForwarded({
        proof: proof({ jti: 'jti-2', htm: 'POST', htu: MCP_URL, ath: accessTokenHash('another-token') }),
        methods: ['POST'],
        url: MCP_URL,
        accessToken: 'mcp-token',
      });

      for (const result of [missing, elsewhere, otherToken]) expect(result.success).toBe(false);
    });
  });
});
