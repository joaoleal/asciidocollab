import { GitProvider, type ProjectId } from '@asciidocollab/domain';
import type { PrismaClient } from '@prisma/client';
import {
  GIT_TOKEN_RENEWAL_MARGIN_MS,
  PrismaGitCredentialRenewals,
  gitTokenState,
} from '../../../src/persistence/git/prisma-git-credential-renewals';
import { PrismaGitCredentialStore } from '../../../src/persistence/git/prisma-git-credential-store';
import { PrismaProjectRepository } from '../../../src/persistence/project/prisma-project.repository';
import { PrismaUserRepository } from '../../../src/persistence/user/prisma-user.repository';
import { SessionEncryption } from '../../../src/services/session-encryption';
import { startTestContainer, stopTestContainer, type TestContainer } from '../../helpers/prisma-test-container';
import { createTestProject, createTestUser } from '../../helpers/test-data';

const KEY = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const NOW = new Date('2026-03-01T12:00:00.000Z');
const HOUR_MS = 60 * 60 * 1000;

function after(milliseconds: number): Date {
  return new Date(NOW.getTime() + milliseconds);
}

describe('gitTokenState', () => {
  it.each([
    ['has no known end', null, 'valid'],
    ['works for hours', after(HOUR_MS), 'valid'],
    ['is within the margin', after(GIT_TOKEN_RENEWAL_MARGIN_MS), 'due'],
    ['ends right now', NOW, 'expired'],
  ])('judges a token that %s', (_name, expiresAt, state) => {
    expect(gitTokenState({ expiresAt, renewable: true }, NOW)).toBe(state);
  });
});

describe('PrismaGitCredentialRenewals', () => {
  let container: TestContainer;
  let client: PrismaClient;
  let store: PrismaGitCredentialStore;
  let renewals: PrismaGitCredentialRenewals;
  const encryption = new SessionEncryption({ encryptionKey: KEY });

  beforeAll(async () => {
    container = await startTestContainer();
    client = container.client;
    store = new PrismaGitCredentialStore(client, encryption);
    renewals = new PrismaGitCredentialRenewals(client, encryption);
  });

  afterAll(async () => {
    await stopTestContainer(container);
  });

  async function connected(credential: { refreshToken?: string; expiresAt?: Date }): Promise<ProjectId> {
    const owner = createTestUser();
    await new PrismaUserRepository(client).save(owner);
    const project = createTestProject();
    await new PrismaProjectRepository(client).save(project);
    await store.save(project.id, {
      token: 'first-access-token',
      provider: GitProvider.create('gitlab'),
      createdByUserId: owner.id,
      ...credential,
    });
    return project.id;
  }

  async function connectedAnew(projectId: ProjectId): Promise<void> {
    const { id } = createTestUser();
    await store.save(projectId, { token: 'typed-in-token', provider: GitProvider.create('gitlab'), createdByUserId: id });
  }

  async function storedToken(projectId: ProjectId): Promise<string | undefined> {
    const credential = await store.loadDecrypted(projectId);
    return credential?.token;
  }

  it('keeps the refresh token as unreadable as the access token, next to its expiry', async () => {
    const projectId = await connected({ refreshToken: 'first-refresh-token', expiresAt: after(HOUR_MS) });

    const row = await client.gitCredential.findUniqueOrThrow({ where: { projectId: projectId.value } });

    expect(JSON.stringify(row)).not.toContain('first-refresh-token');
    expect(encryption.decrypt(row.encryptedRefreshToken ?? '')).toBe('first-refresh-token');
    expect(await renewals.lifetimeOf(projectId)).toEqual({ expiresAt: after(HOUR_MS), renewable: true });
  });

  it('gives the right to renew to one of many that ask at the same time', async () => {
    const projectId = await connected({ refreshToken: 'first-refresh-token', expiresAt: NOW });

    const claims = await Promise.all(Array.from({ length: 8 }, () => renewals.claim(projectId, NOW)));

    const won = claims.filter((claim) => claim !== null);
    expect(won).toEqual([{ claimId: expect.any(String), provider: 'gitlab', refreshToken: 'first-refresh-token', claimedAt: NOW }]);
  });

  it.each([
    ['the token works for hours', { refreshToken: 'first-refresh-token', expiresAt: after(HOUR_MS) }],
    ['there is no refresh token', { expiresAt: NOW }],
    ['the token does not expire', {}],
  ])('gives nobody the right to renew when %s', async (_name, credential) => {
    const projectId = await connected(credential);

    expect(await renewals.claim(projectId, NOW)).toBeNull();
  });

  it('stores both new tokens and lets the next renewal begin', async () => {
    const projectId = await connected({ refreshToken: 'first-refresh-token', expiresAt: NOW });
    const claim = await renewals.claim(projectId, NOW);
    if (claim === null) throw new Error('expected a claim');

    const stored = await renewals.complete(projectId, claim, {
      accessToken: 'second-access-token',
      refreshToken: 'second-refresh-token',
      expiresAt: after(HOUR_MS),
    });

    expect(stored).toBe(true);
    expect(await storedToken(projectId)).toBe('second-access-token');
    const next = await renewals.claim(projectId, after(HOUR_MS));
    expect(next?.refreshToken).toBe('second-refresh-token');
  });

  it('goes on with the same refresh token when the provider hands out no other', async () => {
    const projectId = await connected({ refreshToken: 'first-refresh-token', expiresAt: NOW });
    const claim = await renewals.claim(projectId, NOW);
    if (claim === null) throw new Error('expected a claim');

    await renewals.complete(projectId, claim, { accessToken: 'second-access-token', refreshToken: null, expiresAt: after(1) });

    const next = await renewals.claim(projectId, after(1));
    expect(next?.refreshToken).toBe('first-refresh-token');
  });

  it('leaves a credential alone that replaced the one being renewed', async () => {
    const projectId = await connected({ refreshToken: 'first-refresh-token', expiresAt: NOW });
    const claim = await renewals.claim(projectId, NOW);
    if (claim === null) throw new Error('expected a claim');
    await connectedAnew(projectId);

    const stored = await renewals.complete(projectId, claim, {
      accessToken: 'second-access-token',
      refreshToken: 'second-refresh-token',
      expiresAt: after(HOUR_MS),
    });

    expect(stored).toBe(false);
    expect(await storedToken(projectId)).toBe('typed-in-token');
    expect(await renewals.lifetimeOf(projectId)).toEqual({ expiresAt: null, renewable: false });
  });

  it('does not offer a refused refresh token again', async () => {
    const projectId = await connected({ refreshToken: 'first-refresh-token', expiresAt: NOW });
    const claim = await renewals.claim(projectId, NOW);
    if (claim === null) throw new Error('expected a claim');

    await renewals.forgetRefused(projectId, claim);

    expect(await renewals.lifetimeOf(projectId)).toEqual({ expiresAt: NOW, renewable: false });
  });

  it('lets others try once a claim was given up, or was left behind by a process that died', async () => {
    const projectId = await connected({ refreshToken: 'first-refresh-token', expiresAt: NOW });
    const givenUp = await renewals.claim(projectId, NOW);
    if (givenUp === null) throw new Error('expected a claim');
    await renewals.release(projectId, givenUp);

    expect(await renewals.claim(projectId, NOW)).not.toBeNull();
    expect(await renewals.claim(projectId, after(30_000))).toBeNull();
    expect(await renewals.claim(projectId, after(61_000))).not.toBeNull();
  });

  it('says it stored nothing once the claim lapsed and another renewal took it', async () => {
    const projectId = await connected({ refreshToken: 'first-refresh-token', expiresAt: NOW });
    const lapsed = await renewals.claim(projectId, NOW);
    if (lapsed === null) throw new Error('expected a claim');
    expect(await renewals.claim(projectId, after(61_000))).not.toBeNull();

    const stored = await renewals.complete(projectId, lapsed, { accessToken: 'late-access-token', refreshToken: null, expiresAt: after(HOUR_MS) });

    expect(stored).toBe(false);
    expect(await storedToken(projectId)).toBe('first-access-token');
  });

  it('keeps a claim from lapsing while it is held, and says when it is no longer the holder', async () => {
    const projectId = await connected({ refreshToken: 'first-refresh-token', expiresAt: NOW });
    const claim = await renewals.claim(projectId, NOW);
    if (claim === null) throw new Error('expected a claim');
    expect(claim.claimedAt).toEqual(NOW);

    expect(await renewals.holdClaim(projectId, claim, after(50_000))).toBe(true);
    expect(await renewals.claim(projectId, after(61_000))).toBeNull();

    expect(await renewals.claim(projectId, after(111_000))).not.toBeNull();
    expect(await renewals.holdClaim(projectId, claim, after(112_000))).toBe(false);
  });

  it('knows nothing about a project without a credential', async () => {
    expect(await renewals.lifetimeOf(createTestProject().id)).toBeNull();
  });
});
