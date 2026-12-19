import { createHmac } from 'node:crypto';
import { GitProvider, type WebhookDelivery } from '@asciidocollab/domain';
import { createWebhookProviderAdapterRegistry } from '../../../src/services/git-webhooks/webhook-provider-adapter-registry';

const SECRET = 'per-repository-secret';

function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function hubSignature(secret: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

function adapterFor(provider: string) {
  const adapter = createWebhookProviderAdapterRegistry().forProvider(GitProvider.create(provider));
  if (adapter === undefined) throw new Error(`no adapter for ${provider}`);
  return adapter;
}

function delivery(headers: Record<string, string>, body: string): WebhookDelivery {
  return { headers, rawBody: bytes(body) };
}

describe('webhook provider adapters', () => {
  it('serves every supported provider', () => {
    for (const provider of ['github', 'gitlab', 'bitbucket', 'bitbucket-datacenter']) {
      expect(createWebhookProviderAdapterRegistry().forProvider(GitProvider.create(provider))).toBeDefined();
    }
  });

  describe('GitHub', () => {
    const github = adapterFor('github');
    const body = JSON.stringify({ ref: 'refs/heads/main', after: 'abc', deleted: false });

    it("verifies GitHub's published test vector", () => {
      // From GitHub's "Validating webhook deliveries" documentation.
      const vector = delivery(
        { 'x-hub-signature-256': 'sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17' },
        'Hello, World!',
      );
      expect(github.verifier.verify(vector, "It's a Secret to Everybody")).toBe(true);
    });

    it('accepts an X-Hub-Signature-256 HMAC over the raw body and rejects any other', () => {
      expect(github.verifier.verify(delivery({ 'x-hub-signature-256': hubSignature(SECRET, body) }, body), SECRET)).toBe(true);
      expect(github.verifier.verify(delivery({ 'x-hub-signature-256': hubSignature('other', body) }, body), SECRET)).toBe(false);
      expect(github.verifier.verify(delivery({ 'x-hub-signature-256': hubSignature(SECRET, body) }, `${body} `), SECRET)).toBe(false);
    });

    it.each([
      ['no signature header', {}],
      ['the legacy SHA-1 header only', { 'x-hub-signature': `sha1=${'0'.repeat(40)}` }],
      ['a malformed digest', { 'x-hub-signature-256': 'sha256=zz' }],
      ['a truncated digest', { 'x-hub-signature-256': hubSignature(SECRET, body).slice(0, 40) }],
      ['an unknown algorithm', { 'x-hub-signature-256': hubSignature(SECRET, body).replace('sha256', 'sha512') }],
    ])('rejects %s without throwing', (_label, headers) => {
      expect(github.verifier.verify(delivery(headers, body), SECRET)).toBe(false);
    });

    it('parses a push into the pushed ref, a ping, and anything else as other', () => {
      expect(github.parser.parse(delivery({ 'x-github-event': 'push' }, body))).toEqual({ kind: 'push', refs: ['refs/heads/main'] });
      expect(github.parser.parse(delivery({ 'x-github-event': 'ping' }, '{"zen":"x","hook_id":1}'))).toEqual({ kind: 'ping' });
      expect(github.parser.parse(delivery({ 'x-github-event': 'issues' }, '{}'))).toEqual({ kind: 'other' });
    });

    it('treats a push whose ref it cannot read as a push to unknown refs', () => {
      expect(github.parser.parse(delivery({ 'x-github-event': 'push' }, 'not json'))).toEqual({ kind: 'push', refs: null });
      expect(github.parser.parse(delivery({ 'x-github-event': 'push' }, '{"ref":7}'))).toEqual({ kind: 'push', refs: null });
    });
  });

  describe('GitLab', () => {
    const gitlab = adapterFor('gitlab');
    const body = JSON.stringify({ object_kind: 'push', ref: 'refs/heads/develop', after: 'abc' });

    it('accepts exactly the configured X-Gitlab-Token', () => {
      expect(gitlab.verifier.verify(delivery({ 'x-gitlab-token': SECRET }, body), SECRET)).toBe(true);
      expect(gitlab.verifier.verify(delivery({ 'x-gitlab-token': `${SECRET}x` }, body), SECRET)).toBe(false);
      expect(gitlab.verifier.verify(delivery({ 'x-gitlab-token': SECRET.slice(1) }, body), SECRET)).toBe(false);
      expect(gitlab.verifier.verify(delivery({}, body), SECRET)).toBe(false);
    });

    it('parses a Push Hook into its ref and ignores other events', () => {
      expect(gitlab.parser.parse(delivery({ 'x-gitlab-event': 'Push Hook' }, body))).toEqual({
        kind: 'push',
        refs: ['refs/heads/develop'],
      });
      expect(gitlab.parser.parse(delivery({ 'x-gitlab-event': 'Tag Push Hook' }, body))).toEqual({ kind: 'other' });
      expect(gitlab.parser.parse(delivery({ 'x-gitlab-event': 'Push Hook' }, '[]'))).toEqual({ kind: 'push', refs: null });
    });
  });

  describe('Bitbucket Cloud', () => {
    const cloud = adapterFor('bitbucket');
    const body = JSON.stringify({
      push: {
        changes: [
          { new: { type: 'branch', name: 'main', target: { hash: 'abc' } }, old: { type: 'branch', name: 'main' } },
          { new: null, old: { type: 'branch', name: 'gone' } },
          { new: { type: 'tag', name: 'v1' }, old: null },
        ],
      },
    });

    it('accepts an X-Hub-Signature HMAC-SHA256 over the raw body and rejects any other', () => {
      expect(cloud.verifier.verify(delivery({ 'x-hub-signature': hubSignature(SECRET, body) }, body), SECRET)).toBe(true);
      expect(cloud.verifier.verify(delivery({ 'x-hub-signature': hubSignature('other', body) }, body), SECRET)).toBe(false);
      expect(cloud.verifier.verify(delivery({}, body), SECRET)).toBe(false);
    });

    it('parses repo:push into every branch and tag ref it changed, including a deleted branch', () => {
      expect(cloud.parser.parse(delivery({ 'x-event-key': 'repo:push' }, body))).toEqual({
        kind: 'push',
        refs: ['refs/heads/main', 'refs/heads/gone', 'refs/tags/v1'],
      });
    });

    it('treats an unreadable repo:push as a push to unknown refs, and other keys as other', () => {
      expect(cloud.parser.parse(delivery({ 'x-event-key': 'repo:push' }, '{"push":{}}'))).toEqual({ kind: 'push', refs: null });
      expect(cloud.parser.parse(delivery({ 'x-event-key': 'pullrequest:created' }, '{}'))).toEqual({ kind: 'other' });
    });
  });

  describe('Bitbucket Data Center', () => {
    const dataCenter = adapterFor('bitbucket-datacenter');
    const body = JSON.stringify({
      eventKey: 'repo:refs_changed',
      changes: [
        { ref: { id: 'refs/heads/master', displayId: 'master', type: 'BRANCH' }, refId: 'refs/heads/master', type: 'UPDATE' },
      ],
    });

    it('accepts an X-Hub-Signature HMAC-SHA256 over the raw body and rejects any other', () => {
      expect(dataCenter.verifier.verify(delivery({ 'x-hub-signature': hubSignature(SECRET, body) }, body), SECRET)).toBe(true);
      expect(dataCenter.verifier.verify(delivery({ 'x-hub-signature': hubSignature('x', body) }, body), SECRET)).toBe(false);
    });

    it('parses repo:refs_changed into the changed refs, the test-connection ping, and others', () => {
      expect(dataCenter.parser.parse(delivery({ 'x-event-key': 'repo:refs_changed' }, body))).toEqual({
        kind: 'push',
        refs: ['refs/heads/master'],
      });
      expect(dataCenter.parser.parse(delivery({ 'x-event-key': 'diagnostics:ping' }, '{"test":true}'))).toEqual({ kind: 'ping' });
      expect(dataCenter.parser.parse(delivery({ 'x-event-key': 'repo:modified' }, '{}'))).toEqual({ kind: 'other' });
      expect(dataCenter.parser.parse(delivery({ 'x-event-key': 'repo:refs_changed' }, 'nope'))).toEqual({ kind: 'push', refs: null });
    });
  });
});
