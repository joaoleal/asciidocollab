import { createHash, randomUUID } from 'node:crypto';
import { Email, Timestamps, User, UserId } from '@asciidocollab/domain';
import { startTestContainer, stopTestContainer } from '@asciidocollab/testing';
import { buildServer } from '../src/index';
import { usersAdminStatusRoute } from '../src/routes/admin/users-admin-status';
import { usersRemoveRoute } from '../src/routes/admin/users-remove';
import { loginRoute } from '../src/routes/auth/login';
import { meRoute } from '../src/routes/auth/me';
import { passwordChangeRoute } from '../src/routes/auth/password/change';
import { passwordResetRoute } from '../src/routes/auth/password/reset';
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
    await app.register(meRoute);
    await app.register(usersRemoveRoute);
    await app.register(usersAdminStatusRoute);
    await app.register(passwordChangeRoute);
    await app.register(passwordResetRoute);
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

  async function createUser(isAdmin: boolean): Promise<User> {
    const id = UserId.create(randomUUID());
    const passwordHash = await app.services.passwordHasher.hash(PASSWORD);
    const user = new User(
      id, Email.create(`${id.value}@example.com`), 'Test User', passwordHash, [], null, null, isAdmin, new Timestamps(),
      true, 'SELF_REGISTERED',
    );
    await app.repos.user.save(user);
    return user;
  }

  async function signIn(user: User, password = PASSWORD): Promise<SignedIn> {
    const response = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: user.email.value, password },
    });
    expect(response.statusCode).toBe(200);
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
});
