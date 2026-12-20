import { UserId } from '@asciidocollab/domain';
import { SignedAgentConsentRequests } from '../../src/services/signed-agent-consent-requests';

const SECRET = 'a-consent-secret-of-at-least-thirty-two-bytes';
const USER = UserId.create('550e8400-e29b-41d4-a716-446655440001');
const OTHER = UserId.create('550e8400-e29b-41d4-a716-446655440002');
const NOW = new Date('2026-12-20T12:00:00.000Z');
const LATER = new Date(NOW.getTime() + 600_000);
const AUTHORIZE = { kind: 'authorize', query: { clientId: 'agent', scope: 'files:read', state: 'x' } } as const;

describe('SignedAgentConsentRequests', () => {
  it('finds an authorization request and a device request for the user who opened them, until they expire', async () => {
    const requests = new SignedAgentConsentRequests(SECRET);
    const authorize = await requests.open(USER, AUTHORIZE, LATER);
    const device = await requests.open(USER, { kind: 'device', deviceAuthorizationId: 'device-1' }, LATER);
    expect(await requests.find(authorize, USER, NOW)).toEqual(AUTHORIZE);
    expect(await requests.find(device, USER, NOW)).toEqual({ kind: 'device', deviceAuthorizationId: 'device-1' });
    expect(await requests.find(authorize, USER, LATER)).toBeNull();
  });

  it('never finds a request for another user', async () => {
    const requests = new SignedAgentConsentRequests(SECRET);
    expect(await requests.find(await requests.open(USER, AUTHORIZE, LATER), OTHER, NOW)).toBeNull();
  });

  it('refuses an id whose payload was altered, one signed under another secret, and garbage', async () => {
    const requests = new SignedAgentConsentRequests(SECRET);
    const id = await requests.open(USER, AUTHORIZE, LATER);
    const [payload, mac] = id.split('.');
    const altered = Buffer.from(
      Buffer.from(payload ?? '', 'base64url').toString('utf8').replace('files:read', 'files:delete'),
    ).toString('base64url');
    expect(await requests.find(`${altered}.${mac}`, USER, NOW)).toBeNull();
    const foreign = await new SignedAgentConsentRequests(`${SECRET}-other`).open(USER, AUTHORIZE, LATER);
    expect(await requests.find(foreign, USER, NOW)).toBeNull();
    for (const garbage of ['', 'x', 'x.y', 'x.y.z', `${payload}.`]) expect(await requests.find(garbage, USER, NOW)).toBeNull();
  });

  it('refuses a secret shorter than 32 bytes', () => {
    expect(() => new SignedAgentConsentRequests('short')).toThrow('at least 32 bytes');
  });
});
