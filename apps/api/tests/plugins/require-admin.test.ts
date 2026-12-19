import Fastify from 'fastify';
import { requireAdmin } from '../../src/plugins/require-admin';
import { decorateApp } from '../helpers/decorate-app';

const USER_ID = '550e8400-e29b-41d4-a716-446655440001';

/** Asks for an admin page with the given session while the database holds `storedUser`. */
async function ask(session: object, storedUser: { isAdmin: boolean } | null) {
  const app = Fastify();
  decorateApp(app, 'repos', { user: { findById: jest.fn().mockResolvedValue(storedUser) } });
  app.addHook('preHandler', async (request) => {
    Object.assign(request, { session });
  });
  app.addHook('preHandler', requireAdmin);
  app.get('/test', async (_request, reply) => reply.status(200).send({ ok: true }));
  const response = await app.inject({ method: 'GET', url: '/test' });
  await app.close();
  return response;
}

describe('requireAdmin', () => {
  it('passes when the stored user is an administrator', async () => {
    const response = await ask({ userId: USER_ID }, { isAdmin: true });
    expect(response.statusCode).toBe(200);
  });

  it.each([
    ['the stored user is no administrator', { userId: USER_ID }, { isAdmin: false }],
    ['only the session says administrator', { userId: USER_ID, isAdmin: true }, { isAdmin: false }],
    ['the user is gone', { userId: USER_ID, isAdmin: true }, null],
    ['nobody is signed in', {}, { isAdmin: true }],
  ])('rejects with 403 when %s', async (_name, session, storedUser) => {
    const response = await ask(session, storedUser);
    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('PERMISSION_DENIED');
  });
});
