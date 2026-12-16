import { GitProvider, ProjectId, UserId } from '@asciidocollab/domain';
import type { PrismaClient } from '@prisma/client';
import { PrismaGitCredentialStore } from '../../../src/persistence/git/prisma-git-credential-store';
import { SessionEncryption } from '../../../src/services/session-encryption';

// 32 zero bytes in base64 — a fixed test-only key, distinct from any session-encryption key,
// so a stored ciphertext can be decrypted by the test itself.
const KEY = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';

type FakeRow = {
  id: string;
  projectId: string;
  provider: 'GITHUB' | 'GITLAB' | 'BITBUCKET' | 'BITBUCKET_DATACENTER';
  encryptedToken: string;
  tokenHint: string | null;
  accountUsername: string | null;
  serverUrl: string | null;
  createdByUserId: string;
};

/**
 * Minimal in-memory stand-in for the `gitCredential` Prisma model delegate, keyed by
 * `projectId` (mirroring the table's real unique constraint). No DB/testcontainer needed —
 * this is what lets the round-trip and boundary tests below run in this sandbox.
 */
function fakePrismaClient() {
  const rows = new Map<string, FakeRow>();
  const client = {
    gitCredential: {
      upsert: jest.fn(async ({ where, create, update }: { where: { projectId: string }; create: FakeRow; update: Partial<FakeRow> }) => {
        const existing = rows.get(where.projectId);
        const row = existing ? { ...existing, ...update } : { ...create };
        rows.set(where.projectId, row);
        return row;
      }),
      findUnique: jest.fn(async ({ where }: { where: { projectId: string } }) => rows.get(where.projectId) ?? null),
      deleteMany: jest.fn(async ({ where }: { where: { projectId: string } }) => {
        const existed = rows.delete(where.projectId);
        return { count: existed ? 1 : 0 };
      }),
    },
  };
  return { client: client as unknown as PrismaClient, rows };
}

/** Wires a fresh fake Prisma client + a real `SessionEncryption` into a fresh store instance. */
function makeStore() {
  const { client, rows } = fakePrismaClient();
  const encryption = new SessionEncryption({ encryptionKey: KEY });
  const store = new PrismaGitCredentialStore(client, encryption);
  return { store, rows, encryption, client };
}

describe('PrismaGitCredentialStore', () => {
  const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440010');
  const otherProjectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440011');
  const createdByUserId = UserId.create('550e8400-e29b-41d4-a716-446655440020');
  const provider = GitProvider.create('github');
  const plaintext = 'ghp_supersecrettoken1234567890';

  describe('save + load', () => {
    it('encrypts the plaintext token internally: decrypting what load() returns yields it back', async () => {
      const { store, encryption } = makeStore();

      await store.save(projectId, { token: plaintext, provider, createdByUserId });
      const found = await store.load(projectId);

      expect(found).not.toBeNull();
      expect(found!.encryptedToken).not.toBe(plaintext);
      expect(encryption.decrypt(found!.encryptedToken)).toBe(plaintext);
    });

    it('derives the tokenHint from the plaintext token', async () => {
      const { store } = makeStore();

      await store.save(projectId, { token: plaintext, provider, createdByUserId });

      const found = await store.load(projectId);
      expect(found?.tokenHint).toBe('7890');
    });

    it('returns null when reading a project with no stored credential', async () => {
      const { store } = makeStore();

      expect(await store.load(projectId)).toBeNull();
    });

    it('persists the non-nullable provider and createdByUserId columns the GitCredential table requires', async () => {
      const { store, rows } = makeStore();

      await store.save(projectId, { token: plaintext, provider: GitProvider.create('gitlab'), createdByUserId });

      const row = rows.get(projectId.value);
      expect(row?.provider).toBe('GITLAB');
      expect(row?.createdByUserId).toBe(createdByUserId.value);
    });

    it.each([
      ['github', 'GITHUB'],
      ['gitlab', 'GITLAB'],
      ['bitbucket', 'BITBUCKET'],
      ['bitbucket-datacenter', 'BITBUCKET_DATACENTER'],
    ])('stores the %s provider as the %s column value', async (name, column) => {
      const { store, rows } = makeStore();

      await store.save(projectId, { token: plaintext, provider: GitProvider.create(name), createdByUserId });

      expect(rows.get(projectId.value)?.provider).toBe(column);
    });

    it('stores a Bitbucket Data Center account username in the clear and reads it back on both read paths', async () => {
      const { store, rows } = makeStore();

      await store.save(projectId, {
        token: plaintext,
        provider: GitProvider.create('bitbucket-datacenter'),
        createdByUserId,
        accountUsername: 'jsmith',
        serverUrl: 'https://bitbucket.corp.example:7990',
      });

      expect(rows.get(projectId.value)?.accountUsername).toBe('jsmith');
      expect(rows.get(projectId.value)?.serverUrl).toBe('https://bitbucket.corp.example:7990');
      const loaded = await store.load(projectId);
      expect(loaded?.accountUsername).toBe('jsmith');
      expect(loaded?.serverUrl).toBe('https://bitbucket.corp.example:7990');
      expect(await store.loadDecrypted(projectId)).toEqual({
        token: plaintext,
        tokenHint: '7890',
        accountUsername: 'jsmith',
        serverUrl: 'https://bitbucket.corp.example:7990',
      });
    });

    it('a rotation replaces the stored account username, clearing it when the new credential has none', async () => {
      const { store, rows } = makeStore();
      const dataCenter = GitProvider.create('bitbucket-datacenter');
      await store.save(projectId, { token: 'old-token-aaaa', provider: dataCenter, createdByUserId, accountUsername: 'jsmith' });

      await store.save(projectId, { token: 'new-token-bbbb', provider: dataCenter, createdByUserId });

      expect(rows.get(projectId.value)?.accountUsername).toBeNull();
    });

    it('overwrites the previous credential when saving again for the same project', async () => {
      const { store, encryption } = makeStore();
      await store.save(projectId, { token: 'old-token-aaaa', provider, createdByUserId });

      await store.save(projectId, { token: 'new-token-bbbb', provider, createdByUserId });

      const found = await store.load(projectId);
      expect(found?.tokenHint).toBe('bbbb');
      expect(encryption.decrypt(found!.encryptedToken)).toBe('new-token-bbbb');
    });

    it('keeps credentials for different projects independent', async () => {
      const { store, encryption } = makeStore();
      await store.save(projectId, { token: 'token-one-1111', provider, createdByUserId });
      await store.save(otherProjectId, { token: 'token-two-2222', provider, createdByUserId });

      const found = await store.load(otherProjectId);
      expect(encryption.decrypt(found!.encryptedToken)).toBe('token-two-2222');
    });

    it('never persists the plaintext token: the stored row only ever contains ciphertext', async () => {
      const { store, rows } = makeStore();

      await store.save(projectId, { token: plaintext, provider, createdByUserId });

      const row = rows.get(projectId.value);
      expect(row?.encryptedToken).not.toContain(plaintext);
      expect(JSON.stringify(row)).not.toContain(plaintext);
    });

    it('never logs the plaintext token during save or load', async () => {
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const { store } = makeStore();

        await store.save(projectId, { token: plaintext, provider, createdByUserId });
        await store.load(projectId);

        for (const spy of [logSpy, warnSpy, errorSpy]) {
          for (const call of spy.mock.calls) {
            expect(call.join(' ')).not.toContain(plaintext);
          }
        }
      } finally {
        logSpy.mockRestore();
        warnSpy.mockRestore();
        errorSpy.mockRestore();
      }
    });
  });

  describe('delete', () => {
    it('removes the stored credential so a later read returns null', async () => {
      const { store } = makeStore();
      await store.save(projectId, { token: plaintext, provider, createdByUserId });

      await store.delete(projectId);

      expect(await store.load(projectId)).toBeNull();
    });

    it('treats deleting a project with no stored credential as a no-op', async () => {
      const { store } = makeStore();

      await expect(store.delete(projectId)).resolves.toBeUndefined();
    });

    it('leaves other projects untouched', async () => {
      const { store } = makeStore();
      await store.save(projectId, { token: 'token-one-1111', provider, createdByUserId });
      await store.save(otherProjectId, { token: 'token-two-2222', provider, createdByUserId });

      await store.delete(projectId);

      expect(await store.load(otherProjectId)).not.toBeNull();
    });
  });

  describe('loadDecrypted (adapter-specific execution-time decrypted path)', () => {
    it('returns the decrypted plaintext token and the tokenHint', async () => {
      const { store } = makeStore();
      await store.save(projectId, { token: plaintext, provider, createdByUserId });

      const decrypted = await store.loadDecrypted(projectId);

      expect(decrypted).toEqual({ token: plaintext, tokenHint: '7890', accountUsername: null, serverUrl: null });
    });

    it('returns null when the project has no stored credential', async () => {
      const { store } = makeStore();

      expect(await store.loadDecrypted(projectId)).toBeNull();
    });
  });
});
