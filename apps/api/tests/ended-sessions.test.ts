import { createHash, randomUUID } from 'node:crypto';
import { Email, Timestamps, User, UserId } from '@asciidocollab/domain';
import { startTestContainer, stopTestContainer } from '@asciidocollab/testing';
import { buildServer } from '../src/index';
import { auditLogsRoute } from '../src/routes/admin/audit-logs';
import { adminSettingsRoute } from '../src/routes/admin/settings';
import { usersRoute } from '../src/routes/admin/users';
import { usersAdminStatusRoute } from '../src/routes/admin/users-admin-status';
import { usersRemoveRoute } from '../src/routes/admin/users-remove';
import { loginRoute } from '../src/routes/auth/login';
import { logoutRoute } from '../src/routes/auth/logout';
import { meRoute } from '../src/routes/auth/me';
import { passwordChangeRoute } from '../src/routes/auth/password/change';
import { passwordResetRoute } from '../src/routes/auth/password/reset';
import { sessionStatusRoute } from '../src/routes/auth/session-status';
import { collabAuthRoute } from '../src/routes/internal/collab-auth';
import { requireEmailVerified } from '../src/plugins/require-email-verified';
import { setupTestEnvironment } from './helpers/test-environment';

const PASSWORD = 'ValidP@ssw0rd123!';
const NEW_PASSWORD = 'ChangedP@ssw0rd456!';

/** The request headers of one signed-in browser: its session cookie. */
type SignedIn = Record<'cookie', string>;

describe('Ending the sessions of a user', () => {
  let app: Awaited<ReturnType<typeof buildServer>>;
  let testContext: Awaited<ReturnType<typeof startTestContainer>>;
  let slowStarted = Promise.withResolvers<void>();
  let slowMayFinish = Promise.withResolvers<void>();

  beforeAll(async () => {
    setupTestEnvironment();

    testContext = await startTestContainer();
    app = await buildServer({ prisma: testContext.client });
    await app.register(loginRoute);
    await app.register(logoutRoute);
    await app.register(meRoute);
    await app.register(usersRemoveRoute);
    await app.register(usersAdminStatusRoute);
    await app.register(passwordChangeRoute);
    await app.register(passwordResetRoute);
    await app.register(auditLogsRoute);
    await app.register(adminSettingsRoute);
    await app.register(usersRoute);
    await app.register(sessionStatusRoute);
    await app.register(collabAuthRoute);
    app.get('/test/verified', { preHandler: requireEmailVerified }, async () => ({ verified: true }));
    app.get('/test/slow', async () => {
      slowStarted.resolve();
      await slowMayFinish.promise;
      return { done: true };
    });
    await app.ready();
  });

  beforeEach(() => {
    slowStarted = Promise.withResolvers<void>();
    slowMayFinish = Promise.withResolvers<void>();
  });

  afterAll(async () => {
    await app.close();
    await stopTestContainer(testContext);
  });

  async function createUser(isAdmin: boolean, emailVerified = true): Promise<User> {
    const id = UserId.create(randomUUID());
    const passwordHash = await app.services.passwordHasher.hash(PASSWORD);
    const user = new User(
      id, Email.create(`${id.value}@example.com`), 'Test User', passwordHash, [], null, null, isAdmin, new Timestamps(),
      emailVerified, 'SELF_REGISTERED',
    );
    await app.repos.user.save(user);
    return user;
  }

  /** Signs in from a browser that sends the given headers, so one that may hold a session cookie already. */
  async function signIn(user: User, password = PASSWORD, browser: Partial<SignedIn> = {}): Promise<SignedIn> {
    const response = await app.inject({
      method: 'POST',
      url: '/auth/login',
      headers: browser,
      payload: { email: user.email.value, password },
    });
    expect(response.statusCode).toBe(200);
    expect(response.cookies).toHaveLength(1);
    return { cookie: `${response.cookies[0]?.name}=${response.cookies[0]?.value}` };
  }

  async function statusOfMe(headers: SignedIn): Promise<number> {
    const response = await app.inject({ method: 'GET', url: '/auth/me', headers });
    return response.statusCode;
  }

  /** Runs `action` while a request of the given browser is still being answered, then lets that finish. */
  async function duringARequestOf(headers: SignedIn, action: () => Promise<number>): Promise<void> {
    const slow = app.inject({ method: 'GET', url: '/test/slow', headers });
    await slowStarted.promise;
    expect(await action()).toBe(200);
    slowMayFinish.resolve();
    const slowResponse = await slow;
    expect(slowResponse.statusCode).toBe(200);
  }

  /** Starts a sign-in that waits where `atStep` makes it wait, ends the sessions there, and lets it go on. */
  async function signInDuring(target: User, end: (target: User) => Promise<number>, atStep: () => void) {
    atStep();
    const signingIn = app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: target.email.value, password: PASSWORD },
    });
    await slowStarted.promise;
    expect(await end(target)).toBe(200);
    slowMayFinish.resolve();
    return signingIn;
  }

  async function saveResetToken(user: User): Promise<string> {
    const token = randomUUID();
    await app.prisma.passwordResetToken.create({
      data: {
        userId: user.id.value,
        tokenHash: createHash('sha256').update(token).digest('hex'),
        expiresAt: new Date(Date.now() + 3_600_000),
      },
    });
    return token;
  }

  /** Takes the administrator rights of a user away and answers with the status code of that. */
  async function revokeAdmin(target: User): Promise<number> {
    const headers = await signIn(await createUser(true));
    const url = `/admin/users/${target.id.value}/admin`;
    const response = await app.inject({ method: 'PATCH', url, headers, payload: { isAdmin: false } });
    return response.statusCode;
  }

  async function resetPassword(target: User): Promise<number> {
    const payload = { token: await saveResetToken(target), newPassword: NEW_PASSWORD };
    const response = await app.inject({ method: 'POST', url: '/auth/password/reset', payload });
    return response.statusCode;
  }

  test('a removed user stays signed out, also when a request of theirs was still running', async () => {
    const admin = await signIn(await createUser(true));
    const target = await createUser(false);
    const headers = await signIn(target);
    expect(await statusOfMe(headers)).toBe(200);

    await duringARequestOf(headers, async () => {
      const response = await app.inject({ method: 'DELETE', url: `/admin/users/${target.id.value}`, headers: admin });
      return response.statusCode;
    });

    expect(await statusOfMe(headers)).toBe(401);
  });

  test('losing administrator rights signs the user out, also when a request of theirs was still running', async () => {
    const admin = await signIn(await createUser(true));
    const target = await createUser(true);
    const headers = await signIn(target);

    await duringARequestOf(headers, async () => {
      const response = await app.inject({
        method: 'PATCH',
        url: `/admin/users/${target.id.value}/admin`,
        headers: admin,
        payload: { isAdmin: false },
      });
      return response.statusCode;
    });

    expect(await statusOfMe(headers)).toBe(401);
  });

  test('changing the password signs the user out everywhere else, also when a request there was still running', async () => {
    const user = await createUser(false);
    const here = await signIn(user);
    const elsewhere = await signIn(user);
    const somebodyElse = await signIn(await createUser(false));

    await duringARequestOf(elsewhere, async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/auth/password/change',
        headers: here,
        payload: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
      });
      return response.statusCode;
    });

    expect(await statusOfMe(elsewhere)).toBe(401);
    expect(await statusOfMe(here)).toBe(200);
    expect(await statusOfMe(somebodyElse)).toBe(200);
  });

  test('a refused password change ends no session', async () => {
    const user = await createUser(false);
    const here = await signIn(user);
    const elsewhere = await signIn(user);

    const response = await app.inject({
      method: 'POST',
      url: '/auth/password/change',
      headers: here,
      payload: { currentPassword: 'WrongP@ssw0rd!', newPassword: NEW_PASSWORD },
    });

    expect(response.statusCode).toBe(400);
    expect(await statusOfMe(elsewhere)).toBe(200);
  });

  test('resetting the password signs the user out everywhere, also when a request was still running', async () => {
    const user = await createUser(false);
    const headers = await signIn(user);
    const token = await saveResetToken(user);

    await duringARequestOf(headers, async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/auth/password/reset',
        payload: { token, newPassword: NEW_PASSWORD },
      });
      return response.statusCode;
    });

    expect(await statusOfMe(headers)).toBe(401);
    expect(await statusOfMe(await signIn(user, NEW_PASSWORD))).toBe(200);
  });

  describe('while that user is signing in', () => {
    /** Each way an administrator or the user ends every session, as a request that answers 200. */
    const endings: Array<[string, boolean, (target: User) => Promise<number>]> = [
      ['the password is reset', false, resetPassword],
      ['the password is changed', false, async (target) => {
        const headers = await signIn(target);
        const payload = { currentPassword: PASSWORD, newPassword: NEW_PASSWORD };
        const response = await app.inject({ method: 'POST', url: '/auth/password/change', headers, payload });
        // The session the change is made from stays signed in, so it is signed out to leave none.
        await app.inject({ method: 'POST', url: '/auth/logout', headers });
        return response.statusCode;
      }],
      ['administrator rights are taken away', true, revokeAdmin],
      ['the user is removed', false, async (target) => {
        const headers = await signIn(await createUser(true));
        const response = await app.inject({ method: 'DELETE', url: `/admin/users/${target.id.value}`, headers });
        return response.statusCode;
      }],
    ];

    afterEach(() => jest.restoreAllMocks());

    test.each(endings)('no session is created from the old account when %s', async (_name, isAdmin, end) => {
      const target = await createUser(isAdmin);
      const hasher = app.services.passwordHasher;
      const verify = hasher.verify.bind(hasher);

      const response = await signInDuring(target, end, () => {
        jest.spyOn(hasher, 'verify').mockImplementationOnce(async (hash, password) => {
          const valid = await verify(hash, password);
          slowStarted.resolve();
          await slowMayFinish.promise;
          return valid;
        });
      });

      expect(response.statusCode).toBe(401);
      expect(response.cookies).toEqual([]);
      expect(await app.prisma.session.count({ where: { userId: target.id.value } })).toBe(0);
    });

    test.each(endings)('the session that was just created stays ended when %s', async (_name, isAdmin, end) => {
      const target = await createUser(isAdmin);
      const projects = app.repos.project;
      const findById = projects.findById.bind(projects);

      await signInDuring(target, end, () => {
        // The first thing a sign-in does once its session is there.
        jest.spyOn(projects, 'findById').mockImplementationOnce(async (id) => {
          slowStarted.resolve();
          await slowMayFinish.promise;
          return findById(id);
        });
      });

      expect(await app.prisma.session.count({ where: { userId: target.id.value } })).toBe(0);
    });

    test('an administrator who signs in afterwards is an ordinary user', async () => {
      const target = await createUser(true);
      expect(await endings[2][2](target)).toBe(200);

      const headers = await signIn(target);

      const response = await app.inject({ method: 'GET', url: '/auth/me', headers });
      expect(response.json()).toMatchObject({ isAdmin: false });
    });
  });

  test('a password change that takes long does not give back administrator rights taken away meanwhile', async () => {
    const admin = await signIn(await createUser(true));
    const target = await createUser(true);
    const headers = await signIn(target);
    const hash = app.services.passwordHasher.hash.bind(app.services.passwordHasher);
    const hashing = jest.spyOn(app.services.passwordHasher, 'hash').mockImplementationOnce(async (password) => {
      slowStarted.resolve();
      await slowMayFinish.promise;
      return hash(password);
    });

    const changing = app.inject({
      method: 'POST',
      url: '/auth/password/change',
      headers,
      payload: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
    });
    await slowStarted.promise;
    const url = `/admin/users/${target.id.value}/admin`;
    const revoked = await app.inject({ method: 'PATCH', url, headers: admin, payload: { isAdmin: false } });
    expect(revoked.statusCode).toBe(200);
    slowMayFinish.resolve();
    await changing;
    hashing.mockRestore();

    expect(await app.repos.user.findById(target.id)).toMatchObject({ isAdmin: false });
  });

  describe('when somebody else signs in with the same browser', () => {
    test.each([
      ['the password is reset', false, resetPassword],
      ['administrator rights are taken away', true, revokeAdmin],
    ])('a slow request of the first user does not sign them in again after %s', async (_name, isAdmin, end) => {
      const first = await createUser(isAdmin);
      const browser = await signIn(first);
      const second = await createUser(false);

      await duringARequestOf(browser, async () => {
        await signIn(second, PASSWORD, browser);
        return end(first);
      });

      expect(await statusOfMe(browser)).toBe(401);
      expect(await app.prisma.session.count({ where: { userId: first.id.value } })).toBe(0);
    });

    test('the session of the first user is over', async () => {
      const first = await createUser(false);
      const browser = await signIn(first);
      const second = await createUser(false);

      const signedIn = await signIn(second, PASSWORD, browser);

      const me = await app.inject({ method: 'GET', url: '/auth/me', headers: signedIn });
      expect(me.json()).toMatchObject({ userId: second.id.value });
      expect(await statusOfMe(browser)).toBe(401);
      expect(await app.prisma.session.count({ where: { userId: first.id.value } })).toBe(0);
    });
  });

  describe('the cookie of a browser that signs in again', () => {
    test('is a new one, so that a cookie planted in the browser beforehand is worth nothing', async () => {
      const attacker = await createUser(false);
      const planted = await signIn(attacker);

      const signedIn = await signIn(await createUser(false), PASSWORD, planted);

      expect(signedIn.cookie).not.toBe(planted.cookie);
      expect(await statusOfMe(signedIn)).toBe(200);
      expect(await statusOfMe(planted)).toBe(401);
    });

    test('is not replaced by the answer to a request that started before', async () => {
      const user = await createUser(false);
      const before = await signIn(user);

      const slow = app.inject({ method: 'GET', url: '/test/slow', headers: before });
      await slowStarted.promise;
      const after = await signIn(user, PASSWORD, before);
      slowMayFinish.resolve();
      const answer = await slow;

      expect(answer.statusCode).toBe(200);
      expect(answer.cookies).toEqual([]);
      expect(await statusOfMe(after)).toBe(200);
    });

    test('is not removed by the answer to a request that still carries the old one', async () => {
      const user = await createUser(false);
      const before = await signIn(user);
      await signIn(user, PASSWORD, before);

      const late = await app.inject({ method: 'GET', url: '/auth/me', headers: before });

      expect(late.statusCode).toBe(401);
      expect(late.cookies).toEqual([]);
    });

    test('keeps being renewed while the browser is used', async () => {
      const browser = await signIn(await createUser(false));

      const response = await app.inject({ method: 'GET', url: '/auth/me', headers: browser });

      expect(response.cookies.map(({ name, value }) => `${name}=${value}`)).toEqual([browser.cookie]);
    });

    test('is accepted whatever the browser held before', async () => {
      const user = await createUser(false);
      const ended = await signIn(user);
      await app.inject({ method: 'POST', url: '/auth/logout', headers: ended });

      for (const browser of [ended, { cookie: 'sessionId=forged.signature' }]) {
        expect(await statusOfMe(await signIn(user, PASSWORD, browser))).toBe(200);
      }
    });

    test('works in two tabs that sign in at the same time', async () => {
      const user = await createUser(false);
      const browser = await signIn(user);

      const tabs = await Promise.all([signIn(user, PASSWORD, browser), signIn(user, PASSWORD, browser)]);

      expect(await Promise.all(tabs.map((tab) => statusOfMe(tab)))).toEqual([200, 200]);
    });

    test('is not touched by a sign-in that fails', async () => {
      const user = await createUser(false);
      const browser = await signIn(user);

      const payload = { email: user.email.value, password: 'WrongP@ssw0rd!' };
      const refused = await app.inject({ method: 'POST', url: '/auth/login', headers: browser, payload });

      expect(refused.statusCode).toBe(401);
      expect(await statusOfMe(browser)).toBe(200);
    });

    test('is what the collaboration server has to ask with from then on', async () => {
      const user = await createUser(false);
      const before = await signIn(user);
      const after = await signIn(user, PASSWORD, before);
      const url = `/internal/collab/auth/presence?projectId=${randomUUID()}`;

      const answers = await Promise.all([before, after].map((headers) => app.inject({ method: 'GET', url, headers })));

      // Known, but not a member of that project.
      expect(answers.map(({ statusCode }) => statusCode)).toEqual([401, 403]);
    });
  });

  describe('what a session allows', () => {
    const adminOnly = [
      '/admin/audit-logs/action-types',
      '/admin/settings',
      '/admin/users',
      '/admin/users/550e8400-e29b-41d4-a716-446655440001/removal-preview',
    ];

    test.each(adminOnly)('%s asks the stored user for the administrator rights', async (url) => {
      const user = await createUser(true);
      const headers = await signIn(user);
      const before = await app.inject({ method: 'GET', url, headers });
      await app.repos.user.save(user.with({ isAdmin: false }));

      const after = await app.inject({ method: 'GET', url, headers });

      expect([before.statusCode, after.statusCode]).toEqual([200, 403]);
      const status = await app.inject({ method: 'GET', url: '/auth/session-status', headers });
      expect(status.json()).toEqual({ authenticated: true, emailVerified: true, isAdmin: false });
    });

    test('rights given to a signed-in user count at once', async () => {
      const user = await createUser(false);
      const headers = await signIn(user);
      await app.repos.user.save(user.with({ isAdmin: true }));

      const response = await app.inject({ method: 'GET', url: '/admin/settings', headers });

      expect(response.statusCode).toBe(200);
    });

    test('an email address verified in another browser counts at once', async () => {
      const user = await createUser(false, false);
      const headers = await signIn(user);
      const before = await app.inject({ method: 'GET', url: '/test/verified', headers });
      await app.repos.user.save(user.with({ emailVerified: true }));

      const status = await app.inject({ method: 'GET', url: '/auth/session-status', headers });
      const after = await app.inject({ method: 'GET', url: '/test/verified', headers });

      expect([before.statusCode, after.statusCode]).toEqual([403, 200]);
      expect(status.json()).toEqual({ authenticated: true, emailVerified: true, isAdmin: false });
    });
  });
});
