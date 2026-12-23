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
      expect(client.allowsRedirectUri('http://[::1]:51234/cb')).toBe(false);
    });

    it('matches a loopback registration with a port exactly', () => {
      expect(client.allowsRedirectUri('http://[::1]:9000/cb')).toBe(true);
      expect(client.allowsRedirectUri('http://[::1]:9001/cb')).toBe(false);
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

      it('with a port matches that port only', () => {
        expect(local.allowsRedirectUri('http://localhost:7000/fixed')).toBe(true);
        expect(local.allowsRedirectUri('http://localhost:7001/fixed')).toBe(false);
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
});
