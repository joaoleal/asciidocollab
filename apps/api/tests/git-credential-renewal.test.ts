import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { Email, GitProvider, Project, ProjectId, ProjectName, User, UserId } from '@asciidocollab/domain';
import {
  PrismaGitCredentialRenewals,
  PrismaGitCredentialStore,
  PrismaProjectRepository,
  PrismaUserRepository,
  SessionEncryption,
} from '@asciidocollab/infrastructure';
import { GitCredentialRenewal, type GitCredentialRenewalDeps } from '../src/lib/git-credential-renewal';
import { gitCredentialRenewalRoute } from '../src/routes/internal/git-credential-renewal';
import type { GitOAuthProviderConfig } from '../src/config/schema-git';
import { decorateApp } from './helpers/decorate-app';
import { startTestContainer, stopTestContainer, type TestContainer } from './helpers/prisma-test-container';
import { StandInTokenEndpoint } from './helpers/stand-in-token-endpoint';

const MINUTE_MS = 60_000;
/** How often the renewal tries to store new tokens before it answers the request. */
const STORE_ATTEMPTS_BEFORE_ANSWERING = 5;
const CLIENT_SECRET = 'the-client-secret';
const UNCONFIGURED: GitOAuthProviderConfig = {
  clientId: '', clientSecret: '', redirectUri: '', scopes: '', authorizeUrl: '', tokenUrl: '',
};

/**
 * The real credential table, except that storing a renewal fails `failures` times first, running
 * `afterFailure` after each.
 */
function renewalsFailingToStore(
  real: PrismaGitCredentialRenewals,
  failures: number,
  afterFailure: () => Promise<void> = async () => undefined,
): GitCredentialRenewalDeps['renewals'] & { attempts: number } {
  const renewals = {
    attempts: 0,
    lifetimeOf: real.lifetimeOf.bind(real),
    claim: real.claim.bind(real),
    forgetRefused: real.forgetRefused.bind(real),
    release: real.release.bind(real),
    holdClaim: real.holdClaim.bind(real),
    complete: async (...completion: Parameters<PrismaGitCredentialRenewals['complete']>) => {
      renewals.attempts += 1;
      if (renewals.attempts <= failures) {
        await afterFailure();
        throw new Error('the database is out of order');
      }
      return real.complete(...completion);
    },
  };
  return renewals;
}

/** Waits until `condition` holds, for ten seconds at most. */
async function eventually(condition: () => Promise<boolean> | boolean): Promise<void> {
  const giveUpAt = Date.now() + 10_000;
  while (!(await condition())) {
    if (Date.now() > giveUpAt) throw new Error('the condition never held');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe('renewing the access token of a guided connection', () => {
  const encryption = new SessionEncryption({ encryptionKey: Buffer.alloc(32, 7).toString('base64') });
  let container: TestContainer;
  let store: PrismaGitCredentialStore;
  let endpoint: StandInTokenEndpoint;
  let app: FastifyInstance;
  let projectId: ProjectId;
  let ownerId: UserId;
  let logged: string[];
  let endpointUrl: string;

  beforeAll(async () => {
    container = await startTestContainer();
    store = new PrismaGitCredentialStore(container.client, encryption);
  });

  afterAll(async () => {
    await stopTestContainer(container);
  });

  beforeEach(async () => {
    const owner = new User(UserId.create(randomUUID()), Email.create(`${randomUUID()}@example.com`), 'Owner', 'hash', [], null, null);
    await new PrismaUserRepository(container.client).save(owner);
    ownerId = owner.id;
    projectId = ProjectId.create(randomUUID());
    await new PrismaProjectRepository(container.client).save(new Project(projectId, ProjectName.create('Handbook'), null, [], null));
    endpoint = new StandInTokenEndpoint('refresh-token-0');
    endpointUrl = await endpoint.listen();
    app = await serve(endpointUrl);
  });

  afterEach(async () => {
    await app.close();
    await endpoint.close();
  });

  async function serve(
    tokenUrl: string,
    maxWaitMs?: number,
    options: { renewals?: GitCredentialRenewalDeps['renewals']; storeRetry?: GitCredentialRenewalDeps['storeRetry'] } = {},
  ): Promise<FastifyInstance> {
    logged = [];
    const log = (fields: Record<string, unknown>, message: string) => {
      logged.push(`${message} ${JSON.stringify(fields)}`);
    };
    const server = Fastify();
    decorateApp(server, 'services', {
      gitCredentialRenewal: new GitCredentialRenewal({
        renewals: options.renewals ?? new PrismaGitCredentialRenewals(container.client, encryption),
        oauth: {
          stateEncryptionKey: '',
          github: UNCONFIGURED,
          gitlab: {
            ...UNCONFIGURED,
            clientId: 'the-client-id',
            clientSecret: CLIENT_SECRET,
            redirectUri: 'https://docs.example.com/api/git/oauth/gitlab/callback',
            tokenUrl,
          },
          bitbucket: UNCONFIGURED,
        },
        logger: { warn: log, error: log },
        ...(maxWaitMs === undefined ? {} : { maxWaitMs }),
        ...(options.storeRetry === undefined ? {} : { storeRetry: options.storeRetry }),
      }),
    });
    await server.register(gitCredentialRenewalRoute);
    return server;
  }

  async function connect(expiresInMs: number | null, options: { provider?: string; refreshToken?: string | null } = {}) {
    await store.save(projectId, {
      token: 'access-token-0',
      provider: GitProvider.create(options.provider ?? 'gitlab'),
      createdByUserId: ownerId,
      refreshToken: options.refreshToken === undefined ? 'refresh-token-0' : options.refreshToken,
      expiresAt: expiresInMs === null ? null : new Date(Date.now() + expiresInMs),
    });
  }

  async function renew(server = app): Promise<unknown> {
    const response = await server.inject({
      method: 'POST',
      url: '/internal/git/credential-renewal',
      payload: { projectId: projectId.value },
    });
    expect(response.statusCode).toBe(200);
    return response.json();
  }

  async function storedToken(): Promise<string | undefined> {
    const credential = await store.loadDecrypted(projectId);
    return credential?.token;
  }

  it('gets a new token for an expired one, with what GitLab documents for that', async () => {
    await connect(-MINUTE_MS);

    expect(await renew()).toEqual({ outcome: 'usable' });

    expect(await storedToken()).toBe('access-token-1');
    expect(endpoint.requests.map((form) => Object.fromEntries(form))).toEqual([
      {
        grant_type: 'refresh_token',
        refresh_token: 'refresh-token-0',
        client_id: 'the-client-id',
        client_secret: CLIENT_SECRET,
        redirect_uri: 'https://docs.example.com/api/git/oauth/gitlab/callback',
      },
    ]);
  });

  it('keeps going when every renewal replaces the refresh token', async () => {
    await connect(-MINUTE_MS);
    endpoint.expiresIn = 1;

    for (const expected of ['access-token-1', 'access-token-2', 'access-token-3']) {
      expect(await renew()).toEqual({ outcome: 'usable' });
      expect(await storedToken()).toBe(expected);
    }
  });

  it('asks the provider once when many need the token at the same time', async () => {
    await connect(-MINUTE_MS);
    endpoint.delayMs = 300;

    const outcomes = await Promise.all(Array.from({ length: 6 }, () => renew()));

    expect(outcomes).toEqual(Array.from({ length: 6 }, () => ({ outcome: 'usable' })));
    expect(endpoint.requests).toHaveLength(1);
    expect(await storedToken()).toBe('access-token-1');
  });

  it.each([
    ['works for a while', 10 * MINUTE_MS],
    ['does not expire', null],
  ])('leaves a token alone that %s', async (_name, expiresInMs) => {
    await connect(expiresInMs);

    expect(await renew()).toEqual({ outcome: 'usable' });

    expect(endpoint.requests).toHaveLength(0);
    expect(await storedToken()).toBe('access-token-0');
  });

  it('reports a refused renewal, and does not bother the provider again', async () => {
    await connect(-MINUTE_MS);
    endpoint.mode = 'refuses';

    expect(await renew()).toEqual({ outcome: 'refused' });
    expect(await renew()).toEqual({ outcome: 'refused' });

    expect(endpoint.requests).toHaveLength(1);
  });

  it('lets the last minutes of a token be used after its renewal was refused', async () => {
    await connect(2 * MINUTE_MS);
    endpoint.mode = 'refuses';

    expect(await renew()).toEqual({ outcome: 'usable' });
    expect(await storedToken()).toBe('access-token-0');
  });

  it('reports an expired token that cannot be renewed at all as refused', async () => {
    await connect(-MINUTE_MS, { refreshToken: null });

    expect(await renew()).toEqual({ outcome: 'refused' });
  });

  it('keeps the refresh token while the provider is out of order, and uses it afterwards', async () => {
    await connect(-MINUTE_MS);
    endpoint.mode = 'fails';
    expect(await renew()).toEqual({ outcome: 'unavailable' });

    endpoint.mode = 'renews';
    expect(await renew()).toEqual({ outcome: 'usable' });
    expect(await storedToken()).toBe('access-token-1');
  });

  it('cannot renew what the administrator no longer offers, and says so in the log', async () => {
    await connect(-MINUTE_MS, { provider: 'bitbucket' });

    expect(await renew()).toEqual({ outcome: 'unavailable' });
    expect(logged.join('\n')).toContain('no longer configured');
  });

  it('gives up waiting for a renewal that does not end', async () => {
    await connect(-MINUTE_MS);
    await new PrismaGitCredentialRenewals(container.client, encryption).claim(projectId, new Date());
    const impatient = await serve('http://127.0.0.1:1', 50);

    expect(await renew(impatient)).toEqual({ outcome: 'unavailable' });
    await impatient.close();
  });

  it('keeps a token typed in by the owner while the old connection was being renewed', async () => {
    await connect(-MINUTE_MS);
    endpoint.delayMs = 300;

    const renewing = renew();
    while (endpoint.requests.length === 0) await new Promise((resolve) => setTimeout(resolve, 10));
    await store.save(projectId, { token: 'typed-in-token', provider: GitProvider.create('gitlab'), createdByUserId: ownerId });

    expect(await renewing).toEqual({ outcome: 'usable' });
    expect(await storedToken()).toBe('typed-in-token');
  });

  it('puts no token or secret into the answer or the log', async () => {
    await connect(-MINUTE_MS);
    const renewed = JSON.stringify(await renew());
    await connect(-MINUTE_MS);
    const refused = JSON.stringify(await renew());

    const said = [renewed, refused, ...logged].join('\n');
    expect(said).toContain('refused');
    for (const secret of ['access-token', 'refresh-token', CLIENT_SECRET]) expect(said).not.toContain(secret);
  });

  describe('when the renewed tokens cannot be stored at once', () => {
    it('answers instead of failing the request, and keeps trying until the new tokens are stored', async () => {
      await connect(-MINUTE_MS);
      const renewals = renewalsFailingToStore(new PrismaGitCredentialRenewals(container.client, encryption), 8);
      const patient = await serve(endpointUrl, undefined, { renewals, storeRetry: { intervalMs: 10, giveUpAfterMs: 5000 } });

      expect(await renew(patient)).toEqual({ outcome: 'unavailable' });

      await eventually(async () => (await storedToken()) === 'access-token-1');
      expect(endpoint.requests).toHaveLength(1);
      expect(await renew(patient)).toEqual({ outcome: 'usable' });
      await patient.close();
    });

    it('goes on storing past the lapse of its claim while the database cannot even be reached to hold it', async () => {
      await connect(-MINUTE_MS);
      const real = new PrismaGitCredentialRenewals(container.client, encryption);
      const renewals = renewalsFailingToStore(real, STORE_ATTEMPTS_BEFORE_ANSWERING + 4);
      // The claim was taken long enough ago that it lapses while the database is out of reach…
      renewals.claim = async (...claimed: Parameters<PrismaGitCredentialRenewals['claim']>) => {
        const claim = await real.claim(...claimed);
        return claim === null ? null : { ...claim, claimedAt: new Date(claim.claimedAt.getTime() - 55_000) };
      };
      // …so it cannot be held either. Nobody else can claim meanwhile, for the same reason.
      renewals.holdClaim = async () => {
        throw new Error('the database is out of order');
      };
      const patient = await serve(endpointUrl, undefined, { renewals, storeRetry: { intervalMs: 10, giveUpAfterMs: 5000 } });

      expect(await renew(patient)).toEqual({ outcome: 'unavailable' });

      await eventually(async () => (await storedToken()) === 'access-token-1');
      expect(logged.join('\n')).not.toContain('were lost');
      await patient.close();
    });

    it('never says the tokens were stored after another renewal took over its lapsed claim', async () => {
      await connect(-MINUTE_MS);
      const real = new PrismaGitCredentialRenewals(container.client, encryption);
      let tookOver = false;
      const renewals = renewalsFailingToStore(real, 6, async () => {
        // Another process claims once this claim has lapsed, and sends the refresh token the provider voided.
        if (!tookOver && renewals.attempts === STORE_ATTEMPTS_BEFORE_ANSWERING) {
          tookOver = (await real.claim(projectId, new Date(Date.now() + 2 * MINUTE_MS))) !== null;
        }
      });
      const patient = await serve(endpointUrl, undefined, { renewals, storeRetry: { intervalMs: 10, giveUpAfterMs: 2000 } });

      expect(await renew(patient)).toEqual({ outcome: 'unavailable' });

      await eventually(() => logged.some((line) => line.includes('were lost')));
      expect(tookOver).toBe(true);
      expect(logged.join('\n')).not.toContain('stored after all');
      await patient.close();
    });

    it('keeps its claim from lapsing while it goes on storing the new tokens', async () => {
      const claimedAround = Date.now();
      await connect(-MINUTE_MS);
      const real = new PrismaGitCredentialRenewals(container.client, encryption);
      const renewals = renewalsFailingToStore(real, Number.POSITIVE_INFINITY);
      const patient = await serve(endpointUrl, undefined, { renewals, storeRetry: { intervalMs: 10, giveUpAfterMs: 3000 } });

      expect(await renew(patient)).toEqual({ outcome: 'unavailable' });
      await eventually(() => renewals.attempts >= STORE_ATTEMPTS_BEFORE_ANSWERING + 2);

      // Past the lapse of the claim as it was first taken, but not of the claim as it was held since.
      expect(await real.claim(projectId, new Date(claimedAround + 61_500))).toBeNull();
      await eventually(() => logged.some((line) => line.includes('were lost')));
      await patient.close();
    });

    it('lets the next renewal go ahead once it gives up, and says loudly that the new tokens were lost', async () => {
      await connect(-MINUTE_MS);
      const real = new PrismaGitCredentialRenewals(container.client, encryption);
      const renewals = renewalsFailingToStore(real, Number.POSITIVE_INFINITY);
      // A slow release, as on a busy database: the claim must be free by the time the loss is said.
      renewals.release = async (...released: Parameters<PrismaGitCredentialRenewals['release']>) => {
        await new Promise((resolve) => setTimeout(resolve, 300));
        return real.release(...released);
      };
      const patient = await serve(endpointUrl, undefined, { renewals, storeRetry: { intervalMs: 10, giveUpAfterMs: 200 } });

      expect(await renew(patient)).toEqual({ outcome: 'unavailable' });

      await eventually(() => logged.some((line) => line.includes('were lost')));
      const claim = await new PrismaGitCredentialRenewals(container.client, encryption).claim(projectId, new Date());
      expect(claim).not.toBeNull();
      const said = logged.join('\n');
      for (const secret of ['access-token', 'refresh-token', CLIENT_SECRET]) expect(said).not.toContain(secret);
      await patient.close();
    });
  });

  it('has nothing to renew for a project without a credential', async () => {
    expect(await renew()).toEqual({ outcome: 'usable' });
  });
});

async function serveWith(services: Record<string, unknown>): Promise<FastifyInstance> {
  const app = Fastify();
  decorateApp(app, 'services', services);
  await app.register(gitCredentialRenewalRoute);
  return app;
}

describe('POST /internal/git/credential-renewal', () => {
  it.each([{}, { projectId: 'handbook' }, { projectId: 7 }])('refuses a request without a project id: %j', async (payload) => {
    const app = await serveWith({ gitCredentialRenewal: { renew: jest.fn() } });

    const response = await app.inject({ method: 'POST', url: '/internal/git/credential-renewal', payload });

    expect(response.statusCode).toBe(400);
    await app.close();
  });

  it('answers 503 when the server runs without a database', async () => {
    const app = await serveWith({ gitCredentialRenewal: undefined });

    const response = await app.inject({
      method: 'POST',
      url: '/internal/git/credential-renewal',
      payload: { projectId: '550e8400-e29b-41d4-a716-446655440002' },
    });

    expect(response.statusCode).toBe(503);
    await app.close();
  });
});
