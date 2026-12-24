import Fastify from 'fastify';
import { mayHoldMoreValuesThan, installBoundedJsonParser } from '../../src/plugins/bounded-json';

describe('mayHoldMoreValuesThan', () => {
  it.each([
    ['[{},{},{}]', 7],
    ['{"a":[1,2],"b":{"c":"x"}}', 6],
    [String.raw`{"a":"[{,\"[{,\\"}`, 2],
  ])('counts the values of %s, not what its strings say', (text, values) => {
    expect(mayHoldMoreValuesThan(text, values)).toBe(false);
    expect(mayHoldMoreValuesThan(text, values - 1)).toBe(true);
  });

  it.each(['"[{,,,,"', '"[{,,,, without an end', '7', ''])('counts one value at most in %j', (text) => {
    expect(mayHoldMoreValuesThan(text, 1)).toBe(false);
  });
});

/**
 * Sends a body to a scope that takes at most ten values.
 *
 * @param payload - The JSON text.
 * @returns The response.
 */
async function send(payload: string) {
  const app = Fastify();
  await app.register(async (scope) => {
    installBoundedJsonParser(scope, 10);
    scope.post('/', async (request) => ({ got: request.body }));
  });
  const response = await app.inject({ method: 'POST', url: '/', headers: { 'content-type': 'application/json; charset=utf-8' }, payload });
  await app.close();
  return response;
}

describe('installBoundedJsonParser', () => {
  it('hands on what fits, long texts with commas and brackets included', async () => {
    const body = { text: '[,{'.repeat(1000), list: [1, null, 'é'] };
    const response = await send(JSON.stringify(body));
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ got: body });
  });

  it('refuses a body of many small values before parsing it', async () => {
    const refused = await send(`[${'{},'.repeat(20)} not even json`);
    expect(refused.statusCode).toBe(413);
  });

  it.each(['{ not json', '', '{"__proto__":{"admin":true}}'])('refuses %j as the server does everywhere else', async (payload) => {
    const response = await send(payload);
    expect(response.statusCode).toBe(400);
  });
});
