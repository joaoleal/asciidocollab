import Fastify, { type FastifyInstance } from 'fastify';
import { clientCredentialsOf, formOf, installOAuthFormParser } from '../../../src/routes/oauth/oauth-http';

/** Encodes an id and a secret the way `client_secret_basic` sends them. */
const basic = (text: string) => `Basic ${Buffer.from(text).toString('base64')}`;

describe('what an OAuth endpoint reads from a request', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = Fastify();
    installOAuthFormParser(app);
    app.post('/form', async (request) => ({ form: formOf(request) }));
    app.post('/client', async (request) => ({ client: clientCredentialsOf(request, formOf(request)) }));
    await app.ready();
  });

  afterAll(() => app.close());

  /** The client an endpoint sees in a form and an `Authorization` header. */
  async function clientIn(form: Record<string, string>, authorization?: string): Promise<unknown> {
    const response = await app.inject({
      method: 'POST',
      url: '/client',
      headers: { 'content-type': 'application/x-www-form-urlencoded', ...(authorization === undefined ? {} : { authorization }) },
      payload: new URLSearchParams(form).toString(),
    });
    return response.json().client;
  }

  it('refuses a parameter sent twice', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/form',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'scope=read&scope=write',
    });
    expect(response.statusCode).toBe(400);
  });

  it.each([
    ['no body', undefined, {}],
    ['a list', ['client_id'], {}],
    ['an object, whose texts alone count', { client_id: 'editor-1', extra: 5 }, { client_id: 'editor-1' }],
  ])('reads %s as a form', async (_what, payload, form) => {
    const response = await app.inject({ method: 'POST', url: '/form', payload });
    expect(response.json()).toEqual({ form });
  });

  it('takes the client from the form, with or without a secret', async () => {
    expect(await clientIn({ client_id: 'editor-1' })).toEqual({ clientId: 'editor-1', clientSecret: null });
    expect(await clientIn({ client_id: 'editor-1', client_secret: 's' })).toEqual({ clientId: 'editor-1', clientSecret: 's' });
  });

  it('takes the client from the header, decoding both parts', async () => {
    const client = { clientId: 'https://example.com/a', clientSecret: 'p:q r' };
    expect(await clientIn({}, basic('https%3A%2F%2Fexample.com%2Fa:p:q%20r'))).toEqual(client);
    expect(await clientIn({ client_id: client.clientId }, basic('https%3A%2F%2Fexample.com%2Fa:p:q%20r'))).toEqual(client);
  });

  it.each([
    ['no client at all', {}, undefined],
    ['an empty id', { client_id: '' }, undefined],
    ['both ways to send a secret at once', { client_secret: 's' }, basic('editor-1:s')],
    ['a header naming another client than the form', { client_id: 'editor-2' }, basic('editor-1:s')],
    ['a header without a separator', {}, basic('editor-1')],
    ['a header without an id', {}, basic(':s')],
    ['a header with a broken escape', {}, basic('editor%zz:s')],
  ])('identifies nobody from %s', async (_what, form, authorization) => {
    expect(await clientIn(form, authorization)).toBeNull();
  });
});
