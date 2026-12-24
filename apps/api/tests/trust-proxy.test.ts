import { buildServer } from '../src/index';
import { config } from '../src/config';
import { setupTestEnvironment } from './helpers/test-environment';

/**
 * Regression cover for a production-only failure: `api.trustProxy` was read by
 * the https-redirect plugin but never passed to the Fastify factory, so behind a
 * TLS-terminating reverse proxy `request.protocol` stayed 'http'.
 *
 * That silently broke authentication — `@fastify/session` refuses to issue a
 * cookie marked `secure` unless `request.protocol === 'https'`, so login
 * answered 200 with no Set-Cookie and no user could ever sign in — and it
 * collapsed every per-IP rate limit into a single bucket keyed on the proxy.
 *
 * Both symptoms are invisible in development, where TLS is not terminated
 * upstream, which is why this asserts the forwarded headers are honoured rather
 * than merely that the config value is present.
 */
describe('trust proxy', () => {
  beforeAll(() => {
    setupTestEnvironment();
    // The test config leaves trustProxy off, matching development where nothing
    // terminates TLS upstream. Production enables it, and that is the case under
    // test here.
    process.env.ASCIIDOCOLLAB_API_TRUST_PROXY = 'true';
  });

  afterAll(() => {
    delete process.env.ASCIIDOCOLLAB_API_TRUST_PROXY;
  });

  test('X-Forwarded-Proto is honoured, so secure session cookies can be issued', async () => {
    const app = await buildServer();
    app.get('/__protocol', async (request) => ({ protocol: request.protocol }));
    await app.ready();

    const response = await app.inject({
      method: 'GET',
      url: '/__protocol',
      headers: { 'x-forwarded-proto': 'https' },
    });

    expect(response.json()).toEqual({ protocol: 'https' });
    await app.close();
  });

  test('X-Forwarded-For is honoured, so rate limits key on the real client', async () => {
    const app = await buildServer();
    app.get('/__ip', async (request) => ({ ip: request.ip }));
    await app.ready();

    const response = await app.inject({
      method: 'GET',
      url: '/__ip',
      headers: { 'x-forwarded-for': '203.0.113.7' },
    });

    expect(response.json()).toEqual({ ip: '203.0.113.7' });
    await app.close();
  });
});

/**
 * Answers the client address and protocol the API settles on for one request that forwards both.
 *
 * The configuration is read once per process, so the setting is applied to it directly, in the form its format
 * reads from the environment variable (covered by the format's own tests).
 *
 * @param trusted - The addresses and ranges to trust.
 * @returns The address and protocol.
 */
async function seenWhenTrusting(trusted: string[]): Promise<{ ip: string; protocol: string }> {
  setupTestEnvironment();
  config().set('api.trustProxy', trusted);
  const app = await buildServer();
  app.get('/__seen', async (request) => ({ ip: request.ip, protocol: request.protocol }));
  await app.ready();
  const response = await app.inject({
    method: 'GET',
    url: '/__seen',
    headers: { 'x-forwarded-for': '203.0.113.7', 'x-forwarded-proto': 'https' },
  });
  await app.close();
  return response.json();
}

/**
 * Production trusts only the edge proxy's own address. `inject` connects from 127.0.0.1, so a list holding it
 * stands for the proxy, and a list without it for any other caller on the network.
 */
describe('trust in the listed proxies only', () => {
  afterEach(() => {
    config().set('api.trustProxy', false);
  });

  test('a request from a listed proxy names the client and the protocol', async () => {
    expect(await seenWhenTrusting(['10.9.9.9', '127.0.0.1'])).toEqual({ ip: '203.0.113.7', protocol: 'https' });
  });

  test('a request from any other address keeps its own, whatever it forwards', async () => {
    expect(await seenWhenTrusting(['10.9.9.9'])).toEqual({ ip: '127.0.0.1', protocol: 'http' });
  });
});
