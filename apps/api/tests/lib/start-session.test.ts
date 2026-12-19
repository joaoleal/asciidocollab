import Fastify from 'fastify';
import { Email, User, UserId } from '@asciidocollab/domain';
import { startSession, type SignInEvidence } from '../../src/lib/start-session';
import { decorateApp } from '../helpers/decorate-app';
import { stubSession, type SessionStep, type StubbedSession } from '../helpers/session-stub';

const USER_ID = '550e8400-e29b-41d4-a716-446655440001';
const EVIDENCE: SignInEvidence = { userId: USER_ID, emailVerified: true, isAdmin: true, passwordHash: 'hash' };

/** The user as the database holds it once the session has been stored. */
function stored(passwordHash: string | null, isAdmin: boolean): User {
  const samlSubject = passwordHash === null ? 'subject' : null;
  return new User(UserId.create(USER_ID), Email.create('user@example.com'), 'User', passwordHash, [], samlSubject, null, isAdmin);
}

/** Signs in with {@link EVIDENCE} in a server whose stored user is `storedUser`, with the given steps failing. */
async function signIn(
  storedUser: User | null, evidence = EVIDENCE, failures: Partial<Record<SessionStep, Error>> = {},
) {
  const steps: string[] = [];
  const session: StubbedSession = {};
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
    stubSession(request, session, (step) => {
      steps.push(step);
      const failure = failures[step];
      if (failure) throw failure;
    });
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
  it('stores a new session before it reads the user again, and ends the previous one last', async () => {
    const { response, steps, session } = await signIn(stored('hash', true));

    expect(response.json()).toEqual({ signedIn: true });
    expect(steps).toEqual(['regenerate', 'save', 'read user', 'end previous']);
    expect(session).toMatchObject({ userId: USER_ID, emailVerified: true });
  });

  it.each([
    ['was removed', null],
    ['has another password', stored('new-hash', true)],
    ['is no longer an administrator', stored('hash', false)],
  ])('ends the session again when the user %s', async (_name, storedUser) => {
    const { response, steps } = await signIn(storedUser);

    expect(response.json()).toEqual({ signedIn: false });
    expect(steps).toEqual(['regenerate', 'save', 'read user', 'destroy']);
  });

  it('holds for an account without a password as well', async () => {
    expect(await answerWithoutPassword(stored(null, true))).toEqual({ signedIn: true });
    expect(await answerWithoutPassword(stored(null, false))).toEqual({ signedIn: false });
    expect(await answerWithoutPassword(null)).toEqual({ signedIn: false });
  });

  it('is refused, not broken, when the session cannot be stored because the user was removed', async () => {
    const { response } = await signIn(null, EVIDENCE, { save: new Error('foreign key') });

    expect(response.json()).toEqual({ signedIn: false });
  });

  it.each<SessionStep>(['regenerate', 'save', 'end previous'])('reports a store that fails to %s', async (step) => {
    const { response } = await signIn(stored('hash', true), EVIDENCE, { [step]: new Error('store down') });

    expect(response.statusCode).toBe(500);
  });
});
