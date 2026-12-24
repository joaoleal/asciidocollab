import Fastify from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { suggestionRoutes } from '../../../src/routes/projects/suggestions';
import { decorateApp } from '../../helpers/decorate-app';

const BASE = '/projects/550e8400-e29b-41d4-a716-446655440002/suggestions';
const PERSON = '550e8400-e29b-41d4-a716-446655440001';
const LIMIT = { rateLimitMax: 60, rateLimitWindow: 60_000 };
const undo = jest.fn();

/**
 * Sends a body to the suggestion routes behind the real sign-in check.
 *
 * @param path - The route below the suggestions.
 * @param payload - The JSON text.
 * @param userId - The signed-in person, or undefined for nobody.
 * @returns The status code.
 */
async function send(path: string, payload: string, userId?: string): Promise<number> {
  const app = Fastify();
  app.addHook('onRequest', async (request) => {
    Reflect.set(request, 'session', { userId });
  });
  await app.register(rateLimit, { global: false });
  decorateApp(app, 'config', {
    agent: { browser: { suggestionCreate: LIMIT, suggestionAccept: LIMIT, suggestionUndoAccept: LIMIT, suggestionReject: LIMIT } },
  });
  decorateApp(app, 'agent', { undoAcceptedChanges: { execute: undo } });
  await app.register(suggestionRoutes);
  const response = await app.inject({ method: 'POST', url: `${BASE}${path}`, headers: { 'content-type': 'application/json' }, payload });
  await app.close();
  return response.statusCode;
}

describe('bodies of the suggestion routes', () => {
  it.each(['', '/undo-accept'])('answers a visitor at %j without reading what they sent', async (path) => {
    expect(await send(path, '{ not json')).toBe(401);
    expect(await send(path, '{ not json', PERSON)).toBe(400);
  });

  it.each(['', '/accept', '/undo-accept', '/reject'])('refuses a list of many empty objects at %j before it is parsed', async (path) => {
    expect(await send(path, `{"changes":[${'{},'.repeat(100_000)}{}]}`, PERSON)).toBe(413);
  });

  it('takes back an accept of 200 changes with long texts, and no more than 8 MiB', async () => {
    undo.mockResolvedValue({ success: true, value: { undone: 200, left: [] } });
    const change = { fileId: '550e8400-e29b-41d4-a716-446655440005', range: 'AAEC', expected: 'x,[{'.repeat(4000), replacement: 'y'.repeat(16_000) };
    const body = (text: string) => JSON.stringify({ changes: Array.from({ length: 200 }, () => ({ ...change, expected: text })) });
    expect(await send('/undo-accept', body(change.expected), PERSON)).toBe(200);
    expect(await send('/undo-accept', body('x'.repeat(40_000)), PERSON)).toBe(413);
  });
});
