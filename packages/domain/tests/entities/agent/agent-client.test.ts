import { AgentClient, AgentClientId, AgentStateTransitionError, Timestamps, UserId, ValidationError } from '../../../src';
import type { AgentClientData } from '../../../src';

const ID = AgentClientId.create('550e8400-e29b-41d4-a716-446655440001');
const OWNER = UserId.create('550e8400-e29b-41d4-a716-446655440002');

function fields(overrides: Partial<AgentClientData> = {}): AgentClientData {
  return {
    id: ID,
    clientId: 'writer-agent.v1',
    name: 'Writer agent',
    ownerUserId: OWNER,
    redirectUris: ['https://agent.example.com/callback'],
    grantTypes: ['authorization_code', 'refresh_token'],
    secretHash: null,
    state: 'PENDING',
    createdVia: 'ADMIN',
    ...overrides,
  };
}

const REGISTERED = new Date('2026-11-01T00:00:00Z');

function build(overrides: Partial<AgentClientData> = {}): AgentClient {
  return AgentClient.create(fields(overrides), new Timestamps(REGISTERED, REGISTERED));
}

describe('AgentClient', () => {
  describe('validation', () => {
    it('accepts a well-formed client', () => {
      const client = build();
      expect(client.clientId).toBe('writer-agent.v1');
      expect(client.state).toBe('PENDING');
      expect(client.isConfidential()).toBe(false);
    });

    it.each([
      ['too short', 'abc1234'],
      ['too long', 'a'.repeat(65)],
      ['a space', 'writer agent'],
      ['a slash', 'writer/agent'],
    ])('refuses a client id with %s', (_case, clientId) => {
      expect(() => build({ clientId })).toThrow(ValidationError);
    });

    it.each([
      ['empty', ''],
      ['blank', '   '],
      ['over 60 characters', 'n'.repeat(61)],
      ['a control character', 'Writer\u0007agent'],
      ['a text-direction override', 'Writer\u202Eagent'],
      ['a zero-width space', 'Writer\u200Bagent'],
      ['a zero-width non-joiner', 'Writer\u200Cagent'],
      ['a zero-width joiner', 'Writer\u200Dagent'],
      ['a word joiner', 'Writer\u2060agent'],
      ['a byte-order mark', 'Writer\uFEFFagent'],
      ['a left-to-right mark', 'Writer\u200Eagent'],
      ['a right-to-left mark', 'Writer\u200Fagent'],
      ['an Arabic letter mark', 'Writer\u061Cagent'],
      ['a soft hyphen', 'Wri\u00ADter agent'],
    ])('refuses a name that is %s', (_case, name) => {
      expect(() => build({ name })).toThrow(ValidationError);
    });

    it('accepts a name in any script, accents and emoji included', () => {
      expect(build({ name: 'Écrivain — 書記 ✍️' }).name).toBe('Écrivain — 書記 ✍️');
    });

    it('accepts a 60-character name', () => {
      expect(build({ name: 'n'.repeat(60) }).name).toHaveLength(60);
    });

    it('refuses a client with no grant type', () => {
      expect(() => build({ grantTypes: [] })).toThrow(ValidationError);
    });

    it('refuses an unknown grant type', () => {
      expect(() => build({ grantTypes: ['implicit'] })).toThrow(ValidationError);
    });

    it('refuses an authorization-code client without a redirect URI', () => {
      expect(() => build({ redirectUris: [] })).toThrow(ValidationError);
    });

    it('accepts a client without a redirect URI that never sends a person to one', () => {
      const client = build({ redirectUris: [], grantTypes: ['refresh_token'] });
      expect(client.redirectUris).toEqual([]);
    });

    it.each([
      ['plain http on a public host', 'http://agent.example.com/callback'],
      ['plain http on a host that starts with localhost', 'http://localhost.evil.com/callback'],
      ['plain http on a host that ends in localhost', 'http://evil-localhost/callback'],
      ['plain http on a host that starts with a loopback address', 'http://127.0.0.1.nip.io/callback'],
      ['plain http on a fully qualified localhost', 'http://localhost./callback'],
      ['a loopback host in capitals, which is not canonical', 'http://LOCALHOST/callback'],
      ['user information on localhost', 'http://user@localhost/callback'],
      ['a password on localhost', 'http://user:secret@localhost:8080/callback'],
      ['a fragment on localhost', 'http://localhost:8080/callback#done'],
      ['a fragment', 'https://agent.example.com/callback#done'],
      ['a wildcard', 'https://*.example.com/callback'],
      ['a custom scheme', 'agent://callback'],
      ['user information', 'https://user@agent.example.com/callback'],
      ['not a URL', 'callback'],
    ])('refuses a redirect URI with %s', (_case, uri) => {
      expect(() => build({ redirectUris: [uri] })).toThrow(ValidationError);
    });

    it.each([
      'http://127.0.0.1/callback',
      'http://127.0.0.1:7777/callback',
      'http://[::1]/callback',
      'http://localhost/callback',
      'http://localhost:8080/callback',
    ])('accepts the loopback redirect URI %s', (uri) => {
      expect(build({ redirectUris: [uri] }).redirectUris).toEqual([uri]);
    });

    it('refuses an unknown state or creation route', () => {
      expect(() => build({ state: 'ACTIVE' })).toThrow(ValidationError);
      expect(() => build({ createdVia: 'IMPORT' })).toThrow(ValidationError);
    });

    it('refuses an empty secret hash', () => {
      expect(() => build({ secretHash: '' })).toThrow(ValidationError);
    });

    it('is confidential when it has a secret hash', () => {
      expect(build({ secretHash: 'a'.repeat(64) }).isConfidential()).toBe(true);
    });
  });

  describe('redirect URI matching', () => {
    const client = AgentClient.create(
      fields({ redirectUris: ['https://agent.example.com/callback?x=1', 'http://127.0.0.1/cb', 'http://[::1]:9000/cb'] }),
    );

    it('matches a registered URI exactly', () => {
      expect(client.allowsRedirectUri('https://agent.example.com/callback?x=1')).toBe(true);
    });

    it.each([
      'https://agent.example.com/callback',
      'https://agent.example.com/callback?x=1&y=2',
      'https://agent.example.com/callback/',
      'https://AGENT.example.com/callback?x=1',
      'https://agent.example.com:443/callback?x=1',
      'https://agent.example.com/callback?x=1#frag',
    ])('refuses the near miss %s', (uri) => {
      expect(client.allowsRedirectUri(uri)).toBe(false);
    });

    it('lets a loopback registration without a port match any port', () => {
      expect(client.allowsRedirectUri('http://127.0.0.1:51234/cb')).toBe(true);
      expect(client.allowsRedirectUri('http://127.0.0.1/cb')).toBe(true);
    });

    it('keeps the path and host of a portless loopback registration exact', () => {
      expect(client.allowsRedirectUri('http://127.0.0.1:51234/other')).toBe(false);
      expect(client.allowsRedirectUri('http://localhost:51234/cb')).toBe(false);
    });

    it('ignores the port of a loopback registration that names one', () => {
      expect(client.allowsRedirectUri('http://[::1]:9000/cb')).toBe(true);
      expect(client.allowsRedirectUri('http://[::1]:9001/cb')).toBe(true);
      expect(client.allowsRedirectUri('http://[::1]/cb')).toBe(true);
      expect(client.allowsRedirectUri('http://[::1]:9000/other')).toBe(false);
    });

    it('never ignores the port of a website', () => {
      expect(client.allowsRedirectUri('https://agent.example.com:8443/callback?x=1')).toBe(false);
    });

    it('refuses something that is not a URL', () => {
      expect(client.allowsRedirectUri('not a url')).toBe(false);
    });

    describe('a localhost registration', () => {
      const local = AgentClient.create(fields({ redirectUris: ['http://localhost/callback', 'http://localhost:7000/fixed'] }));

      it('without a port matches any port, as the loopback addresses do', () => {
        expect(local.allowsRedirectUri('http://localhost/callback')).toBe(true);
        expect(local.allowsRedirectUri('http://localhost:33418/callback')).toBe(true);
        expect(local.allowsRedirectUri('http://localhost:65535/callback')).toBe(true);
      });

      it('with a port matches any port too', () => {
        expect(local.allowsRedirectUri('http://localhost:7000/fixed')).toBe(true);
        expect(local.allowsRedirectUri('http://localhost:7001/fixed')).toBe(true);
        expect(local.allowsRedirectUri('http://localhost/fixed')).toBe(true);
      });

      it.each([
        ['another path', 'http://localhost:33418/other'],
        ['a port out of range', 'http://localhost:65536/callback'],
        ['port zero', 'http://localhost:0/callback'],
        ['a port with a leading zero', 'http://localhost:080/callback'],
        ['user information', 'http://localhost:33418@evil.example/callback'],
        ['a look-alike host', 'http://localhost.evil.com:33418/callback'],
        ['a loopback address for the name', 'http://127.0.0.1:33418/callback'],
        ['https', 'https://localhost:33418/callback'],
        ['a fragment', 'http://localhost:33418/callback#x'],
      ])('refuses %s', (_case, uri) => {
        expect(local.allowsRedirectUri(uri)).toBe(false);
      });
    });
  });

  describe('state transitions', () => {
    const at = new Date('2026-12-01T10:00:00Z');

    it('approves a pending client', () => {
      const approved = build().approve(at);
      expect(approved.state).toBe('APPROVED');
      expect(approved.isUsable()).toBe(true);
      expect(approved.updatedAt).toEqual(at);
    });

    it('suspends and reinstates an approved client', () => {
      const suspended = build().approve(at).suspend(at);
      expect(suspended.state).toBe('SUSPENDED');
      expect(suspended.isUsable()).toBe(false);
      expect(suspended.reinstate(at).state).toBe('APPROVED');
    });

    it('removes a client from any live state, for good', () => {
      for (const state of ['PENDING', 'APPROVED', 'SUSPENDED']) {
        const removed = build({ state }).remove(at);
        expect(removed.state).toBe('REMOVED');
        expect(() => removed.approve(at)).toThrow(AgentStateTransitionError);
        expect(() => removed.reinstate(at)).toThrow(AgentStateTransitionError);
        expect(() => removed.remove(at)).toThrow(AgentStateTransitionError);
      }
    });

    it.each([
      ['approve an approved client', (client: AgentClient) => client.approve(at), 'APPROVED'],
      ['suspend a pending client', (client: AgentClient) => client.suspend(at), 'PENDING'],
      ['reinstate an approved client', (client: AgentClient) => client.reinstate(at), 'APPROVED'],
      ['approve a suspended client', (client: AgentClient) => client.approve(at), 'SUSPENDED'],
    ])('refuses to %s', (_case, transition, state) => {
      expect(() => transition(build({ state }))).toThrow(AgentStateTransitionError);
    });

    it('leaves the original untouched', () => {
      const pending = build();
      pending.approve(at);
      expect(pending.state).toBe('PENDING');
    });
  });

  describe('a program with an ID page', () => {
    const PAGE = 'https://agent.example.com/id.json';
    const at = new Date('2026-12-01T10:00:00Z');
    const later = (ms: number): Date => new Date(at.getTime() + ms);
    const HOUR = 3_600_000;
    const content = { name: 'Agent', redirectUris: ['http://127.0.0.1/cb', 'https://agent.example.com/cb'] };

    const requested = (overrides: Partial<AgentClientData> = {}): AgentClient =>
      build({ clientId: PAGE, name: 'agent.example.com', redirectUris: [], createdVia: 'METADATA_DOCUMENT', requestedByUserId: OWNER, ...overrides });
    const approved = (): AgentClient => requested().review(content, at).approve(at);

    it('is verified by its page, and a client with a plain id is not', () => {
      expect(requested().identity).toBe('verified');
      expect(requested().idPage?.host).toBe('agent.example.com');
      expect(build().identity).toBe('claimed');
      expect(build().idPage).toBeNull();
    });

    it.each<[string, Partial<AgentClientData>]>([
      ['a requested client with a plain id', { createdVia: 'METADATA_DOCUMENT' }],
      ['an added client with an ID page', { clientId: PAGE }],
      ['a self-registered client with an ID page', { clientId: PAGE, createdVia: 'DYNAMIC_REGISTRATION' }],
      ['a client with an ID page and a secret', { clientId: PAGE, createdVia: 'PRECONFIGURED', secretHash: 'a'.repeat(64) }],
      ['an approved client whose page was never read', { clientId: PAGE, createdVia: 'METADATA_DOCUMENT', redirectUris: [], state: 'APPROVED' }],
      ['a preconfigured client with a plain id and no return address', { createdVia: 'PRECONFIGURED', redirectUris: [] }],
    ])('refuses %s', (_case, overrides) => {
      expect(() => build(overrides)).toThrow(ValidationError);
    });

    it('may come with the installation, with an ID page or a plain id', () => {
      expect(build({ createdVia: 'PRECONFIGURED', clientId: PAGE, state: 'APPROVED' }).isUsable()).toBe(true);
      expect(build({ createdVia: 'PRECONFIGURED', state: 'APPROVED' }).isUsable()).toBe(true);
    });

    it('cannot be approved before its page was read, and allows no return address', () => {
      expect(requested().isUnread()).toBe(true);
      expect(() => requested().approve(at)).toThrow(AgentStateTransitionError);
      expect(requested().allowsRedirectUri('http://127.0.0.1/cb')).toBe(false);
    });

    it('takes name and return addresses from a review, and can then be approved', () => {
      const reviewed = requested().review(content, at);
      expect(reviewed).toMatchObject({ ...content, state: 'PENDING', reviewedAt: at, fetchedAt: at, changedSinceReview: false });
      expect(reviewed.requestedByUserId).toEqual(OWNER);
      expect(reviewed.approve(at).isUsable()).toBe(true);
    });

    it('gives every review a later version, even within one millisecond', () => {
      const first = requested().review(content, at);
      expect(first.review(content, at).updatedAt.getTime()).toBeGreaterThan(first.updatedAt.getTime());
    });

    it('waits for approval again when a review of an approved program finds another name or place', () => {
      expect(approved().review(content, later(1)).state).toBe('APPROVED');
      expect(approved().review({ ...content, redirectUris: ['http://127.0.0.1:99/x', 'https://agent.example.com/y'] }, later(1)).state).toBe('APPROVED');
      expect(approved().review({ ...content, name: 'Other' }, later(1)).state).toBe('PENDING');
      expect(approved().review({ ...content, redirectUris: ['https://other.example.com/cb'] }, later(1)).state).toBe('PENDING');
    });

    it('stays suspended through a review that finds nothing new', () => {
      expect(approved().suspend(at).review(content, later(1)).state).toBe('SUSPENDED');
    });

    it.each([
      ['name', { name: 'Other' }],
      ['host', { redirectUris: ['https://other.example.com/cb'] }],
      ['scheme', { redirectUris: ['https://127.0.0.1/cb', 'https://agent.example.com/cb'] }],
    ])('waits for approval again when a review of a suspended client finds a new %s', (_change, change) => {
      const reviewed = approved().suspend(at).review({ ...content, ...change }, later(1));
      expect(reviewed.state).toBe('PENDING');
      expect(() => reviewed.reinstate(later(2))).toThrow(AgentStateTransitionError);
    });

    it('refuses the review of a removed client and of one with no page', () => {
      expect(() => requested().remove(at).review(content, at)).toThrow(AgentStateTransitionError);
      expect(() => build().review(content, at)).toThrow(AgentStateTransitionError);
    });

    it('is due for another read once its copy is older than 24 hours, and one claim holds for ten minutes', () => {
      const client = approved();
      expect(client.claimPageRead(later(24 * HOUR))).toBeNull();
      const due = later(24 * HOUR + 1);
      const claimed = client.claimPageRead(due);
      expect(claimed?.fetchTriedAt).toEqual(due);
      expect(claimed?.updatedAt).toEqual(client.updatedAt);
      expect(claimed?.claimPageRead(new Date(due.getTime() + 599_999))).toBeNull();
      expect(claimed?.claimPageRead(new Date(due.getTime() + 600_000))).not.toBeNull();
    });

    it('is never due while it is not approved or has no page', () => {
      const due = later(48 * HOUR);
      expect(requested().claimPageRead(due)).toBeNull();
      expect(approved().suspend(at).claimPageRead(due)).toBeNull();
      expect(build().approve(at).claimPageRead(due)).toBeNull();
    });

    it('is due at once when it came with the installation and was never read', () => {
      const shipped = build({ clientId: PAGE, createdVia: 'PRECONFIGURED', state: 'APPROVED' });
      expect(shipped.claimPageRead(at)).not.toBeNull();
    });

    it('uses new ports and paths of the same places after an automatic read', () => {
      const client = approved();
      const redirectUris = ['http://127.0.0.1:4000/new', 'https://agent.example.com/new'];
      const refreshed = client.refresh({ ...content, redirectUris }, later(1));
      expect(refreshed).toMatchObject({ redirectUris, changedSinceReview: false, fetchedAt: later(1), state: 'APPROVED' });
      expect(refreshed.reviewedAt).toEqual(at);
    });

    it.each([
      ['name', { ...content, name: 'Other' }],
      ['added host', { ...content, redirectUris: [...content.redirectUris, 'https://evil.example/cb'] }],
      ['scheme', { ...content, redirectUris: ['https://127.0.0.1/cb', 'https://agent.example.com/cb'] }],
      ['website port', { ...content, redirectUris: ['http://127.0.0.1/cb', 'https://agent.example.com:8443/cb'] }],
      ['missing host', { ...content, redirectUris: ['https://agent.example.com/cb'] }],
    ])('flags another %s after an automatic read and keeps the reviewed copy', (_case, changed) => {
      const refreshed = approved().refresh(changed, later(1));
      expect(refreshed).toMatchObject({ ...content, changedSinceReview: true, state: 'APPROVED' });
      expect(refreshed.updatedAt.getTime()).toBeGreaterThan(at.getTime());
      const back = refreshed.refresh(content, later(2));
      expect(back.changedSinceReview).toBe(false);
    });

    it('keeps its version when an automatic read finds nothing new', () => {
      const refreshed = approved().refresh(content, later(1));
      expect(refreshed.updatedAt).toEqual(at);
      expect(refreshed.fetchedAt).toEqual(later(1));
    });

    it('ignores an automatic read that ends after a suspension or a later review', () => {
      const suspended = approved().suspend(at);
      expect(suspended.refresh({ ...content, name: 'Other' }, later(1))).toBe(suspended);
      const reviewed = approved().review(content, later(5));
      expect(reviewed.refresh({ ...content, name: 'Other' }, later(1))).toBe(reviewed);
    });
  });
});
