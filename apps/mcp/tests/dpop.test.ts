import { createHash } from 'node:crypto';
import { calculateJwkThumbprint, compactVerify, exportJWK, generateKeyPair, importJWK, SignJWT } from 'jose';
import type { JWK } from 'jose';
import { generateDpopKey, signDpopProof, verifyDpopProof } from '../src/dpop.js';

const URL_ = 'https://docs.example.test/mcp';
const NOW = 1_797_800_000_000;

/**
 * Signs a proof with jose, as an independent agent would.
 *
 * @param alg - `ES256` or `EdDSA`.
 * @param claims - Claims to put in or change.
 * @param header - Header members to change.
 * @returns The proof and the thumbprint of its key.
 */
async function joseProof(alg: 'ES256' | 'EdDSA', claims: Record<string, unknown> = {}, header: Record<string, unknown> = {}) {
  const { privateKey, publicKey } = await generateKeyPair(alg, { extractable: true });
  const jwk: JWK = await exportJWK(publicKey);
  const proof = await new SignJWT({
    jti: `jti-${Math.random()}`,
    htm: 'POST',
    htu: URL_,
    iat: Math.floor(NOW / 1000),
    ath: createHash('sha256').update('mcp-token').digest('base64url'),
    ...claims,
  })
    .setProtectedHeader({ typ: 'dpop+jwt', alg, jwk, ...header })
    .sign(privateKey);
  return { proof, jkt: await calculateJwkThumbprint(jwk, 'sha256') };
}

/**
 * Reads the claims of a proof without checking it.
 *
 * @param proof - The compact JWS.
 * @returns Its payload.
 */
function claims(proof: string) {
  return JSON.parse(Buffer.from(proof.split('.')[1] ?? '', 'base64url').toString('utf8'));
}

/**
 * Encodes a JWS segment.
 *
 * @param value - The JSON value.
 * @returns Its base64url encoding.
 */
function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

/** What the server expects of an MCP request's proof. */
const EXPECTED = { method: 'POST', url: URL_, accessToken: 'mcp-token', now: NOW };

describe('signing DPoP proofs with the MCP server key', () => {
  it('signs an ES256 proof any verifier accepts, naming the method, address, time, nonce and token hash', async () => {
    const key = generateDpopKey();
    const proof = signDpopProof(key, {
      method: 'GET',
      url: 'https://docs.example.test/agent/v1/projects?limit=5',
      accessToken: 'exchanged',
      nonce: 'n-1',
      now: NOW,
    });

    const verified = await compactVerify(proof, await importJWK(key.publicJwk, 'ES256'));
    const header = JSON.parse(Buffer.from(proof.split('.')[0] ?? '', 'base64url').toString('utf8'));
    const claims = JSON.parse(new TextDecoder().decode(verified.payload));

    expect(header).toEqual({ typ: 'dpop+jwt', alg: 'ES256', jwk: key.publicJwk });
    expect(claims).toEqual({
      jti: expect.stringMatching(/^[\da-f-]{36}$/),
      htm: 'GET',
      htu: 'https://docs.example.test/agent/v1/projects',
      iat: Math.floor(NOW / 1000),
      nonce: 'n-1',
      ath: createHash('sha256').update('exchanged').digest('base64url'),
    });
    expect(key.thumbprint).toBe(await calculateJwkThumbprint(key.publicJwk, 'sha256'));
  });

  it('gives every proof its own id and leaves out what the request does not have', () => {
    const key = generateDpopKey();
    const first = signDpopProof(key, { method: 'POST', url: URL_, now: NOW });
    const second = signDpopProof(key, { method: 'POST', url: URL_, now: NOW });

    expect(claims(first).jti).not.toBe(claims(second).jti);
    expect(claims(first)).not.toHaveProperty('ath');
    expect(claims(first)).not.toHaveProperty('nonce');
  });
});

describe('verifying the proof an agent sends with an MCP request', () => {
  it.each(['ES256', 'EdDSA'] as const)('accepts a %s proof for this request and gives its key thumbprint', async (alg) => {
    const { proof, jkt } = await joseProof(alg);

    expect(verifyDpopProof(proof, EXPECTED)).toEqual({ ok: true, jkt, jti: expect.any(String), issuedAt: NOW });
  });

  it('accepts its own signed proofs', () => {
    const key = generateDpopKey();
    const proof = signDpopProof(key, { method: 'POST', url: URL_, accessToken: 'mcp-token', now: NOW });

    expect(verifyDpopProof(proof, EXPECTED)).toEqual(expect.objectContaining({ ok: true, jkt: key.thumbprint }));
  });

  it.each([
    ['another method', { htm: 'GET' }, {}],
    ['another address', { htu: 'https://docs.example.test/agent/v1/projects' }, {}],
    ['another host', { htu: 'https://evil.example.test/mcp' }, {}],
    ['another token', { ath: createHash('sha256').update('other').digest('base64url') }, {}],
    ['no token hash', { ath: undefined }, {}],
    ['a time over 60 seconds ago', { iat: Math.floor(NOW / 1000) - 61 }, {}],
    ['a time over 60 seconds ahead', { iat: Math.floor(NOW / 1000) + 61 }, {}],
    ['no id', { jti: undefined }, {}],
    ['another type', {}, { typ: 'JWT' }],
  ])('refuses a proof with %s', async (_name, claims, header) => {
    const { proof } = await joseProof('ES256', claims, header);

    expect(verifyDpopProof(proof, EXPECTED).ok).toBe(false);
  });

  it('refuses a proof whose signature does not match its key, and one that is not a JWS at all', async () => {
    const { proof } = await joseProof('ES256');
    const { proof: other } = await joseProof('ES256');
    const [header, payload] = proof.split('.');
    const forged = `${header}.${payload}.${other.split('.')[2]}`;

    expect(verifyDpopProof(forged, EXPECTED).ok).toBe(false);
    expect(verifyDpopProof('not-a-proof', EXPECTED).ok).toBe(false);
    expect(verifyDpopProof('a.b.c', EXPECTED).ok).toBe(false);
  });

  it('refuses an unsigned or HMAC proof, and one whose key carries its private part', async () => {
    const payload = { jti: 'x', htm: 'POST', htu: URL_, iat: Math.floor(NOW / 1000), ath: createHash('sha256').update('mcp-token').digest('base64url') };
    const unsigned = `${encode({ typ: 'dpop+jwt', alg: 'none', jwk: { kty: 'EC' } })}.${encode(payload)}.`;
    const hmac = `${encode({ typ: 'dpop+jwt', alg: 'HS256', jwk: { kty: 'oct', k: 'c2VjcmV0' } })}.${encode(payload)}.c2ln`;
    const { privateKey } = await generateKeyPair('ES256', { extractable: true });
    const privateJwk = await exportJWK(privateKey);
    const withPrivate = await new SignJWT(payload).setProtectedHeader({ typ: 'dpop+jwt', alg: 'ES256', jwk: privateJwk }).sign(privateKey);

    for (const proof of [unsigned, hmac, withPrivate]) expect(verifyDpopProof(proof, EXPECTED).ok).toBe(false);
  });
});
