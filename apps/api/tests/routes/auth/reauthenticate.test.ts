import Fastify from 'fastify';
import { reauthenticateRoute } from '../../../src/routes/auth/reauthenticate';
import { decorateApp } from '../../helpers/decorate-app';
import '../../../src/types/session';

const USER_ID = '550e8400-e29b-41d4-a716-446655440010';
const OTHER_USER_ID = '550e8400-e29b-41d4-a716-446655440011';
const USER = { id: { value: USER_ID }, email: { value: 'ana@example.com' }, passwordHash: 'hash', emailVerified: true, isAdmin: false };

/** The session of the test's requests, which a lockout ends. */
interface TestSession {
  userId?: string;
  reauthAt?: number;
  destroyed: boolean;
}

async function buildTestServer(session: TestSession, rateLimitMax = 10) {
  const app = Fastify();
  const { default: rateLimit } = await import('@fastify/rate-limit');
  await app.register(rateLimit, { global: false });
  app.addHook('onRequest', (request, _reply, done) => {
    Object.assign(request, {
      session: Object.assign(session, {
        sessionId: 'current',
        destroy: async () => {
          session.destroyed = true;
          delete session.userId;
        },
      }),
    });
    done();
  });
  const record = jest.fn().mockResolvedValue(undefined);
  const save = jest.fn().mockResolvedValue(undefined);
  decorateApp(app, 'config', {
    auth: { login: { rateLimitMax, rateLimitWindow: 60_000 } },
    failedSignIn: { coalesceWindowMinutes: 60 },
  });
  decorateApp(app, 'repos', {
    user: { findById: jest.fn().mockResolvedValue(USER) },
    authAttemptTelemetry: { record },
    auditLog: { save },
  });
  decorateApp(app, 'services', { passwordHasher: { verify: jest.fn(async (_hash: string, plain: string) => plain === 'right') } });
  await app.register(reauthenticateRoute);
  await app.ready();
  return { app, record, save };
}

const enter = (password: string) => ({ method: 'POST' as const, url: '/auth/reauthenticate', payload: { password } });

describe('POST /auth/reauthenticate', () => {
  it('stamps when the person entered their right password on the session', async () => {
    const session: TestSession = { userId: USER_ID, destroyed: false };
    const { app, save } = await buildTestServer(session);
    const before = Date.now();
    const response = await app.inject(enter('right'));
    expect(response.statusCode).toBe(200);
    expect(session.reauthAt).toBeGreaterThanOrEqual(before);
    expect(response.json()).toEqual({ reauthenticatedAt: new Date(session.reauthAt ?? 0).toISOString() });
    expect(save.mock.calls[0]?.[0].action).toBe('auth.reauthenticated');
    await app.close();
  });

  it('answers 401 for a wrong password, counts it as a failed sign-in and keeps the session as it was', async () => {
    const session: TestSession = { userId: USER_ID, destroyed: false };
    const { app, record } = await buildTestServer(session);
    const response = await app.inject(enter('wrong'));
    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('INVALID_PASSWORD');
    expect(session.reauthAt).toBeUndefined();
    expect(session.destroyed).toBe(false);
    expect(record.mock.calls[0]?.[0].identifier).toBe('ana@example.com');
    await app.close();
  });

  it('answers 401 without a signed-in person', async () => {
    const session: TestSession = { destroyed: false };
    const { app } = await buildTestServer(session);
    const response = await app.inject(enter('right'));
    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('UNAUTHORIZED');
    await app.close();
  });

  it('refuses an empty body', async () => {
    const session: TestSession = { userId: USER_ID, destroyed: false };
    const { app } = await buildTestServer(session);
    const response = await app.inject({ method: 'POST', url: '/auth/reauthenticate', payload: {} });
    expect(response.statusCode).toBe(400);
    await app.close();
  });

  it('is limited like sign-in, and ends the session once the limit is reached', async () => {
    const session: TestSession = { userId: USER_ID, destroyed: false };
    const { app } = await buildTestServer(session, 2);
    await app.inject(enter('wrong'));
    await app.inject(enter('wrong'));
    const locked = await app.inject(enter('right'));
    expect(locked.statusCode).toBe(429);
    expect(session.destroyed).toBe(true);
    expect(session.reauthAt).toBeUndefined();
    await app.close();
  });

  it('counts the attempts of one person together, from whatever address they come', async () => {
    const session: TestSession = { userId: USER_ID, destroyed: false };
    const { app } = await buildTestServer(session, 2);
    await app.inject({ ...enter('wrong'), remoteAddress: '203.0.113.1' });
    await app.inject({ ...enter('wrong'), remoteAddress: '203.0.113.2' });
    const locked = await app.inject({ ...enter('right'), remoteAddress: '203.0.113.3' });
    expect(locked.statusCode).toBe(429);
    await app.close();
  });

  it('does not count one person’s attempts against another behind the same address', async () => {
    const session: TestSession = { userId: USER_ID, destroyed: false };
    const { app } = await buildTestServer(session, 2);
    await app.inject(enter('wrong'));
    await app.inject(enter('wrong'));
    session.userId = OTHER_USER_ID;
    const other = await app.inject(enter('right'));
    expect(other.statusCode).toBe(200);
    await app.close();
  });
});
