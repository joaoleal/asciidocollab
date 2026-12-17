import Fastify from 'fastify';
import { sessionStatusRoute } from '../../../src/routes/auth/session-status';
import { decorateApp } from '../../helpers/decorate-app';

const USER_ID = '550e8400-e29b-41d4-a716-446655440001';

/** Asks for the status of the given session while the database holds `storedUser`. */
async function statusOf(session: object, storedUser: { emailVerified: boolean; isAdmin: boolean } | null) {
  const app = Fastify();
  decorateApp(app, 'repos', { user: { findById: jest.fn().mockResolvedValue(storedUser) } });
  app.addHook('preHandler', async (request) => {
    Object.assign(request, { session });
  });
  app.register(sessionStatusRoute);
  const response = await app.inject({ method: 'GET', url: '/auth/session-status' });
  await app.close();
  expect(response.statusCode).toBe(200);
  return response.json();
}

describe('GET /auth/session-status', () => {
  test('returns { authenticated: false } when session has no userId', async () => {
    expect(await statusOf({}, { emailVerified: true, isAdmin: true })).toEqual({ authenticated: false });
  });

  test('returns { authenticated: false } when the user is gone', async () => {
    expect(await statusOf({ userId: USER_ID, emailVerified: true }, null)).toEqual({ authenticated: false });
  });

  test.each([
    { emailVerified: true, isAdmin: false },
    { emailVerified: false, isAdmin: false },
    { emailVerified: true, isAdmin: true },
  ])('returns what the stored user says: %j', async (storedUser) => {
    expect(await statusOf({ userId: USER_ID }, storedUser)).toEqual({ authenticated: true, ...storedUser });
  });

  test('does not believe flags of the session that the stored user contradicts', async () => {
    const session = { userId: USER_ID, emailVerified: false, isAdmin: true };

    expect(await statusOf(session, { emailVerified: true, isAdmin: false }))
      .toEqual({ authenticated: true, emailVerified: true, isAdmin: false });
  });
});
