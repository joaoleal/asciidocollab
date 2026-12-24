import Fastify from 'fastify';
import { refuseForeignLoad } from '../../src/plugins/refuse-embedded-load';
import { decorateApp } from '../helpers/decorate-app';

/**
 * Reads a guarded route of a server configured for one web address.
 *
 * @param frontendUrl - The configured address of the web app.
 * @param origin - The `Origin` the browser sends, or undefined for none.
 * @returns The status code.
 */
async function read(frontendUrl: string, origin?: string): Promise<number> {
  const app = Fastify();
  decorateApp(app, 'config', { api: { frontendUrl } });
  app.get('/count', { onRequest: refuseForeignLoad }, async () => ({ count: 0 }));
  const response = await app.inject({ method: 'GET', url: '/count', headers: { 'sec-fetch-mode': 'cors', ...(origin === undefined ? {} : { origin }) } });
  await app.close();
  return response.statusCode;
}

describe('refuseForeignLoad', () => {
  it.each([
    ['web and API on one address, where a read names no origin', 'https://docs.example.test', undefined],
    ['the web app on another port in development', 'http://localhost:3000', 'http://localhost:3000'],
    ['the web app on another port in the browser tests', 'http://localhost:3100', 'http://localhost:3100'],
  ])('lets our own page read: %s', async (_setup, frontendUrl, origin) => {
    expect(await read(frontendUrl, origin)).toBe(200);
  });

  it.each(['https://evil.example', 'http://localhost:3001', 'null'])('refuses a page of %s', async (origin) => {
    expect(await read('http://localhost:3000', origin)).toBe(403);
  });

  it('checks no origin while no web address is configured, as for changes', async () => {
    expect(await read('https://asciidocollab.example.com', 'http://localhost:3000')).toBe(200);
  });
});
