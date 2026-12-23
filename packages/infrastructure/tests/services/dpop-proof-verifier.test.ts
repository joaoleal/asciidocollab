import { createHash, createHmac } from 'node:crypto';
import { InvalidDpopProofError } from '@asciidocollab/domain';
import type { DpopProofExpectations } from '@asciidocollab/domain';
import { JoseDpopProofVerifier, normaliseHtu } from '../../src/services/dpop-proof-verifier';

type Jose = typeof import('jose', { with: { 'resolution-mode': 'import' } });

const URL = 'https://docs.example.com/agent/v1/projects';
const NOW = new Date('2026-12-20T12:00:00.000Z');
const IAT = NOW.getTime() / 1000;

/** A signing key and its public JWK. */
interface Signer {
  privateKey: CryptoKey;
  jwk: Record<string, unknown>;
  alg: string;
}

/**
 * Loads `jose` the way the adapter does.
 *
 * @returns The module.
 */
async function jose(): Promise<Jose> {
  return import('jose');
}

/**
 * Generates a signing key.
 *
 * @param alg - `ES256` or `EdDSA`.
 * @returns The key and its public JWK.
 */
async function signer(alg: 'ES256' | 'EdDSA' | 'RS256'): Promise<Signer> {
  const { generateKeyPair, exportJWK } = await jose();
  const { privateKey, publicKey } = await generateKeyPair(alg, { extractable: true });
  return { privateKey, jwk: { ...(await exportJWK(publicKey)) }, alg };
}

/**
 * Signs a proof.
 *
 * @param key - The signer.
 * @param payload - The claims.
 * @param header - Header members to change.
 * @returns The compact JWS.
 */
async function sign(key: Signer, payload: Record<string, unknown>, header: Record<string, unknown> = {}): Promise<string> {
  const { CompactSign } = await jose();
  return new CompactSign(new TextEncoder().encode(JSON.stringify(payload)))
    .setProtectedHeader({ alg: key.alg, typ: 'dpop+jwt', jwk: key.jwk, ...header })
    .sign(key.privateKey);
}

/**
 * Builds the claims of a GET proof issued now.
 *
 * @param change - Claims to change.
 * @returns The claims.
 */
function claims(change: Record<string, unknown> = {}): Record<string, unknown> {
  return { jti: 'proof-1', htm: 'GET', htu: URL, iat: IAT, nonce: 'n-1', ...change };
}

const EXPECTED: DpopProofExpectations = { method: 'GET', url: URL, now: NOW };

/**
 * Asserts a refusal.
 *
 * @param proof - The proof.
 * @param failure - The expected failure.
 * @param expected - The expectations; defaults to a GET of {@link URL} now.
 */
async function expectRefused(proof: string, failure: string, expected: DpopProofExpectations = EXPECTED): Promise<void> {
  const result = await new JoseDpopProofVerifier().verify(proof, expected);
  expect(result).toEqual({ success: false, error: expect.any(InvalidDpopProofError) });
  if (!result.success) expect(result.error.failure).toBe(failure);
}

describe('JoseDpopProofVerifier', () => {
  it('accepts an ES256 proof and returns the RFC 7638 thumbprint of its key', async () => {
    const key = await signer('ES256');
    const result = await new JoseDpopProofVerifier().verify(await sign(key, claims()), EXPECTED);
    const { calculateJwkThumbprint } = await jose();
    expect(result).toEqual({
      success: true,
      value: { jkt: await calculateJwkThumbprint(key.jwk, 'sha256'), jti: 'proof-1', issuedAt: NOW, nonce: 'n-1' },
    });
  });

  it('accepts an EdDSA proof without a nonce, reporting the nonce as absent', async () => {
    const key = await signer('EdDSA');
    const result = await new JoseDpopProofVerifier().verify(await sign(key, claims({ nonce: undefined })), EXPECTED);
    expect(result.success && result.value.nonce).toBeNull();
  });

  it('refuses an unsigned proof (`alg: none`)', async () => {
    const key = await signer('ES256');
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'dpop+jwt', jwk: key.jwk })).toString('base64url');
    const payload = Buffer.from(JSON.stringify(claims())).toString('base64url');
    await expectRefused(`${header}.${payload}.`, 'algorithm');
  });

  it('refuses a symmetric (HS256) proof whose header carries the shared secret', async () => {
    const secret = 'a-shared-secret-of-thirty-two-bytes!';
    const jwk = { kty: 'oct', k: Buffer.from(secret).toString('base64url') };
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'dpop+jwt', jwk })).toString('base64url');
    const payload = Buffer.from(JSON.stringify(claims())).toString('base64url');
    const signature = createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
    await expectRefused(`${header}.${payload}.${signature}`, 'algorithm');
  });

  it('refuses RS256, an allowed-looking but unlisted algorithm', async () => {
    const key = await signer('RS256');
    await expectRefused(await sign(key, claims()), 'algorithm');
  });

  it('refuses a proof whose header key holds a private member', async () => {
    const key = await signer('ES256');
    await expectRefused(await sign(key, claims(), { jwk: { ...key.jwk, d: 'secret' } }), 'malformed');
  });

  it('refuses a proof of another type, and a token that is not a JWS', async () => {
    const key = await signer('ES256');
    await expectRefused(await sign(key, claims(), { typ: 'JWT' }), 'malformed');
    await expectRefused('not-a-proof', 'malformed');
  });

  it('refuses a proof signed by a key other than the one in its header', async () => {
    const key = await signer('ES256');
    const other = await signer('ES256');
    await expectRefused(await sign(key, claims(), { jwk: other.jwk }), 'signature');
  });

  it('refuses a proof without an id', async () => {
    const key = await signer('ES256');
    await expectRefused(await sign(key, claims({ jti: undefined })), 'malformed');
  });

  it('refuses a proof for another method or URL', async () => {
    const key = await signer('ES256');
    await expectRefused(await sign(key, claims({ htm: 'POST' })), 'method');
    await expectRefused(await sign(key, claims({ htu: 'https://docs.example.com/agent/v1/other' })), 'url');
    await expectRefused(await sign(key, claims({ htu: 'https://evil.example.com/agent/v1/projects' })), 'url');
  });

  it('accepts a proof for any of several methods when the request may be any of them, and none other', async () => {
    const key = await signer('ES256');
    const either: DpopProofExpectations = { ...EXPECTED, method: ['GET', 'DELETE'] };
    for (const htm of ['GET', 'DELETE']) {
      const result = await new JoseDpopProofVerifier().verify(await sign(key, claims({ htm })), either);
      expect(result.success).toBe(true);
    }
    await expectRefused(await sign(key, claims({ htm: 'POST' })), 'method', either);
  });

  it('compares URLs after normalisation, ignoring the query, the default port and the host case', async () => {
    const key = await signer('ES256');
    const htu = 'HTTPS://Docs.Example.com:443/agent/v1/projects?page=2';
    const result = await new JoseDpopProofVerifier().verify(await sign(key, claims({ htu })), EXPECTED);
    expect(result.success).toBe(true);
    expect(normaliseHtu('ftp://docs.example.com/x')).toBeNull();
    expect(normaliseHtu('not a url')).toBeNull();
  });

  it('refuses a proof issued more than 60 seconds away from now, either way', async () => {
    const key = await signer('ES256');
    await expectRefused(await sign(key, claims({ iat: IAT - 61 })), 'issued_at');
    await expectRefused(await sign(key, claims({ iat: IAT + 61 })), 'issued_at');
    const edge = await new JoseDpopProofVerifier().verify(await sign(key, claims({ iat: IAT - 60 })), EXPECTED);
    expect(edge.success).toBe(true);
  });

  it('requires the access token hash exactly when the request carries a token', async () => {
    const key = await signer('ES256');
    const token = 'an-access-token';
    const ath = createHash('sha256').update(token).digest('base64url');
    const withToken = { ...EXPECTED, accessToken: token };
    const good = await new JoseDpopProofVerifier().verify(await sign(key, claims({ ath })), withToken);
    expect(good.success).toBe(true);
    await expectRefused(await sign(key, claims()), 'access_token_hash', withToken);
    await expectRefused(await sign(key, claims({ ath: 'wrong' })), 'access_token_hash', withToken);
    await expectRefused(await sign(key, claims({ ath })), 'access_token_hash');
  });
});
