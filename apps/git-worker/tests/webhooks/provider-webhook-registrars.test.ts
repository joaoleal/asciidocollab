import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { GitProvider, type RepositoryWebhookRegistrar } from '@asciidocollab/domain';
import { createProviderApiClient } from '../../src/webhooks/provider-api-client.js';
import { createWebhookRegistrarRegistry } from '../../src/webhooks/webhook-registrar-registry.js';
import { MAX_HOOK_LISTING_PAGES } from '../../src/webhooks/provider-webhook-registrar.js';
import { RemoteEgressGuard } from '../../src/git/remote-egress-guard.js';
import type { PinnedHttpsRequest, PinnedHttpsResponse } from '../../src/git/pinned-https.js';
import type { HostAddressResolver } from '../../src/git/egress-allowlist.js';

/** One request the fake provider received. */
interface ReceivedRequest {
  method: string;
  path: string;
  headers: http.IncomingHttpHeaders;
  body: unknown;
}

/** The fake provider's scripted answer. */
interface ScriptedResponse {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
  hang?: boolean;
}

/** A local stand-in for a provider REST API: records every request, answers from a script. */
class FakeProvider {
  readonly received: ReceivedRequest[] = [];
  next: ScriptedResponse = { status: 201, body: { id: 1 } };
  /** Answers given in order before falling back to {@link next}. */
  readonly queue: ScriptedResponse[] = [];
  private readonly server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      this.received.push({
        method: request.method ?? '',
        path: request.url ?? '',
        headers: request.headers,
        body: text.length > 0 ? JSON.parse(text) : undefined,
      });
      const answer = this.queue.shift() ?? this.next;
      if (answer.hang) return;
      response.writeHead(answer.status, { 'content-type': 'application/json', ...answer.headers });
      response.end(answer.body === undefined ? '' : JSON.stringify(answer.body));
    });
  });

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
  }

  get port(): number {
    const address: AddressInfo | string | null = this.server.address();
    if (address === null || typeof address === 'string') throw new Error('not listening');
    return address.port;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

const TOKEN = 'provider-token-value';
const SECRET = 'shared-secret-value';
const CALLBACK = 'https://docs.example.com/api/git/webhooks/x/550e8400-e29b-41d4-a716-446655440010';
const CREDENTIAL = { token: TOKEN, accountUsername: null };

let provider: FakeProvider;

beforeEach(async () => {
  provider = new FakeProvider();
  await provider.start();
});

afterEach(async () => {
  await provider.stop();
});

function registrarFor(
  name: string,
  options: { allowedHosts?: string[]; loopbackExemptHosts?: string[]; timeoutMs?: number } = {},
): RepositoryWebhookRegistrar {
  const client = createProviderApiClient({
    allowedHosts: options.allowedHosts ?? ['127.0.0.1', 'github.com', 'bitbucket.org'],
    loopbackExemptHosts: options.loopbackExemptHosts ?? ['127.0.0.1'],
    timeoutMs: options.timeoutMs ?? 5000,
  });
  const registry = createWebhookRegistrarRegistry(client, {
    github: `http://127.0.0.1:${provider.port}`,
    bitbucketCloud: `http://127.0.0.1:${provider.port}/2.0`,
  });
  const registrar = registry.forProvider(GitProvider.create(name));
  if (registrar === undefined) throw new Error(`no registrar for ${name}`);
  return registrar;
}

/** The fake provider's own origin, for next-page links that stay on it. */
function origin(): string {
  return `http://127.0.0.1:${provider.port}`;
}

function gitlabRemoteUrl(): string {
  return `http://127.0.0.1:${provider.port}/group/subgroup/project.git`;
}

function dataCenterRemoteUrl(): string {
  return `http://127.0.0.1:${provider.port}/bitbucket/scm/DOCS/handbook.git`;
}

function onlyRequest(): ReceivedRequest {
  expect(provider.received).toHaveLength(1);
  return provider.received[0];
}

describe('GitHub webhook registrar', () => {
  const remoteUrl = 'https://github.com/acme/handbook.git';

  it('creates a push-only JSON web hook signed with the secret, authenticated with a Bearer token', async () => {
    provider.next = { status: 201, body: { id: 12_345, type: 'Repository' } };

    const outcome = await registrarFor('github').register({ remoteUrl, callbackUrl: CALLBACK, secret: SECRET, credential: CREDENTIAL });

    expect(outcome).toEqual({ ok: true, providerHookId: '12345' });
    const request = onlyRequest();
    expect(request.method).toBe('POST');
    expect(request.path).toBe('/repos/acme/handbook/hooks');
    expect(request.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(request.headers.accept).toBe('application/vnd.github+json');
    expect(request.headers['x-github-api-version']).toBe('2022-11-28');
    expect(request.headers['user-agent']).toBe('asciidocollab-git-worker');
    expect(request.headers['content-type']).toBe('application/json');
    expect(request.body).toEqual({
      name: 'web',
      active: true,
      events: ['push'],
      config: { url: CALLBACK, content_type: 'json', secret: SECRET, insecure_ssl: '0' },
    });
  });

  it('deletes the hook by id, and treats a hook already gone as deleted', async () => {
    provider.next = { status: 204 };
    expect(await registrarFor('github').deregister({ remoteUrl, providerHookId: '12345', credential: CREDENTIAL })).toEqual({ ok: true });
    expect(onlyRequest()).toMatchObject({ method: 'DELETE', path: '/repos/acme/handbook/hooks/12345' });

    provider.next = { status: 404, body: { message: 'Not Found' } };
    expect(await registrarFor('github').deregister({ remoteUrl, providerHookId: '12345', credential: CREDENTIAL })).toEqual({ ok: true });
  });

  it.each([
    [403, 'insufficient_permission'],
    [404, 'insufficient_permission'],
    [401, 'insufficient_permission'],
    [422, 'provider_rejected'],
    [429, 'provider_unreachable'],
    [502, 'provider_unreachable'],
  ])('maps a %s answer to %s', async (status, reason) => {
    provider.next = { status, body: { message: 'no' } };
    const outcome = await registrarFor('github').register({ remoteUrl, callbackUrl: CALLBACK, secret: SECRET, credential: CREDENTIAL });
    expect(outcome).toEqual({ ok: false, reason, detail: 'no' });
  });

  it("keeps GitHub's validation errors, not the generic sentence around them, as the refusal's detail", async () => {
    provider.next = { status: 422, body: { message: 'Validation Failed', errors: [{ resource: 'Hook', code: 'custom', message: 'Hook already exists on this repository' }] } };
    const outcome = await registrarFor('github').register({ remoteUrl, callbackUrl: CALLBACK, secret: SECRET, credential: CREDENTIAL });
    expect(outcome).toEqual({ ok: false, reason: 'provider_rejected', detail: 'Hook already exists on this repository' });
  });

  it('never repeats the token or the webhook secret a provider echoes back', async () => {
    provider.next = { status: 422, body: { message: `Secret ${SECRET} is not valid for token ${TOKEN}` } };
    const outcome = await registrarFor('github').register({ remoteUrl, callbackUrl: CALLBACK, secret: SECRET, credential: CREDENTIAL });
    expect(outcome).toEqual({ ok: false, reason: 'provider_rejected', detail: 'Secret [redacted] is not valid for token [redacted]' });
  });

  it('reports a refusal whose answer explains nothing without a detail', async () => {
    provider.next = { status: 422 };
    const outcome = await registrarFor('github').register({ remoteUrl, callbackUrl: CALLBACK, secret: SECRET, credential: CREDENTIAL });
    expect(outcome).toEqual({ ok: false, reason: 'provider_rejected' });
  });

  it('never follows a redirect, so the token cannot be carried to another host', async () => {
    provider.next = { status: 302, headers: { location: `http://127.0.0.1:${provider.port}/elsewhere` } };
    const outcome = await registrarFor('github').register({ remoteUrl, callbackUrl: CALLBACK, secret: SECRET, credential: CREDENTIAL });
    expect(outcome).toEqual({ ok: false, reason: 'provider_rejected' });
    expect(provider.received).toHaveLength(1);
  });

  it('rejects a success answer that carries no hook id', async () => {
    provider.next = { status: 201, body: { type: 'Repository' } };
    const outcome = await registrarFor('github').register({ remoteUrl, callbackUrl: CALLBACK, secret: SECRET, credential: CREDENTIAL });
    expect(outcome).toEqual({ ok: false, reason: 'provider_rejected' });
  });

  it('reports a remote that does not name owner/repository as unsupported, without calling the provider', async () => {
    const outcome = await registrarFor('github').register({
      remoteUrl: 'https://github.com/acme/handbook/extra.git',
      callbackUrl: CALLBACK,
      secret: SECRET,
      credential: CREDENTIAL,
    });
    expect(outcome).toEqual({ ok: false, reason: 'unsupported_remote' });
    expect(provider.received).toHaveLength(0);
  });

  it('refuses before connecting when the remote host is not on the egress allowlist', async () => {
    const outcome = await registrarFor('github', { allowedHosts: ['gitlab.com'] }).register({
      remoteUrl,
      callbackUrl: CALLBACK,
      secret: SECRET,
      credential: CREDENTIAL,
    });
    expect(outcome).toEqual({ ok: false, reason: 'host_not_allowed' });
    expect(provider.received).toHaveLength(0);
  });
});

describe('GitLab webhook registrar', () => {

  it('creates a push-only project hook carrying the secret token, addressed by the encoded project path', async () => {
    provider.next = { status: 201, body: { id: 7, url: CALLBACK } };

    const outcome = await registrarFor('gitlab').register({ remoteUrl: gitlabRemoteUrl(), callbackUrl: CALLBACK, secret: SECRET, credential: CREDENTIAL });

    expect(outcome).toEqual({ ok: true, providerHookId: '7' });
    const request = onlyRequest();
    expect(request.method).toBe('POST');
    expect(request.path).toBe('/api/v4/projects/group%2Fsubgroup%2Fproject/hooks');
    expect(request.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(request.body).toEqual({
      url: CALLBACK,
      token: SECRET,
      push_events: true,
      tag_push_events: false,
      merge_requests_events: false,
      issues_events: false,
      note_events: false,
      pipeline_events: false,
      enable_ssl_verification: true,
      description: 'AsciiDoCollab live updates',
    });
  });

  it('deletes the project hook by id', async () => {
    provider.next = { status: 204 };
    expect(await registrarFor('gitlab').deregister({ remoteUrl: gitlabRemoteUrl(), providerHookId: '7', credential: CREDENTIAL })).toEqual({ ok: true });
    expect(onlyRequest()).toMatchObject({ method: 'DELETE', path: '/api/v4/projects/group%2Fsubgroup%2Fproject/hooks/7' });
  });

  it('reports a token granted only the git scopes (no api scope) as lacking permission', async () => {
    provider.next = {
      status: 403,
      body: { error: 'insufficient_scope', error_description: 'The request requires higher privileges than provided by the access token.', scope: 'api' },
    };
    const outcome = await registrarFor('gitlab').register({ remoteUrl: gitlabRemoteUrl(), callbackUrl: CALLBACK, secret: SECRET, credential: CREDENTIAL });
    expect(outcome).toEqual({
      ok: false,
      reason: 'insufficient_permission',
      detail: 'insufficient_scope; The request requires higher privileges than provided by the access token.',
    });
  });

  it("keeps GitLab's field errors for a refused callback URL as the refusal's detail", async () => {
    provider.next = { status: 422, body: { message: { url: ['is blocked: Requests to the local network are not allowed'] } } };
    const outcome = await registrarFor('gitlab').register({ remoteUrl: gitlabRemoteUrl(), callbackUrl: CALLBACK, secret: SECRET, credential: CREDENTIAL });
    expect(outcome).toEqual({
      ok: false,
      reason: 'provider_rejected',
      detail: 'url is blocked: Requests to the local network are not allowed',
    });
  });

  it('refuses an API host that resolves to a loopback address unless it is exempted', async () => {
    const outcome = await registrarFor('gitlab', { loopbackExemptHosts: [] }).register({
      remoteUrl: gitlabRemoteUrl(),
      callbackUrl: CALLBACK,
      secret: SECRET,
      credential: CREDENTIAL,
    });
    expect(outcome).toEqual({ ok: false, reason: 'host_not_allowed' });
    expect(provider.received).toHaveLength(0);
  });

  it('reports a provider that never answers as unreachable once the timeout passes', async () => {
    provider.next = { status: 200, hang: true };
    const outcome = await registrarFor('gitlab', { timeoutMs: 200 }).register({
      remoteUrl: gitlabRemoteUrl(),
      callbackUrl: CALLBACK,
      secret: SECRET,
      credential: CREDENTIAL,
    });
    expect(outcome).toEqual({ ok: false, reason: 'provider_unreachable' });
  });

  it('reports a provider that refuses the connection as unreachable', async () => {
    const closedPortRemote = gitlabRemoteUrl();
    const registrar = registrarFor('gitlab');
    await provider.stop();
    const outcome = await registrar.register({ remoteUrl: closedPortRemote, callbackUrl: CALLBACK, secret: SECRET, credential: CREDENTIAL });
    expect(outcome).toEqual({ ok: false, reason: 'provider_unreachable' });
    provider = new FakeProvider();
    await provider.start();
  });
});

describe('Bitbucket Cloud webhook registrar', () => {
  const remoteUrl = 'https://bitbucket.org/workspace/handbook.git';

  it('creates a repo:push webhook with the signing secret and keeps the uuid it answers with', async () => {
    provider.next = { status: 201, body: { uuid: '{4f6e-a1}', url: CALLBACK } };

    const outcome = await registrarFor('bitbucket').register({ remoteUrl, callbackUrl: CALLBACK, secret: SECRET, credential: CREDENTIAL });

    expect(outcome).toEqual({ ok: true, providerHookId: '{4f6e-a1}' });
    const request = onlyRequest();
    expect(request.method).toBe('POST');
    expect(request.path).toBe('/2.0/repositories/workspace/handbook/hooks');
    expect(request.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(request.body).toEqual({
      description: 'AsciiDoCollab live updates',
      url: CALLBACK,
      active: true,
      events: ['repo:push'],
      secret: SECRET,
    });
  });

  it('deletes the hook by its encoded uuid', async () => {
    provider.next = { status: 204 };
    expect(await registrarFor('bitbucket').deregister({ remoteUrl, providerHookId: '{4f6e-a1}', credential: CREDENTIAL })).toEqual({ ok: true });
    expect(onlyRequest()).toMatchObject({ method: 'DELETE', path: '/2.0/repositories/workspace/handbook/hooks/%7B4f6e-a1%7D' });
  });

  it('reports an OAuth token granted without the webhook scope as lacking permission', async () => {
    provider.next = {
      status: 403,
      body: { type: 'error', error: { message: 'Your credentials lack one or more required privilege scopes.', detail: { required: ['webhook'], granted: ['repository', 'repository:write'] } } },
    };
    const outcome = await registrarFor('bitbucket').register({ remoteUrl, callbackUrl: CALLBACK, secret: SECRET, credential: CREDENTIAL });
    expect(outcome).toEqual({
      ok: false,
      reason: 'insufficient_permission',
      detail: 'Your credentials lack one or more required privilege scopes.',
    });
  });

  it('says why Bitbucket refused a callback URL, which it puts under the field, not in its generic message', async () => {
    provider.next = {
      status: 400,
      body: { type: 'error', error: { message: 'Bad request', fields: { url: ['Not an allowed webhook destination: not a publicly routable URL'] } } },
    };
    const outcome = await registrarFor('bitbucket').register({ remoteUrl, callbackUrl: CALLBACK, secret: SECRET, credential: CREDENTIAL });
    expect(outcome).toEqual({
      ok: false,
      reason: 'provider_rejected',
      detail: 'url: Not an allowed webhook destination: not a publicly routable URL',
    });
  });

  it("keeps Bitbucket's message when its refusal names no field", async () => {
    provider.next = { status: 400, body: { type: 'error', error: { message: 'Not an allowed webhook destination: URL resolution failed' } } };
    const outcome = await registrarFor('bitbucket').register({ remoteUrl, callbackUrl: CALLBACK, secret: SECRET, credential: CREDENTIAL });
    expect(outcome).toEqual({ ok: false, reason: 'provider_rejected', detail: 'Not an allowed webhook destination: URL resolution failed' });
  });
});

describe('Bitbucket Data Center webhook registrar', () => {

  it('creates a repo:refs_changed webhook under the server context path with the secret in its configuration', async () => {
    provider.next = { status: 201, body: { id: 10, name: 'AsciiDoCollab live updates' } };

    const outcome = await registrarFor('bitbucket-datacenter').register({
      remoteUrl: dataCenterRemoteUrl(),
      callbackUrl: CALLBACK,
      secret: SECRET,
      credential: { token: TOKEN, accountUsername: 'jdoe' },
    });

    expect(outcome).toEqual({ ok: true, providerHookId: '10' });
    const request = onlyRequest();
    expect(request.method).toBe('POST');
    expect(request.path).toBe('/bitbucket/rest/api/latest/projects/DOCS/repos/handbook/webhooks');
    expect(request.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(request.body).toEqual({
      name: 'AsciiDoCollab live updates',
      url: CALLBACK,
      active: true,
      events: ['repo:refs_changed'],
      configuration: { secret: SECRET },
    });
  });

  it('deletes the webhook by id', async () => {
    provider.next = { status: 204 };
    expect(
      await registrarFor('bitbucket-datacenter').deregister({ remoteUrl: dataCenterRemoteUrl(), providerHookId: '10', credential: CREDENTIAL }),
    ).toEqual({ ok: true });
    expect(onlyRequest()).toMatchObject({ method: 'DELETE', path: '/bitbucket/rest/api/latest/projects/DOCS/repos/handbook/webhooks/10' });
  });

  it('reports a remote outside the scm clone path as unsupported', async () => {
    const outcome = await registrarFor('bitbucket-datacenter').register({
      remoteUrl: `http://127.0.0.1:${provider.port}/DOCS/handbook.git`,
      callbackUrl: CALLBACK,
      secret: SECRET,
      credential: CREDENTIAL,
    });
    expect(outcome).toEqual({ ok: false, reason: 'unsupported_remote' });
  });
});

it('never puts the token or the secret in a request URL', async () => {
  provider.next = { status: 201, body: { id: 1 } };
  await registrarFor('github').register({ remoteUrl: 'https://github.com/a/b.git', callbackUrl: CALLBACK, secret: SECRET, credential: CREDENTIAL });
  expect(onlyRequest().path).not.toContain(TOKEN);
  expect(onlyRequest().path).not.toContain(SECRET);
});

/** A Data Center server's answer to a webhook registration, carrying the new hook's id. */
const HOOK_CREATED: PinnedHttpsResponse = { status: 201, bodyText: '{"id":7}' };

/**
 * A Data Center registrar whose egress guard resolves the named server with `resolveHost`, probes
 * nothing over the network, and records every request the pinned transport would have sent.
 */
function userServerRegistrar(resolveHost: HostAddressResolver) {
  const sent: PinnedHttpsRequest[] = [];
  const probed: string[] = [];
  const client = createProviderApiClient({
    allowedHosts: [],
    loopbackExemptHosts: [],
    timeoutMs: 5000,
    egressGuard: new RemoteEgressGuard({
      allowedHosts: [],
      resolveHost,
      userDataCenterServers: {
        enabled: true,
        denyCidrs: [],
        trustedCertificates: [],
        probe: {
          async confirm(target) {
            probed.push(target.address);
            return true;
          },
        },
      },
    }),
    pinnedTransport: async (request) => {
      sent.push(request);
      return HOOK_CREATED;
    },
  });
  const registrar = createWebhookRegistrarRegistry(client, { github: 'https://api.github.com', bitbucketCloud: 'https://api.bitbucket.org/2.0' })
    .forProvider(GitProvider.create('bitbucket-datacenter'));
  if (registrar === undefined) throw new Error('no Data Center registrar');
  return { registrar, sent, probed };
}

describe('Bitbucket Data Center webhook registrar on the server a connection named', () => {
  const SERVER = 'https://bitbucket.corp.example:7990/bb';
  const REMOTE = `${SERVER}/scm/DOCS/handbook.git`;

  it('registers on a private-network server that is on no allowlist, through the vetted address', async () => {
    const { registrar, sent, probed } = userServerRegistrar(async () => [{ address: '10.1.2.3' }]);

    const outcome = await registrar.register({
      remoteUrl: REMOTE,
      callbackUrl: CALLBACK,
      secret: SECRET,
      credential: { token: TOKEN, accountUsername: null, serverUrl: SERVER },
    });

    expect(outcome).toEqual({ ok: true, providerHookId: '7' });
    expect(probed).toEqual(['10.1.2.3']);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      method: 'POST',
      url: `${SERVER}/rest/api/latest/projects/DOCS/repos/handbook/webhooks`,
      address: '10.1.2.3',
    });
    expect(sent[0].headers?.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(provider.received).toEqual([]);
  });

  it('refuses a server that resolves to the metadata address, sending nothing', async () => {
    const { registrar, sent, probed } = userServerRegistrar(async () => [{ address: '169.254.169.254' }]);

    const outcome = await registrar.register({
      remoteUrl: REMOTE,
      callbackUrl: CALLBACK,
      secret: SECRET,
      credential: { token: TOKEN, accountUsername: null, serverUrl: SERVER },
    });

    expect(outcome).toEqual({ ok: false, reason: 'host_not_allowed' });
    expect(probed).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('refuses a remote that is not under the stored server, sending nothing', async () => {
    const { registrar, sent } = userServerRegistrar(async () => [{ address: '10.1.2.3' }]);

    const outcome = await registrar.deregister({
      remoteUrl: 'https://elsewhere.corp.example/scm/DOCS/handbook.git',
      providerHookId: '7',
      credential: { token: TOKEN, accountUsername: null, serverUrl: SERVER },
    });

    expect(outcome).toEqual({ ok: false, reason: 'host_not_allowed' });
    expect(sent).toEqual([]);
  });
});

describe('finding the hooks that deliver to a callback URL', () => {
  const OTHER = 'https://elsewhere.example.com/hook';

  it.each([
    [
      'github',
      'https://github.com/acme/handbook.git',
      '/repos/acme/handbook/hooks?per_page=100',
      [{ id: 1, config: { url: OTHER } }, { id: 2, config: { url: CALLBACK } }, { id: 3, config: { url: CALLBACK } }],
      ['2', '3'],
    ],
    [
      'gitlab',
      '',
      '/api/v4/projects/group%2Fsubgroup%2Fproject/hooks?per_page=100',
      [{ id: 7, url: CALLBACK }, { id: 8, url: OTHER }],
      ['7'],
    ],
    [
      'bitbucket',
      'https://bitbucket.org/workspace/handbook.git',
      '/2.0/repositories/workspace/handbook/hooks?pagelen=100',
      { values: [{ uuid: '{a}', url: OTHER }, { uuid: '{b}', url: CALLBACK }], pagelen: 100 },
      ['{b}'],
    ],
    [
      'bitbucket-datacenter',
      '',
      '/bitbucket/rest/api/latest/projects/DOCS/repos/handbook/webhooks?limit=100',
      { values: [{ id: 10, url: CALLBACK }, { id: 11, url: OTHER }], isLastPage: true },
      ['10'],
    ],
  ])('lists %s hooks at the largest page size and keeps those whose URL is exactly the callback', async (name, remote, path, body, expected) => {
    const remoteUrl = remote || (name === 'gitlab' ? gitlabRemoteUrl() : dataCenterRemoteUrl());
    provider.next = { status: 200, body };

    const outcome = await registrarFor(name).findHooks({ remoteUrl, callbackUrl: CALLBACK, credential: CREDENTIAL });

    expect(outcome).toEqual({ ok: true, providerHookIds: expected });
    const request = onlyRequest();
    expect(request.method).toBe('GET');
    expect(request.path).toBe(path);
    expect(request.headers.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it('reports a refused listing with the same reason a refused registration has', async () => {
    provider.next = { status: 403, body: { message: 'Must have admin rights to Repository.' } };
    const outcome = await registrarFor('github').findHooks({
      remoteUrl: 'https://github.com/acme/handbook.git',
      callbackUrl: CALLBACK,
      credential: CREDENTIAL,
    });
    expect(outcome).toEqual({ ok: false, reason: 'insufficient_permission', detail: 'Must have admin rights to Repository.' });
  });

  it('treats an answer that is not a hook list as a rejection, never as "no hooks"', async () => {
    provider.next = { status: 200, body: { unexpected: true } };
    const outcome = await registrarFor('github').findHooks({
      remoteUrl: 'https://github.com/acme/handbook.git',
      callbackUrl: CALLBACK,
      credential: CREDENTIAL,
    });
    expect(outcome).toEqual({ ok: false, reason: 'provider_rejected' });
  });
});

describe('finding the hooks across every page of the listing', () => {
  const OTHER = 'https://elsewhere.example.com/hook';

  it('follows GitHub’s Link header to the next page', async () => {
    const nextPage = `${origin()}/repos/acme/handbook/hooks?per_page=100&page=2`;
    provider.queue.push(
      {
        status: 200,
        body: [{ id: 1, config: { url: OTHER } }],
        headers: { link: `<${nextPage}>; rel="next", <${nextPage}>; rel="last"` },
      },
      { status: 200, body: [{ id: 2, config: { url: CALLBACK } }], headers: { link: `<${origin()}/repos/acme/handbook/hooks?per_page=100&page=1>; rel="first"` } },
    );

    const outcome = await registrarFor('github').findHooks({
      remoteUrl: 'https://github.com/acme/handbook.git',
      callbackUrl: CALLBACK,
      credential: CREDENTIAL,
    });

    expect(outcome).toEqual({ ok: true, providerHookIds: ['2'] });
    expect(provider.received.map((request) => request.path)).toEqual([
      '/repos/acme/handbook/hooks?per_page=100',
      '/repos/acme/handbook/hooks?per_page=100&page=2',
    ]);
    expect(provider.received.every((request) => request.headers.authorization === `Bearer ${TOKEN}`)).toBe(true);
  });

  it('follows GitLab’s x-next-page header when no Link header is sent', async () => {
    provider.queue.push(
      { status: 200, body: [{ id: 7, url: OTHER }], headers: { 'x-next-page': '2' } },
      { status: 200, body: [{ id: 8, url: CALLBACK }], headers: { 'x-next-page': '' } },
    );

    const outcome = await registrarFor('gitlab').findHooks({ remoteUrl: gitlabRemoteUrl(), callbackUrl: CALLBACK, credential: CREDENTIAL });

    expect(outcome).toEqual({ ok: true, providerHookIds: ['8'] });
    expect(provider.received.map((request) => request.path)).toEqual([
      '/api/v4/projects/group%2Fsubgroup%2Fproject/hooks?per_page=100',
      '/api/v4/projects/group%2Fsubgroup%2Fproject/hooks?per_page=100&page=2',
    ]);
  });

  it('follows Bitbucket Cloud’s next link', async () => {
    provider.queue.push(
      {
        status: 200,
        body: { values: [{ uuid: '{a}', url: OTHER }], next: `${origin()}/2.0/repositories/workspace/handbook/hooks?pagelen=100&page=2` },
      },
      { status: 200, body: { values: [{ uuid: '{b}', url: CALLBACK }] } },
    );

    const outcome = await registrarFor('bitbucket').findHooks({
      remoteUrl: 'https://bitbucket.org/workspace/handbook.git',
      callbackUrl: CALLBACK,
      credential: CREDENTIAL,
    });

    expect(outcome).toEqual({ ok: true, providerHookIds: ['{b}'] });
    expect(provider.received.map((request) => request.path)).toEqual([
      '/2.0/repositories/workspace/handbook/hooks?pagelen=100',
      '/2.0/repositories/workspace/handbook/hooks?pagelen=100&page=2',
    ]);
  });

  it('follows Bitbucket Data Center’s nextPageStart until the last page', async () => {
    provider.queue.push(
      { status: 200, body: { values: [{ id: 10, url: OTHER }], isLastPage: false, nextPageStart: 100 } },
      { status: 200, body: { values: [{ id: 11, url: CALLBACK }], isLastPage: true } },
    );

    const outcome = await registrarFor('bitbucket-datacenter').findHooks({
      remoteUrl: dataCenterRemoteUrl(),
      callbackUrl: CALLBACK,
      credential: CREDENTIAL,
    });

    expect(outcome).toEqual({ ok: true, providerHookIds: ['11'] });
    expect(provider.received.map((request) => request.path)).toEqual([
      '/bitbucket/rest/api/latest/projects/DOCS/repos/handbook/webhooks?limit=100',
      '/bitbucket/rest/api/latest/projects/DOCS/repos/handbook/webhooks?limit=100&start=100',
    ]);
  });

  it('stops at the page cap and reports the listing as too long rather than "no hooks"', async () => {
    let start = 0;
    for (let page = 0; page < MAX_HOOK_LISTING_PAGES + 2; page += 1) {
      start += 100;
      provider.queue.push({ status: 200, body: { values: [{ id: page, url: OTHER }], isLastPage: false, nextPageStart: start } });
    }

    const outcome = await registrarFor('bitbucket-datacenter').findHooks({
      remoteUrl: dataCenterRemoteUrl(),
      callbackUrl: CALLBACK,
      credential: CREDENTIAL,
    });

    expect(outcome).toEqual({ ok: false, reason: 'too_many_hooks' });
    expect(provider.received).toHaveLength(MAX_HOOK_LISTING_PAGES);
  });

  it('refuses a next-page link that leaves the hook collection, without following it', async () => {
    provider.queue.push({
      status: 200,
      body: [{ id: 1, config: { url: OTHER } }],
      headers: { link: '<http://169.254.169.254/latest/meta-data/>; rel="next"' },
    });

    const outcome = await registrarFor('github').findHooks({
      remoteUrl: 'https://github.com/acme/handbook.git',
      callbackUrl: CALLBACK,
      credential: CREDENTIAL,
    });

    expect(outcome).toEqual({ ok: false, reason: 'provider_rejected' });
    expect(provider.received).toHaveLength(1);
  });

  it('a failed later page fails the whole lookup', async () => {
    provider.queue.push(
      { status: 200, body: [{ id: 7, url: OTHER }], headers: { 'x-next-page': '2' } },
      { status: 503 },
    );

    const outcome = await registrarFor('gitlab').findHooks({ remoteUrl: gitlabRemoteUrl(), callbackUrl: CALLBACK, credential: CREDENTIAL });

    expect(outcome).toEqual({ ok: false, reason: 'provider_unreachable' });
  });
});

describe('verifying a registered hook still exists', () => {
  const remoteUrl = 'https://github.com/acme/handbook.git';

  it('reads the one hook and reports it present', async () => {
    provider.next = { status: 200, body: { id: 5, config: { url: CALLBACK } } };
    expect(await registrarFor('github').verify({ remoteUrl, providerHookId: '5', credential: CREDENTIAL })).toEqual({ ok: true, exists: true });
    expect(onlyRequest()).toMatchObject({ method: 'GET', path: '/repos/acme/handbook/hooks/5' });
  });

  it('reports a hook the provider answers 404 for as gone', async () => {
    provider.next = { status: 404, body: { message: 'Not Found' } };
    expect(await registrarFor('github').verify({ remoteUrl, providerHookId: '5', credential: CREDENTIAL })).toEqual({ ok: true, exists: false });
  });

  it('reports a refused or failed read as a failure, not as a missing hook', async () => {
    provider.next = { status: 401, body: { message: 'Bad credentials' } };
    expect(await registrarFor('github').verify({ remoteUrl, providerHookId: '5', credential: CREDENTIAL })).toEqual({
      ok: false,
      reason: 'insufficient_permission',
      detail: 'Bad credentials',
    });
    provider.next = { status: 503 };
    expect(await registrarFor('github').verify({ remoteUrl, providerHookId: '5', credential: CREDENTIAL })).toEqual({
      ok: false,
      reason: 'provider_unreachable',
    });
  });

  it('reads Bitbucket Data Center webhooks by id under the server context path', async () => {
    provider.next = { status: 200, body: { id: 10 } };
    expect(
      await registrarFor('bitbucket-datacenter').verify({ remoteUrl: dataCenterRemoteUrl(), providerHookId: '10', credential: CREDENTIAL }),
    ).toEqual({ ok: true, exists: true });
    expect(onlyRequest()).toMatchObject({ method: 'GET', path: '/bitbucket/rest/api/latest/projects/DOCS/repos/handbook/webhooks/10' });
  });
});

/** A GitLab remote on the fake provider, served under the `/gitlab` sub-path. */
function subPathRemote(): string {
  return `http://127.0.0.1:${provider.port}/gitlab/group/project.git`;
}

describe('GitLab served under a sub-path', () => {
  it('finds the API under the sub-path when the root answers 404, by asking each other split for its project', async () => {
    provider.queue.push({ status: 404, body: { message: '404 Not Found' } }, { status: 200, body: { id: 12 } });
    provider.next = { status: 201, body: { id: 7, url: CALLBACK } };

    const outcome = await registrarFor('gitlab').register({
      remoteUrl: subPathRemote(),
      callbackUrl: CALLBACK,
      secret: SECRET,
      credential: CREDENTIAL,
    });

    expect(outcome).toEqual({ ok: true, providerHookId: '7' });
    expect(provider.received.map((request) => `${request.method} ${request.path}`)).toEqual([
      'POST /api/v4/projects/gitlab%2Fgroup%2Fproject/hooks',
      'GET /gitlab/api/v4/projects/group%2Fproject',
      'POST /gitlab/api/v4/projects/group%2Fproject/hooks',
    ]);
  });

  it('keeps the root answer when no other split names a project', async () => {
    provider.queue.push({ status: 404 }, { status: 404 });

    const outcome = await registrarFor('gitlab').register({
      remoteUrl: subPathRemote(),
      callbackUrl: CALLBACK,
      secret: SECRET,
      credential: CREDENTIAL,
    });

    expect(outcome).toMatchObject({ ok: false, reason: 'insufficient_permission' });
    expect(provider.received.map((request) => `${request.method} ${request.path}`)).toEqual([
      'POST /api/v4/projects/gitlab%2Fgroup%2Fproject/hooks',
      'GET /gitlab/api/v4/projects/group%2Fproject',
    ]);
  });

  it('remembers where it found the project, so later calls go there at once', async () => {
    const registrar = registrarFor('gitlab');
    provider.queue.push({ status: 404 }, { status: 200, body: { id: 12 } }, { status: 200, body: [] });
    await registrar.findHooks({ remoteUrl: subPathRemote(), callbackUrl: CALLBACK, credential: CREDENTIAL });
    provider.received.length = 0;
    provider.next = { status: 204 };

    await registrar.deregister({ remoteUrl: subPathRemote(), providerHookId: '7', credential: CREDENTIAL });

    expect(provider.received.map((request) => `${request.method} ${request.path}`)).toEqual([
      'DELETE /gitlab/api/v4/projects/group%2Fproject/hooks/7',
    ]);
  });

  it('asks no other split when the root answers anything but 404', async () => {
    provider.queue.push({ status: 401 });

    const outcome = await registrarFor('gitlab').register({
      remoteUrl: subPathRemote(),
      callbackUrl: CALLBACK,
      secret: SECRET,
      credential: CREDENTIAL,
    });

    expect(outcome).toMatchObject({ ok: false, reason: 'insufficient_permission' });
    expect(provider.received).toHaveLength(1);
  });
});

/**
 * A GitLab registrar whose remote host the administrator listed as internal: its API host is
 * resolved and vetted by the egress guard, and every call goes to the vetted address.
 */
function internalHostRegistrar(resolveHost: HostAddressResolver) {
  const sent: PinnedHttpsRequest[] = [];
  const client = createProviderApiClient({
    allowedHosts: ['gitlab.internal'],
    loopbackExemptHosts: [],
    timeoutMs: 5000,
    resolveHost,
    egressGuard: new RemoteEgressGuard({
      allowedHosts: ['gitlab.internal'],
      resolveHost,
      internalHosts: { hosts: ['gitlab.internal'], trustedCertificates: [] },
    }),
    pinnedTransport: async (request) => {
      sent.push(request);
      return HOOK_CREATED;
    },
  });
  const registrar = createWebhookRegistrarRegistry(client, { github: 'https://api.github.com', bitbucketCloud: 'https://api.bitbucket.org/2.0' })
    .forProvider(GitProvider.create('gitlab'));
  if (registrar === undefined) throw new Error('no GitLab registrar');
  return { registrar, sent };
}

describe('GitLab webhook registrar on an internal server', () => {
  const REMOTE = 'https://gitlab.internal/docs/handbook.git';

  it('registers on a server on a private network through the vetted address', async () => {
    const { registrar, sent } = internalHostRegistrar(async () => [{ address: '10.20.30.40' }]);

    const outcome = await registrar.register({ remoteUrl: REMOTE, callbackUrl: CALLBACK, secret: SECRET, credential: CREDENTIAL });

    expect(outcome).toEqual({ ok: true, providerHookId: '7' });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      method: 'POST',
      url: 'https://gitlab.internal/api/v4/projects/docs%2Fhandbook/hooks',
      address: '10.20.30.40',
    });
    expect(provider.received).toEqual([]);
  });

  it('refuses a server that resolves to the metadata address, sending nothing', async () => {
    const { registrar, sent } = internalHostRegistrar(async () => [{ address: '169.254.169.254' }]);

    const outcome = await registrar.register({ remoteUrl: REMOTE, callbackUrl: CALLBACK, secret: SECRET, credential: CREDENTIAL });

    expect(outcome).toMatchObject({ ok: false, reason: 'host_not_allowed' });
    expect(sent).toEqual([]);
  });
});
