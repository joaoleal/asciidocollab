import { createHash, randomUUID } from 'node:crypto';
import { Email, Timestamps, User, UserId } from '@asciidocollab/domain';
import { startTestContainer, stopTestContainer } from '@asciidocollab/testing';
import { buildServer } from '../src/index';
import { usersAdminStatusRoute } from '../src/routes/admin/users-admin-status';
import { emailConfirmRoute } from '../src/routes/auth/email/confirm';
import { loginRoute } from '../src/routes/auth/login';
import { profileUpdateRoute } from '../src/routes/auth/me/profile';
import { passwordChangeRoute } from '../src/routes/auth/password/change';
import { passwordResetRoute } from '../src/routes/auth/password/reset';
import { verifyEmailRoute } from '../src/routes/auth/verify-email';
import { setupTestEnvironment } from './helpers/test-environment';

const PASSWORD = 'ValidP@ssw0rd123!';
const NEW_PASSWORD = 'ChangedP@ssw0rd456!';

/** The columns of a stored token that the link of a user carries as `token`. */
function storedToken(user: User, token: string) {
  const tokenHash = createHash('sha256').update(token).digest('hex');
  return { userId: user.id.value, tokenHash, expiresAt: new Date(Date.now() + 3_600_000) };
}

describe('The avatar and theme of a user', () => {
  let app: Awaited<ReturnType<typeof buildServer>>;
  let testContext: Awaited<ReturnType<typeof startTestContainer>>;

  beforeAll(async () => {
    setupTestEnvironment();

    testContext = await startTestContainer();
    app = await buildServer({ prisma: testContext.client });
    await app.register(loginRoute);
    await app.register(profileUpdateRoute);
    await app.register(passwordChangeRoute);
    await app.register(passwordResetRoute);
    await app.register(emailConfirmRoute);
    await app.register(verifyEmailRoute);
    await app.register(usersAdminStatusRoute);
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await stopTestContainer(testContext);
  });

  async function createUser(isAdmin: boolean): Promise<User> {
    const id = UserId.create(randomUUID());
    const user = new User(
      id, Email.create(`${id.value}@example.com`), 'Test User', await app.services.passwordHasher.hash(PASSWORD), [],
      null, null, isAdmin, new Timestamps(), false, 'SELF_REGISTERED', 'bottts-neutral', 'dark',
    );
    await app.repos.user.save(user);
    return user;
  }

  async function signIn(user: User): Promise<string> {
    const payload = { email: user.email.value, password: PASSWORD };
    const response = await app.inject({ method: 'POST', url: '/auth/login', payload });
    return `${response.cookies[0]?.name}=${response.cookies[0]?.value}`;
  }

  const changes: Array<[string, (user: User) => Promise<{ statusCode: number }>, object]> = [
    [
      'the password is changed',
      async (user) => app.inject({
        method: 'POST',
        url: '/auth/password/change',
        headers: { cookie: await signIn(user) },
        payload: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
      }),
      {},
    ],
    [
      'the password is reset',
      async (user) => {
        const token = randomUUID();
        await app.prisma.passwordResetToken.create({ data: storedToken(user, token) });
        const payload = { token, newPassword: NEW_PASSWORD };
        return app.inject({ method: 'POST', url: '/auth/password/reset', payload });
      },
      {},
    ],
    [
      'the display name is changed',
      async (user) => app.inject({
        method: 'PATCH',
        url: '/auth/me/profile',
        headers: { cookie: await signIn(user) },
        payload: { displayName: 'New Name' },
      }),
      { displayName: 'New Name' },
    ],
    [
      'a new email address is confirmed',
      async (user) => {
        const token = randomUUID();
        const pendingEmail = `new-${user.email.value}`;
        await app.prisma.emailChangeToken.create({ data: { ...storedToken(user, token), pendingEmail } });
        return app.inject({ method: 'GET', url: `/auth/email/confirm?token=${token}` });
      },
      {},
    ],
    [
      'the email address is verified',
      async (user) => {
        const token = randomUUID();
        await app.prisma.emailVerificationToken.create({ data: storedToken(user, token) });
        return app.inject({ method: 'GET', url: `/auth/verify-email?token=${token}` });
      },
      { emailVerified: true },
    ],
    [
      'administrator rights are given',
      async (user) => app.inject({
        method: 'PATCH',
        url: `/admin/users/${user.id.value}/admin`,
        headers: { cookie: await signIn(await createUser(true)) },
        payload: { isAdmin: true },
      }),
      { isAdmin: true },
    ],
  ];

  test.each(changes)('are still there after %s', async (_name, change, changed) => {
    const user = await createUser(false);

    const response = await change(user);

    expect(response.statusCode).toBe(200);
    const row = await app.prisma.user.findUniqueOrThrow({ where: { id: user.id.value } });
    expect(row).toMatchObject({ avatarKey: 'bottts-neutral', appTheme: 'dark', ...changed });
  });
});
