import fastifyCookie from '@fastify/cookie';
import Fastify, { type FastifyInstance } from 'fastify';
import { SessionEncryption } from '@asciidocollab/infrastructure';
import { gitOAuthCallbackRoutes } from '../../../src/routes/git/oauth-callback';
import { gitOAuthStartRoutes } from '../../../src/routes/projects/git/oauth-start';
import { exchangeCodeForToken } from '../../../src/lib/git-oauth';

jest.mock('../../../src/plugins/require-auth', () => ({
  getAuthenticatedUserId: jest.fn(() => '550e8400-e29b-41d4-a716-446655440001'),
}));
jest.mock('../../../src/lib/git-oauth', () => ({
  ...jest.requireActual('../../../src/lib/git-oauth'),
  exchangeCodeForToken: jest.fn(async () => ({
    success: true,
    value: { accessToken: 'the-approvers-token', refreshToken: null, expiresAt: null },
  })),
}));

const PROJECT_ID = '550e8400-e29b-41d4-a716-446655440002';
const CONNECTED = `https://app.example.com/dashboard/projects/${PROJECT_ID}/settings?gitOAuth=connected`;
const REFUSED = 'https://app.example.com/dashboard?gitOAuthError=1';
const PROVIDER = {
  clientId: 'client-id',
  clientSecret: 'client-secret',
  redirectUri: 'https://app.example.com/api/git/oauth/github/callback',
  scopes: 'repo',
  authorizeUrl: 'https://github.com/login/oauth/authorize',
  tokenUrl: 'https://github.com/login/oauth/access_token',
};

type Browser = Record<string, string>;

let app: FastifyInstance;
const connect = jest.fn(async () => ({ ok: true, data: {} }));

async function buildServer(secure: boolean): Promise<FastifyInstance> {
  const server = Fastify();
  await server.register(fastifyCookie);
  server.decorate('config', {
    api: { frontendUrl: 'https://app.example.com' },
    auth: { session: { secure } },
    git: { rateLimitMax: 30, rateLimitWindow: 60_000, oauth: { github: PROVIDER } },
  } as never);
  server.decorate('repos', {
    projectMember: { findByCompositeKey: jest.fn(async () => ({ role: { value: 'owner' } })) },
    gitRepository: { findByProjectId: jest.fn(async () => null) },
  } as never);
  server.decorate('services', {
    gitOAuthStateEncryption: new SessionEncryption({ encryptionKey: Buffer.alloc(32, 5).toString('base64') }),
  } as never);
  server.decorate('stores', { gitWorkerClient: { connect } } as never);
  await server.register(gitOAuthStartRoutes);
  await server.register(gitOAuthCallbackRoutes);
  await server.ready();
  return server;
}

/** Starts an attempt, keeping the cookies of the answer in `browser`, and returns its `state`. */
async function start(browser: Browser): Promise<string> {
  const response = await app.inject({
    method: 'POST',
    url: `/api/projects/${PROJECT_ID}/git/oauth/github/start`,
    payload: { remoteUrl: 'https://github.com/acme/handbook.git' },
    cookies: browser,
  });
  expect(response.statusCode).toBe(200);
  for (const cookie of response.cookies) browser[cookie.name] = cookie.value;
  return new URL(response.json().authorizeUrl).searchParams.get('state') ?? '';
}

/** Returns from the provider in `browser`, which drops the cookies the answer removes. */
async function comeBack(browser: Browser, state: string): Promise<string | undefined> {
  const query = new URLSearchParams({ code: 'the-code', state }).toString();
  const response = await app.inject({
    method: 'GET',
    url: `/api/git/oauth/github/callback?${query}`,
    cookies: browser,
  });
  for (const cookie of response.cookies) {
    if (cookie.value === '') delete browser[cookie.name];
  }
  return response.headers.location;
}

beforeEach(async () => {
  jest.clearAllMocks();
  app = await buildServer(true);
});

afterEach(async () => {
  await app.close();
});

describe('a guided OAuth attempt belongs to the browser it was started in', () => {
  it('connects when the same browser comes back', async () => {
    const browser: Browser = {};

    expect(await comeBack(browser, await start(browser))).toBe(CONNECTED);
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it('never stores the token of somebody who approved an attempt they did not start', async () => {
    const state = await start({});

    expect(await comeBack({}, state)).toBe(REFUSED);
    expect(exchangeCodeForToken).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });

  it('refuses a browser that only holds the secret of an attempt of its own', async () => {
    const state = await start({});
    const other: Browser = {};
    await start(other);

    expect(await comeBack(other, state)).toBe(REFUSED);
    expect(connect).not.toHaveBeenCalled();
  });

  it('refuses the right cookie name with another secret in it', async () => {
    const browser: Browser = {};
    const state = await start(browser);
    const forged = Object.fromEntries(Object.keys(browser).map((name) => [name, 'another-secret']));

    expect(await comeBack(forged, state)).toBe(REFUSED);
    expect(connect).not.toHaveBeenCalled();
  });

  it('redeems an attempt only once', async () => {
    const browser: Browser = {};
    const state = await start(browser);
    await comeBack(browser, state);

    expect(await comeBack(browser, state)).toBe(REFUSED);
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it('keeps attempts started in two tabs apart', async () => {
    const browser: Browser = {};
    const first = await start(browser);
    const second = await start(browser);

    expect(await comeBack(browser, first)).toBe(CONNECTED);
    expect(await comeBack(browser, second)).toBe(CONNECTED);
  });

  it.each([
    [true, /^__Host-/],
    [false, /^adc_git_oauth_/],
  ])('leaves a script-proof, short-lived cookie the provider redirect carries (secure: %s)', async (secure, name) => {
    await app.close();
    app = await buildServer(secure);

    const response = await app.inject({
      method: 'POST',
      url: `/api/projects/${PROJECT_ID}/git/oauth/github/start`,
      payload: { remoteUrl: 'https://github.com/acme/handbook.git' },
    });

    expect(response.cookies).toHaveLength(1);
    const [cookie] = response.cookies;
    expect(cookie).toMatchObject({ name: expect.stringMatching(name), httpOnly: true, sameSite: 'Lax', path: '/', maxAge: 600 });
    expect(Boolean(cookie?.secure)).toBe(secure);
    expect(cookie?.domain).toBeUndefined();
    expect(response.json().authorizeUrl).not.toContain(cookie?.value);
  });
});
