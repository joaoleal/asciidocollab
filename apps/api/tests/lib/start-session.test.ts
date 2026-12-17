import Fastify from 'fastify';
import { Email, User, UserId } from '@asciidocollab/domain';
import { startSession, type SignInEvidence } from '../../src/lib/start-session';
import { decorateApp } from '../helpers/decorate-app';

const USER_ID = '550e8400-e29b-41d4-a716-446655440001';
const EVIDENCE: SignInEvidence = { userId: USER_ID, emailVerified: true, isAdmin: true, passwordHash: 'hash' };

/** The user as the database holds it once the session has been stored. */
function stored(passwordHash: string | null, isAdmin: boolean): User {
  const samlSubject = passwordHash === null ? 'subject' : null;
  return new User(UserId.create(USER_ID), Email.create('user@example.com'), 'User', passwordHash, [], samlSubject, null, isAdmin);
}

/** Signs in with {@link EVIDENCE} in a server whose stored user is `storedUser`. */
async function signIn(storedUser: User | null, evidence = EVIDENCE, storeError?: Error) {
  const steps: string[] = [];
  const session = {
    save: async () => {
      steps.push('save');
      if (storeError) throw storeError;
    },
    destroy: async () => {
      steps.push('destroy');
    },
  };
  const app = Fastify();
  decorateApp(app, 'repos', {
    user: {
      findById: async () => {
        steps.push('read user');
        return storedUser;
      },
    },
  });
  app.addHook('onRequest', async (request) => {
    Object.assign(request, { session });
  });
  app.post('/sign-in', async (request) => ({ signedIn: await startSession(request, evidence) }));
  const response = await app.inject({ method: 'POST', url: '/sign-in' });
  await app.close();
  return { response, steps, session };
}

/** What a sign-in to an account that has no password answers when the stored user is `storedUser`. */
async function answerWithoutPassword(storedUser: User | null): Promise<unknown> {
  const { response } = await signIn(storedUser, { ...EVIDENCE, passwordHash: null });
  return response.json();
}

describe('startSession', () => {
  it('stores the session before it reads the user again', async () => {
    const { response, steps, session } = await signIn(stored('hash', true));

    expect(response.json()).toEqual({ signedIn: true });
    expect(steps).toEqual(['save', 'read user']);
    expect(session).toMatchObject({ userId: USER_ID, emailVerified: true, isAdmin: true });
  });

  it.each([
    ['was removed', null],
    ['has another password', stored('new-hash', true)],
    ['is no longer an administrator', stored('hash', false)],
  ])('ends the session again when the user %s', async (_name, storedUser) => {
    const { response, steps } = await signIn(storedUser);

    expect(response.json()).toEqual({ signedIn: false });
    expect(steps).toEqual(['save', 'read user', 'destroy']);
  });

  it('holds for an account without a password as well', async () => {
    expect(await answerWithoutPassword(stored(null, true))).toEqual({ signedIn: true });
    expect(await answerWithoutPassword(stored(null, false))).toEqual({ signedIn: false });
    expect(await answerWithoutPassword(null)).toEqual({ signedIn: false });
  });

  it('is refused, not broken, when the session cannot be stored because the user was removed', async () => {
    const { response } = await signIn(null, EVIDENCE, new Error('foreign key'));

    expect(response.json()).toEqual({ signedIn: false });
  });

  it('reports a store that fails for another reason', async () => {
    const { response } = await signIn(stored('hash', true), EVIDENCE, new Error('store down'));

    expect(response.statusCode).toBe(500);
  });
});
