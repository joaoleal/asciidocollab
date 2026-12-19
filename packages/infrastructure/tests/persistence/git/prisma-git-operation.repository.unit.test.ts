import { randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import type { PrismaClient } from '@prisma/client';
import {
  ProjectId,
  UserId,
  GitOperationId,
  GitConflictId,
  GitOperationInProgressError,
  ProjectNotFoundError,
  IllegalGitOperationTransitionError,
} from '@asciidocollab/domain';
import { PrismaGitOperationRepository } from '../../../src/persistence/git/prisma-git-operation.repository';

type OperationRow = {
  id: string;
  projectId: string;
  kind: string;
  state: string;
  branch: string | null;
  triggeredByUserId: string;
  progress: number;
  heartbeatAt: Date | null;
  claimId: string | null;
  errorCode: string | null;
  driftSummary: Prisma.JsonValue | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  createdAt: Date;
};

type ConflictRow = {
  id: string;
  operationId: string;
  path: string;
  isBinary: boolean;
  resolved: boolean;
  resolution: string | null;
  createdAt: Date;
};

type RepositoryRow = { projectId: string; currentBranch: string };

type LockRow = { projectId: string; holderId: string; expiresAt: Date };

/** Explicit shape for the fake client so `$transaction`'s closure over `client` doesn't force TS to infer its type from its own initializer (a circularity TS rejects). */
type FakeGitPrismaClient = {
  gitOperation: {
    create: jest.Mock;
    findFirst: jest.Mock;
    updateMany: jest.Mock;
    findUnique: jest.Mock;
    findUniqueOrThrow: jest.Mock;
  };
  gitConflict: { create: jest.Mock; findFirst: jest.Mock; update: jest.Mock; findMany: jest.Mock; findUnique: jest.Mock; deleteMany: jest.Mock };
  gitRepository: { findUnique: jest.Mock; update: jest.Mock };
  gitProjectLock: { create: jest.Mock; updateMany: jest.Mock; deleteMany: jest.Mock };
  $queryRaw: jest.Mock;
  $transaction: jest.Mock;
};

/**
 * Minimal in-memory stand-in for the `gitOperation`/`gitConflict`/`gitRepository`/`gitProjectLock`
 * Prisma delegates, plus `$transaction`/`$queryRaw`. No DB/testcontainer needed — this is what lets
 * the control-flow and mapping tests below run without Docker. It deliberately does NOT model real
 * Postgres concurrency/isolation (a single JS thread can't); the true concurrency behavior (SKIP
 * LOCKED claim races, guard-lease contention across connections and processes) is covered by the
 * testcontainer-based integration suite (prisma-git-operation.repository.test.ts). A test simulates
 * a lease held by someone else by seeding `locks` directly.
 */
function fakePrismaClient() {
  const operations = new Map<string, OperationRow>();
  const conflicts = new Map<string, ConflictRow>();
  const repositories = new Map<string, RepositoryRow>();
  const locks = new Map<string, LockRow>();

  const client: FakeGitPrismaClient = {
    gitOperation: {
      create: jest.fn(
        async ({
          data,
        }: {
          data: { projectId: string; kind: string; triggeredByUserId: string; branch: string | null } & Partial<OperationRow>;
        }) => {
          const row: OperationRow = {
            id: randomUUID(),
            projectId: data.projectId,
            kind: data.kind,
            state: data.state ?? 'QUEUED',
            branch: data.branch ?? null,
            triggeredByUserId: data.triggeredByUserId,
            progress: 0,
            heartbeatAt: data.heartbeatAt ?? null,
            claimId: data.claimId ?? null,
            errorCode: null,
            driftSummary: null,
            startedAt: data.startedAt ?? null,
            finishedAt: null,
            createdAt: new Date(),
          };
          operations.set(row.id, row);
          return row;
        },
      ),
      findFirst: jest.fn(
        async ({
          where,
          select,
        }: {
          where: { projectId: string; state: { in: string[] }; id?: { not: string } };
          select?: { id: true };
        }) => {
          for (const row of operations.values()) {
            if (
              row.projectId === where.projectId &&
              where.state.in.includes(row.state) &&
              (!where.id || row.id !== where.id.not)
            ) {
              // withGuard's active-op check passes `select: { id: true }`; findActiveOperation
              // passes no select and needs the full row back to map into a domain `GitOperation`.
              return select ? { id: row.id } : row;
            }
          }
          return null;
        },
      ),
      updateMany: jest.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string; state?: string | { in: string[] }; claimId?: string };
          data: Partial<OperationRow>;
        }) => {
          const row = operations.get(where.id);
          if (!row) return { count: 0 };
          const states = typeof where.state === 'string' ? [where.state] : where.state?.in;
          if (states && !states.includes(row.state)) return { count: 0 };
          if (where.claimId !== undefined && where.claimId !== row.claimId) return { count: 0 };
          Object.assign(row, data);
          // Prisma writes SQL NULL for a `Json?` column via the `Prisma.DbNull` sentinel, not JS null;
          // normalize it here so the stored row mirrors what a real read would return.
          if ((data as { driftSummary?: unknown }).driftSummary === Prisma.DbNull) row.driftSummary = null;
          return { count: 1 };
        },
      ),
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => operations.get(where.id) ?? null),
      findUniqueOrThrow: jest.fn(async ({ where }: { where: { id: string } }) => {
        const row = operations.get(where.id);
        if (!row) throw new Error('gitOperation row not found in fake');
        return row;
      }),
    },
    gitConflict: {
      findFirst: jest.fn(
        async ({ where }: { where: { operationId: string; path: string } }) =>
          [...conflicts.values()].find((row) => row.operationId === where.operationId && row.path === where.path) ?? null,
      ),
      update: jest.fn(async ({ where, data }: { where: { id: string }; data: Partial<ConflictRow> }) => {
        const row = conflicts.get(where.id);
        if (!row) throw new Error('gitConflict row not found in fake');
        const updated = { ...row, ...data };
        conflicts.set(row.id, updated);
        return updated;
      }),
      create: jest.fn(
        async ({ data }: { data: { operationId: string; path: string; isBinary: boolean } }) => {
          const row: ConflictRow = {
            id: randomUUID(),
            operationId: data.operationId,
            path: data.path,
            isBinary: data.isBinary,
            resolved: false,
            resolution: null,
            createdAt: new Date(),
          };
          conflicts.set(row.id, row);
          return row;
        },
      ),
      findMany: jest.fn(
        async ({
          where,
          orderBy,
        }: {
          where: { operationId: string };
          orderBy?: { createdAt: 'asc' | 'desc' };
        }) => {
          const rows = [...conflicts.values()]
            .filter((c) => c.operationId === where.operationId)
            .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
          return orderBy?.createdAt === 'desc' ? rows.toReversed() : rows;
        },
      ),
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => conflicts.get(where.id) ?? null),
      deleteMany: jest.fn(async ({ where }: { where: { operationId: string } }) => {
        let count = 0;
        for (const [id, row] of conflicts) {
          if (row.operationId === where.operationId) {
            conflicts.delete(id);
            count += 1;
          }
        }
        return { count };
      }),
    },
    gitRepository: {
      findUnique: jest.fn(async ({ where }: { where: { projectId: string } }) => repositories.get(where.projectId) ?? null),
      update: jest.fn(async ({ where, data }: { where: { projectId: string }; data: Partial<RepositoryRow> }) => {
        const row = repositories.get(where.projectId);
        if (!row) throw new Error('gitRepository row not found in fake');
        Object.assign(row, data);
        return row;
      }),
    },
    gitProjectLock: {
      create: jest.fn(async ({ data }: { data: LockRow }) => {
        if (locks.has(data.projectId)) {
          throw new Prisma.PrismaClientKnownRequestError('Unique constraint failed on the fields: (`projectId`)', {
            code: 'P2002',
            clientVersion: '7.9.1',
          });
        }
        locks.set(data.projectId, { ...data });
        return data;
      }),
      updateMany: jest.fn(
        async ({
          where,
          data,
        }: {
          where: { projectId: string; holderId?: string; expiresAt?: { lt: Date } };
          data: Partial<LockRow>;
        }) => {
          const row = locks.get(where.projectId);
          if (!row) return { count: 0 };
          if (where.holderId !== undefined && row.holderId !== where.holderId) return { count: 0 };
          if (where.expiresAt && !(row.expiresAt < where.expiresAt.lt)) return { count: 0 };
          Object.assign(row, data);
          return { count: 1 };
        },
      ),
      deleteMany: jest.fn(async ({ where }: { where: { projectId: string; holderId: string } }) => {
        const row = locks.get(where.projectId);
        if (!row || row.holderId !== where.holderId) return { count: 0 };
        locks.delete(where.projectId);
        return { count: 1 };
      }),
    },
    $queryRaw: jest.fn(async () => []),
    $transaction: jest.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback(client)),
  };

  return {
    client: client as unknown as PrismaClient,
    operations,
    conflicts,
    repositories,
    locks,
    /** The same client, typed as the fake it is, for reaching its mocks. */
    fake: client,
  };
}

describe('PrismaGitOperationRepository', () => {
  const projA = ProjectId.create('550e8400-e29b-41d4-a716-446655440030');
  const projB = ProjectId.create('550e8400-e29b-41d4-a716-446655440031');
  const user = UserId.create('550e8400-e29b-41d4-a716-446655440032');

  describe('enqueue', () => {
    it('enqueues an operation in QUEUED state with the given fields', async () => {
      const { client } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client);

      const op = await repo.enqueue({ projectId: projA, kind: 'PUSH', triggeredByUserId: user, branch: 'main' });

      expect(op.state).toBe('QUEUED');
      expect(op.projectId.value).toBe(projA.value);
      expect(op.kind).toBe('PUSH');
      expect(op.triggeredByUserId.value).toBe(user.value);
      expect(op.branch).toBe('main');
      expect(op.progress).toBe(0);
      expect(op.heartbeatAt).toBeNull();
    });

    it('defaults branch to null when omitted', async () => {
      const { client } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client);

      const op = await repo.enqueue({ projectId: projA, kind: 'COMMIT', triggeredByUserId: user });

      expect(op.branch).toBeNull();
    });

    it('regression: maps a P2002 unique-constraint violation (a concurrent enqueue racing GitOperation_one_active_per_project) to GitOperationInProgressError', async () => {
      const { client } = fakePrismaClient();
      (client.gitOperation.create as unknown as jest.Mock).mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('Unique constraint failed on the fields: (`projectId`)', {
          code: 'P2002',
          clientVersion: '7.9.1',
        }),
      );
      const repo = new PrismaGitOperationRepository(client);

      await expect(repo.enqueue({ projectId: projA, kind: 'PUSH', triggeredByUserId: user })).rejects.toBeInstanceOf(
        GitOperationInProgressError,
      );
    });

    it.each(['gitProjectLock', 'gitOperation'] as const)(
      'reports a project deleted meanwhile as not found when the %s insert has no project to refer to',
      async (table) => {
        const { client, fake } = fakePrismaClient();
        fake[table].create.mockRejectedValueOnce(
          new Prisma.PrismaClientKnownRequestError('Foreign key constraint violated', { code: 'P2003', clientVersion: '7.9.1' }),
        );
        const repo = new PrismaGitOperationRepository(client);

        await expect(repo.enqueue({ projectId: projA, kind: 'FETCH', triggeredByUserId: user })).rejects.toBeInstanceOf(
          ProjectNotFoundError,
        );
      },
    );

    it('re-throws an unrelated Prisma error from enqueue rather than treating it as an in-progress conflict', async () => {
      const { client } = fakePrismaClient();
      const unrelated = new Prisma.PrismaClientKnownRequestError('connection reset', {
        code: 'P1017',
        clientVersion: '7.9.1',
      });
      (client.gitOperation.create as unknown as jest.Mock).mockRejectedValueOnce(unrelated);
      const repo = new PrismaGitOperationRepository(client);

      await expect(repo.enqueue({ projectId: projA, kind: 'PUSH', triggeredByUserId: user })).rejects.toBe(
        unrelated,
      );
    });

    it('inserts while holding the project’s guard lease, in a transaction that renews that lease first, then releases it, with no raw SQL', async () => {
      const { client, locks, fake } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client);

      await repo.enqueue({ projectId: projA, kind: 'PUSH', triggeredByUserId: user });

      const [acquiredAt] = fake.gitProjectLock.create.mock.invocationCallOrder;
      const [transactionAt] = fake.$transaction.mock.invocationCallOrder;
      const [renewedAt] = fake.gitProjectLock.updateMany.mock.invocationCallOrder;
      const [insertedAt] = fake.gitOperation.create.mock.invocationCallOrder;
      const [releasedAt] = fake.gitProjectLock.deleteMany.mock.invocationCallOrder;
      expect(acquiredAt).toBeLessThan(transactionAt!);
      expect(transactionAt).toBeLessThan(renewedAt!);
      expect(renewedAt).toBeLessThan(insertedAt!);
      expect(insertedAt).toBeLessThan(releasedAt!);
      const { holderId } = fake.gitProjectLock.create.mock.calls[0]![0].data;
      expect(fake.gitProjectLock.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { projectId: projA.value, holderId } }),
      );
      expect(fake.$transaction).toHaveBeenCalledTimes(1);
      expect(locks.has(projA.value)).toBe(false);
      expect(client.$queryRaw).not.toHaveBeenCalled();
    });

    it('releases the guard lease even when the insert is refused by the one-active-operation index', async () => {
      const { client, locks, fake } = fakePrismaClient();
      fake.gitOperation.create.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('Unique constraint failed on the fields: (`projectId`)', {
          code: 'P2002',
          clientVersion: '7.9.1',
        }),
      );
      const repo = new PrismaGitOperationRepository(client);

      await expect(repo.enqueue({ projectId: projA, kind: 'PUSH', triggeredByUserId: user })).rejects.toBeInstanceOf(
        GitOperationInProgressError,
      );
      expect(locks.has(projA.value)).toBe(false);
    });

    it('refuses with GitOperationInProgressError, without inserting, while a synchronous guarded action holds the project’s lease', async () => {
      const { client, locks } = fakePrismaClient();
      locks.set(projA.value, { projectId: projA.value, holderId: randomUUID(), expiresAt: new Date(Date.now() + 60_000) });
      const repo = new PrismaGitOperationRepository(client);

      await expect(repo.enqueue({ projectId: projA, kind: 'PULL', triggeredByUserId: user })).rejects.toBeInstanceOf(
        GitOperationInProgressError,
      );
      expect(client.gitOperation.create).not.toHaveBeenCalled();
    });

    it('writes what the operation reads under the lease, once no other operation is active, before inserting it', async () => {
      const { client, fake, locks } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client);
      const leaseHeld: boolean[] = [];
      const beforeQueued = jest.fn(async () => {
        leaseHeld.push(locks.has(projA.value));
      });

      await repo.enqueue({ projectId: projA, kind: 'INITIALIZE', triggeredByUserId: user, beforeQueued });

      expect(leaseHeld).toEqual([true]);
      const [wroteAt] = beforeQueued.mock.invocationCallOrder;
      const [insertedAt] = fake.gitOperation.create.mock.invocationCallOrder;
      expect(wroteAt).toBeLessThan(insertedAt!);
    });

    it('writes nothing while another operation is active, or another holder has the lease', async () => {
      const { client, locks } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client);
      await repo.enqueue({ projectId: projA, kind: 'PULL', triggeredByUserId: user });
      locks.set(projB.value, { projectId: projB.value, holderId: randomUUID(), expiresAt: new Date(Date.now() + 60_000) });
      const beforeQueued = jest.fn(async () => undefined);

      for (const projectId of [projA, projB]) {
        await expect(
          repo.enqueue({ projectId, kind: 'INITIALIZE', triggeredByUserId: user, beforeQueued }),
        ).rejects.toBeInstanceOf(GitOperationInProgressError);
      }
      expect(beforeQueued).not.toHaveBeenCalled();
    });

    it('queues nothing when writing what the operation reads fails', async () => {
      const { client, locks } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client);
      const failure = new Error('credential store unavailable');

      await expect(
        repo.enqueue({ projectId: projA, kind: 'INITIALIZE', triggeredByUserId: user, beforeQueued: async () => { throw failure; } }),
      ).rejects.toBe(failure);
      expect(client.gitOperation.create).not.toHaveBeenCalled();
      expect(locks.has(projA.value)).toBe(false);
    });
  });

  describe('claimNextQueued', () => {
    it('returns null when there is nothing to claim', async () => {
      const { client } = fakePrismaClient();
      (client.$queryRaw as unknown as jest.Mock).mockResolvedValueOnce([]);
      const repo = new PrismaGitOperationRepository(client);

      expect(await repo.claimNextQueued(30_000)).toBeNull();
    });

    it('maps the claimed row back to a GitOperation entity', async () => {
      const { client } = fakePrismaClient();
      const row: OperationRow = {
        id: randomUUID(),
        projectId: projA.value,
        kind: 'PUSH',
        state: 'RUNNING',
        branch: 'main',
        triggeredByUserId: user.value,
        progress: 0,
        heartbeatAt: new Date('2026-01-01T00:00:05.000Z'),
        claimId: null,
        errorCode: null,
        driftSummary: null,
        startedAt: new Date('2026-01-01T00:00:00.000Z'),
        finishedAt: null,
        createdAt: new Date('2025-12-31T00:00:00.000Z'),
      };
      (client.$queryRaw as unknown as jest.Mock).mockResolvedValueOnce([row]);
      const repo = new PrismaGitOperationRepository(client);

      const claimed = await repo.claimNextQueued(30_000);

      expect(claimed?.id.value).toBe(row.id);
      expect(claimed?.projectId.value).toBe(projA.value);
      expect(claimed?.kind).toBe('PUSH');
      expect(claimed?.state).toBe('RUNNING');
      expect(claimed?.branch).toBe('main');
      expect(claimed?.triggeredByUserId.value).toBe(user.value);
      expect(claimed?.heartbeatAt).toEqual(row.heartbeatAt);
      expect(claimed?.startedAt).toEqual(row.startedAt);
      expect(claimed?.createdAt).toEqual(row.createdAt);
    });

    it('issues one FOR UPDATE SKIP LOCKED claim with parameterized (never string-interpolated) values', async () => {
      const { client } = fakePrismaClient();
      (client.$queryRaw as unknown as jest.Mock).mockResolvedValueOnce([]);
      const repo = new PrismaGitOperationRepository(client);

      const before = Date.now();
      await repo.claimNextQueued(45_000);
      const after = Date.now();

      expect(client.$queryRaw).toHaveBeenCalledTimes(1);
      const call = (client.$queryRaw as unknown as jest.Mock).mock.calls[0] as [
        readonly string[],
        ...unknown[],
      ];
      const [strings, ...values] = call;
      const [staleBefore, nowA, nowB] = values.filter((value) => value instanceof Date);
      const sql = [...strings].join('');

      // The claim + reclaim + RUNNING transition happen in one atomic statement.
      expect(sql).toContain('FOR UPDATE SKIP LOCKED');
      expect(sql).toContain('QUEUED');
      expect(sql).toContain('RUNNING');
      // Values are bound parameters, never spliced into the SQL text.
      expect(sql).not.toMatch(/\d{4}-\d{2}-\d{2}T/);

      expect(nowA).toEqual(nowB); // the same "now" is bound twice (heartbeatAt + COALESCE(startedAt, now))
      expect(nowA.getTime()).toBeGreaterThanOrEqual(before);
      expect(nowA.getTime()).toBeLessThanOrEqual(after);
      expect(staleBefore.getTime()).toBe(nowA.getTime() - 45_000);
    });
  });

  describe('heartbeat', () => {
    it('refreshes heartbeatAt for an existing operation', async () => {
      const { client, operations } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client);
      const enqueued = await repo.enqueue({ projectId: projA, kind: 'COMMIT', triggeredByUserId: user });

      operations.get(enqueued.id.value)!.state = 'RUNNING';

      expect(await repo.heartbeat(enqueued.id)).toBe(true);

      expect(operations.get(enqueued.id.value)?.heartbeatAt).toBeInstanceOf(Date);
    });

    it('is a no-op for an operation id that does not exist', async () => {
      const { client } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client);

      await expect(repo.heartbeat(GitOperationId.create(randomUUID()))).resolves.toBe(false);
    });
  });

  describe('transition', () => {
    it('moves a RUNNING operation to SUCCEEDED, setting progress to 100 and finishedAt', async () => {
      const { client, operations } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client);
      const enqueued = await repo.enqueue({ projectId: projA, kind: 'PUSH', triggeredByUserId: user });
      operations.get(enqueued.id.value)!.state = 'RUNNING';

      const result = await repo.transition(enqueued.id, 'SUCCEEDED');

      expect(result.success).toBe(true);
      expect(result.success && result.value.state).toBe('SUCCEEDED');
      expect(result.success && result.value.progress).toBe(100);
      expect(result.success && result.value.finishedAt).toBeInstanceOf(Date);
      expect(result.success && result.value.errorCode).toBeNull();
    });

    it('persists and reads back a driftSummary on a SUCCEEDED transition, versioned in the column', async () => {
      const { client, operations } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client);
      const enqueued = await repo.enqueue({ projectId: projA, kind: 'PULL', triggeredByUserId: user });
      operations.get(enqueued.id.value)!.state = 'RUNNING';
      const driftSummary = {
        total: 2,
        droppedCount: 1,
        anomalies: [
          { path: 'docs', kind: 'content_dropped_folder_occupies_path', applied: false },
          { path: 'ghost.adoc', kind: 'modified_missing_node', applied: true },
        ],
      };

      const result = await repo.transition(enqueued.id, 'SUCCEEDED', { driftSummary });

      expect(result.success && result.value.driftSummary).toEqual(driftSummary);
      // Stored envelope carries the version discriminator the tolerant reader keys on.
      expect(operations.get(enqueued.id.value)!.driftSummary).toMatchObject({ version: 1, total: 2, droppedCount: 1 });
      // Re-reading the row yields the same parsed summary.
      const read = await repo.findById(enqueued.id);
      expect(read?.driftSummary).toEqual(driftSummary);
    });

    it('clears any driftSummary on a non-SUCCEEDED transition', async () => {
      const { client, operations } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client);
      const enqueued = await repo.enqueue({ projectId: projA, kind: 'PULL', triggeredByUserId: user });
      operations.get(enqueued.id.value)!.state = 'RUNNING';

      const result = await repo.transition(enqueued.id, 'FAILED', { errorCode: 'X' });

      expect(result.success && result.value.driftSummary).toBeNull();
      expect(operations.get(enqueued.id.value)!.driftSummary).toBeNull();
    });

    it('tolerantly reads a driftSummary blob of an unknown version as null (no throw)', async () => {
      const { client, operations } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client);
      const enqueued = await repo.enqueue({ projectId: projA, kind: 'PULL', triggeredByUserId: user });
      // Simulate a row written under a future/foreign shape.
      operations.get(enqueued.id.value)!.driftSummary = { version: 99, whatever: true };

      const read = await repo.findById(enqueued.id);

      expect(read).not.toBeNull();
      expect(read?.driftSummary).toBeNull();
    });

    it('refreshes heartbeatAt when resuming into RUNNING, so a stale row is not immediately reclaimable', async () => {
      const { client, operations } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client);
      const enqueued = await repo.enqueue({ projectId: projA, kind: 'PULL', triggeredByUserId: user });
      const row = operations.get(enqueued.id.value)!;
      row.state = 'AWAITING_CONFLICT';
      // A long-stale heartbeat from when the op was first claimed, well past any sweep threshold.
      row.heartbeatAt = new Date('2000-01-01T00:00:00.000Z');

      const before = Date.now();
      const result = await repo.transition(enqueued.id, 'RUNNING');

      expect(result.success && result.value.state).toBe('RUNNING');
      const refreshed = operations.get(enqueued.id.value)!.heartbeatAt;
      expect(refreshed).not.toBeNull();
      expect(refreshed!.getTime()).toBeGreaterThanOrEqual(before);
    });

    it('does not touch heartbeatAt on a non-RUNNING transition', async () => {
      const { client, operations } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client);
      const enqueued = await repo.enqueue({ projectId: projA, kind: 'PULL', triggeredByUserId: user });
      const row = operations.get(enqueued.id.value)!;
      row.state = 'RUNNING';
      const stamped = new Date('2020-05-05T00:00:00.000Z');
      row.heartbeatAt = stamped;

      await repo.transition(enqueued.id, 'AWAITING_CONFLICT');

      expect(operations.get(enqueued.id.value)!.heartbeatAt).toEqual(stamped);
    });

    it('moves a RUNNING operation to FAILED, recording the given errorCode', async () => {
      const { client, operations } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client);
      const enqueued = await repo.enqueue({ projectId: projA, kind: 'PUSH', triggeredByUserId: user });
      operations.get(enqueued.id.value)!.state = 'RUNNING';

      const result = await repo.transition(enqueued.id, 'FAILED', { errorCode: 'REPOSITORY_UNREACHABLE' });

      expect(result.success).toBe(true);
      expect(result.success && result.value.state).toBe('FAILED');
      expect(result.success && result.value.progress).toBe(100);
      expect(result.success && result.value.errorCode).toBe('REPOSITORY_UNREACHABLE');
    });

    it('moves a RUNNING operation to AWAITING_CONFLICT without touching progress or finishedAt', async () => {
      const { client, operations } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client);
      const enqueued = await repo.enqueue({ projectId: projA, kind: 'PULL', triggeredByUserId: user });
      operations.get(enqueued.id.value)!.state = 'RUNNING';
      operations.get(enqueued.id.value)!.progress = 40;

      const result = await repo.transition(enqueued.id, 'AWAITING_CONFLICT');

      expect(result.success).toBe(true);
      expect(result.success && result.value.state).toBe('AWAITING_CONFLICT');
      expect(result.success && result.value.progress).toBe(40);
      expect(result.success && result.value.finishedAt).toBeNull();
    });

    it('moves an AWAITING_CONFLICT operation back to RUNNING on resolve', async () => {
      const { client, operations } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client);
      const enqueued = await repo.enqueue({ projectId: projA, kind: 'PULL', triggeredByUserId: user });
      operations.get(enqueued.id.value)!.state = 'AWAITING_CONFLICT';

      const result = await repo.transition(enqueued.id, 'RUNNING');

      expect(result.success).toBe(true);
      expect(result.success && result.value.state).toBe('RUNNING');
    });

    it('rejects an illegal transition (still QUEUED), leaving the row unchanged', async () => {
      const { client, operations } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client);
      const enqueued = await repo.enqueue({ projectId: projA, kind: 'PUSH', triggeredByUserId: user });

      const result = await repo.transition(enqueued.id, 'SUCCEEDED');

      expect(result.success).toBe(false);
      expect(!result.success && result.error).toBeInstanceOf(IllegalGitOperationTransitionError);
      expect(!result.success && result.error.fromState).toBe('QUEUED');
      expect(operations.get(enqueued.id.value)?.state).toBe('QUEUED');
    });

    it('rejects a transition on an operation id that does not exist', async () => {
      const { client } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client);

      const result = await repo.transition(GitOperationId.create(randomUUID()), 'SUCCEEDED');

      expect(result.success).toBe(false);
      expect(!result.success && result.error.fromState).toBeNull();
    });
  });

  describe('withGuard', () => {
    it('runs action and returns its value when the project has no active operation', async () => {
      const { client } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client);

      const result = await repo.withGuard(projA, async () => 'done', { purpose: 'COMMIT' });

      expect(result).toEqual({ success: true, value: 'done' });
    });

    it('holds the project’s guard lease while action runs and releases it afterwards, with no raw SQL', async () => {
      const { client, locks } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client);
      let leaseWhileRunning: { holderId: string; expiresAt: Date } | undefined;
      const action = jest.fn(async () => {
        leaseWhileRunning = locks.get(projA.value);
        return 'done';
      });
      const before = Date.now();

      await repo.withGuard(projA, action, { purpose: 'COMMIT' });

      expect(action).toHaveBeenCalledTimes(1);
      expect(leaseWhileRunning).toBeDefined();
      // The default lease lifetime: 30 s from acquisition.
      expect(leaseWhileRunning!.expiresAt.getTime()).toBeGreaterThanOrEqual(before + 30_000);
      expect(leaseWhileRunning!.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 30_000);
      expect(locks.has(projA.value)).toBe(false);
      expect(client.$queryRaw).not.toHaveBeenCalled();
    });

    it('honors a configured lease lifetime', async () => {
      const { client, locks } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client, { guardLeaseTtlMs: 1234 });
      let expiresAt: Date | undefined;
      const before = Date.now();

      await repo.withGuard(projA, async () => {
        expiresAt = locks.get(projA.value)?.expiresAt;
        return 'done';
      }, { purpose: 'COMMIT' });

      expect(expiresAt!.getTime()).toBeGreaterThanOrEqual(before + 1234);
      expect(expiresAt!.getTime()).toBeLessThanOrEqual(Date.now() + 1234);
    });

    it('takes over a lease whose holder let it expire, and runs action', async () => {
      const { client, locks } = fakePrismaClient();
      locks.set(projA.value, { projectId: projA.value, holderId: randomUUID(), expiresAt: new Date(Date.now() - 1) });
      const repo = new PrismaGitOperationRepository(client);

      const result = await repo.withGuard(projA, async () => 'recovered', { purpose: 'COMMIT' });

      expect(result).toEqual({ success: true, value: 'recovered' });
      expect(locks.has(projA.value)).toBe(false);
    });

    it('renews the lease while a long action is still running', async () => {
      jest.useFakeTimers();
      try {
        const { client, fake } = fakePrismaClient();
        const repo = new PrismaGitOperationRepository(client, { guardLeaseRenewEveryMs: 100 });
        let finish: () => void = () => {};
        const guarded = repo.withGuard(projA, () => new Promise<string>((resolve) => (finish = () => resolve('done'))), { purpose: 'COMMIT' });
        await jest.advanceTimersByTimeAsync(350);

        expect(fake.gitProjectLock.updateMany).toHaveBeenCalledTimes(3);
        expect(fake.gitProjectLock.updateMany).toHaveBeenCalledWith(
          expect.objectContaining({ where: expect.objectContaining({ projectId: projA.value, holderId: expect.any(String) }) }),
        );

        finish();
        await guarded;
        await jest.advanceTimersByTimeAsync(500);
        // Renewal stops with the action.
        expect(fake.gitProjectLock.updateMany).toHaveBeenCalledTimes(3);
      } finally {
        jest.useRealTimers();
      }
    });

    it('still reports the action’s value when releasing the lease fails — the lease then just expires', async () => {
      const { client, fake } = fakePrismaClient();
      fake.gitProjectLock.deleteMany.mockRejectedValueOnce(new Error('connection reset'));
      const repo = new PrismaGitOperationRepository(client);

      expect(await repo.withGuard(projA, async () => 'committed', { purpose: 'COMMIT' })).toEqual({ success: true, value: 'committed' });
    });

    it('never writes the project’s GitRepository row, so a guarded action writing that row cannot wait on its own guard', async () => {
      const { client, repositories } = fakePrismaClient();
      repositories.set(projA.value, { projectId: projA.value, currentBranch: 'main' });
      const repo = new PrismaGitOperationRepository(client);

      await repo.withGuard(projA, async () => 'done', { purpose: 'COMMIT' });

      expect(client.gitRepository.update).not.toHaveBeenCalled();
    });

    it('fails with GitOperationInProgressError without calling action when an active operation already exists', async () => {
      const { client } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client);
      await repo.enqueue({ projectId: projA, kind: 'PUSH', triggeredByUserId: user });
      const action = jest.fn(async () => 'should not run');

      const result = await repo.withGuard(projA, action, { purpose: 'COMMIT' });

      expect(result.success).toBe(false);
      expect(!result.success && result.error).toBeInstanceOf(GitOperationInProgressError);
      expect(action).not.toHaveBeenCalled();
    });

    it('does not let one project’s active operation block another project', async () => {
      const { client } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client);
      await repo.enqueue({ projectId: projA, kind: 'PUSH', triggeredByUserId: user });

      const result = await repo.withGuard(projB, async () => 'unblocked', { purpose: 'COMMIT' });

      expect(result).toEqual({ success: true, value: 'unblocked' });
    });

    it('fails with GitOperationInProgressError, without checking for operations or calling action, when another guard already holds the project’s lease', async () => {
      const { client, locks } = fakePrismaClient();
      const otherHolder = randomUUID();
      locks.set(projA.value, { projectId: projA.value, holderId: otherHolder, expiresAt: new Date(Date.now() + 60_000) });
      const repo = new PrismaGitOperationRepository(client);
      const action = jest.fn(async () => 'should not run');

      const result = await repo.withGuard(projA, action, { purpose: 'COMMIT' });

      expect(result.success).toBe(false);
      expect(!result.success && result.error).toBeInstanceOf(GitOperationInProgressError);
      expect(client.gitOperation.findFirst).not.toHaveBeenCalled();
      expect(action).not.toHaveBeenCalled();
      expect(locks.get(projA.value)?.holderId).toBe(otherHolder);
    });

    it('propagates the action’s own error rather than swallowing it into a Result', async () => {
      const { client } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client);
      const boom = new Error('action failed');

      await expect(
        repo.withGuard(projA, async () => {
          throw boom;
        }, { purpose: 'COMMIT' }),
      ).rejects.toBe(boom);
    });

    it('re-throws an unrelated Prisma error rather than treating it as the guard being busy', async () => {
      const { client, fake } = fakePrismaClient();
      const unrelated = new Prisma.PrismaClientKnownRequestError('connection reset', {
        code: 'P1017',
        clientVersion: '7.9.1',
      });
      fake.gitProjectLock.create.mockRejectedValueOnce(unrelated);
      const repo = new PrismaGitOperationRepository(client);

      await expect(repo.withGuard(projA, async () => 'x', { purpose: 'COMMIT' })).rejects.toBe(unrelated);
    });

    it('omits the id exclusion from the active-op check when excludeOperationId is not given (every synchronous caller)', async () => {
      const { client } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client);

      await repo.withGuard(projA, async () => 'done', { purpose: 'COMMIT' });

      const [{ where }] = (client.gitOperation.findFirst as unknown as jest.Mock).mock.calls[0] as [
        { where: { projectId: string; state: { in: string[] }; id?: { not: string } } },
      ];
      expect(where.id).toBeUndefined();
    });

    it('regression: with excludeOperationId given (the async queued path), runs action outside any transaction and returns its value — no guard lock, no active-op re-check', async () => {
      const { client, operations, repositories, fake } = fakePrismaClient();
      repositories.set(projA.value, { projectId: projA.value, currentBranch: 'main' });
      const repo = new PrismaGitOperationRepository(client);
      const enqueued = await repo.enqueue({ projectId: projA, kind: 'INITIALIZE', triggeredByUserId: user });
      // The worker claims the operation into RUNNING before this use case's own `withGuard` call
      // ever runs (see claimNextQueued); simulate that directly, as the other tests above do.
      operations.get(enqueued.id.value)!.state = 'RUNNING';
      // The enqueue above took and released its own lease; only what withGuard does is under test.
      fake.gitProjectLock.create.mockClear();
      const action = jest.fn(async () => 'done');

      const result = await repo.withGuard(projA, action, { purpose: 'INITIALIZE', excludeOperationId: enqueued.id });

      expect(result).toEqual({ success: true, value: 'done' });
      expect(action).toHaveBeenCalledTimes(1);
      // The index-backed single-flight guarantee means this path never takes the guard lease and
      // never re-checks for an active operation.
      expect(fake.gitProjectLock.create).not.toHaveBeenCalled();
      expect(client.gitOperation.findFirst).not.toHaveBeenCalled();
      expect(client.gitRepository.update).not.toHaveBeenCalled();
    });

    it('regression: on the excludeOperationId (async) path, propagates the action’s own error unchanged rather than swallowing it into a Result', async () => {
      const { client } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client);
      const boom = new Error('publish failed');

      await expect(
        repo.withGuard(
          projA,
          async () => {
            throw boom;
          },
          { purpose: 'INITIALIZE', excludeOperationId: GitOperationId.create(randomUUID()) },
        ),
      ).rejects.toBe(boom);
    });

    it('without excludeOperationId, takes the lease and checks for an active operation, outside any transaction, before running action', async () => {
      const { client, repositories, fake } = fakePrismaClient();
      repositories.set(projA.value, { projectId: projA.value, currentBranch: 'main' });
      const repo = new PrismaGitOperationRepository(client);
      const action = jest.fn(async () => 'done');

      const result = await repo.withGuard(projA, action, { purpose: 'COMMIT' });

      expect(result).toEqual({ success: true, value: 'done' });
      expect(client.$transaction).not.toHaveBeenCalled();
      expect(fake.gitProjectLock.create).toHaveBeenCalledTimes(1);
      expect(client.gitOperation.findFirst).toHaveBeenCalledTimes(1);
      expect(fake.gitProjectLock.create.mock.invocationCallOrder[0]).toBeLessThan(
        fake.gitOperation.findFirst.mock.invocationCallOrder[0]!,
      );
      expect(fake.gitOperation.findFirst.mock.invocationCallOrder[0]).toBeLessThan(action.mock.invocationCallOrder[0]!);
      expect(client.gitRepository.update).not.toHaveBeenCalled();
    });
  });

  describe('findActiveOperation', () => {
    it('returns null when the project has no operations at all', async () => {
      const { client } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client);

      expect(await repo.findActiveOperation(projA)).toBeNull();
    });

    it('finds a QUEUED operation as active, mapped to a full domain GitOperation', async () => {
      const { client } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client);
      const enqueued = await repo.enqueue({ projectId: projA, kind: 'PULL', triggeredByUserId: user });

      const active = await repo.findActiveOperation(projA);

      expect(active?.id.value).toBe(enqueued.id.value);
      expect(active?.kind).toBe('PULL');
      expect(active?.state).toBe('QUEUED');
      expect(active?.projectId.value).toBe(projA.value);
    });

    it('finds a RUNNING operation as active', async () => {
      // Set the row directly rather than via claimNextQueued, which relies on the raw-SQL
      // FOR-UPDATE-SKIP-LOCKED path this fake does not model (see fakePrismaClient's header comment).
      const { client, operations } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client);
      const id = randomUUID();
      operations.set(id, {
        id,
        projectId: projA.value,
        kind: 'BRANCH_SWITCH',
        state: 'RUNNING',
        branch: null,
        triggeredByUserId: user.value,
        progress: 0,
        heartbeatAt: new Date(),
        claimId: null,
        errorCode: null,
        driftSummary: null,
        startedAt: new Date(),
        finishedAt: null,
        createdAt: new Date(),
      });

      const active = await repo.findActiveOperation(projA);

      expect(active?.state).toBe('RUNNING');
      expect(active?.kind).toBe('BRANCH_SWITCH');
    });

    it('returns null once the project’s only operation has reached a terminal state', async () => {
      const { client, operations } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client);
      const id = randomUUID();
      operations.set(id, {
        id,
        projectId: projA.value,
        kind: 'PULL',
        state: 'SUCCEEDED',
        branch: null,
        triggeredByUserId: user.value,
        progress: 100,
        heartbeatAt: null,
        claimId: null,
        errorCode: null,
        driftSummary: null,
        startedAt: new Date(),
        finishedAt: new Date(),
        createdAt: new Date(),
      });

      expect(await repo.findActiveOperation(projA)).toBeNull();
    });

    it('does not let one project’s active operation surface for another project', async () => {
      const { client } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client);
      await repo.enqueue({ projectId: projA, kind: 'PULL', triggeredByUserId: user });

      expect(await repo.findActiveOperation(projB)).toBeNull();
    });
  });

  describe('findById', () => {
    it('returns null for an operation id that does not exist', async () => {
      const { client } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client);

      expect(await repo.findById(GitOperationId.create(randomUUID()))).toBeNull();
    });

    it('reads back an operation regardless of its current state, including a terminal one', async () => {
      // Row inserted directly as RUNNING (rather than via enqueue+claimNextQueued, which relies on
      // the raw-SQL FOR-UPDATE-SKIP-LOCKED path this fake does not model) so `transition` has a
      // legal RUNNING -> FAILED edge to take.
      const { client, operations } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client);
      const id = randomUUID();
      operations.set(id, {
        id,
        projectId: projA.value,
        kind: 'PUSH',
        state: 'RUNNING',
        branch: null,
        triggeredByUserId: user.value,
        progress: 40,
        heartbeatAt: new Date(),
        claimId: null,
        errorCode: null,
        driftSummary: null,
        startedAt: new Date(),
        finishedAt: null,
        createdAt: new Date(),
      });
      const operationId = GitOperationId.create(id);
      await repo.transition(operationId, 'FAILED', { errorCode: 'remote_rejected' });

      const found = await repo.findById(operationId);

      expect(found?.id.value).toBe(id);
      expect(found?.state).toBe('FAILED');
      expect(found?.errorCode).toBe('remote_rejected');
    });
  });

  describe('conflict CRUD', () => {
    it('round-trips a created conflict through list and get', async () => {
      const { client } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client);
      const operation = await repo.enqueue({ projectId: projA, kind: 'PULL', triggeredByUserId: user });

      const created = await repo.createConflict({ operationId: operation.id, path: 'docs/intro.adoc' });

      expect(created.resolved).toBe(false);
      expect(created.resolution).toBeNull();
      expect(created.isBinary).toBe(false);
      expect(await repo.getConflict(created.id)).toEqual(created);
      expect(await repo.listConflicts(operation.id)).toEqual([created]);
    });

    it('persists isBinary when set', async () => {
      const { client } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client);
      const operation = await repo.enqueue({ projectId: projA, kind: 'PULL', triggeredByUserId: user });

      const created = await repo.createConflict({ operationId: operation.id, path: 'image.png', isBinary: true });

      expect(created.isBinary).toBe(true);
    });

    it('lists only the conflicts belonging to the requested operation', async () => {
      const { client } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client);
      const operationOne = await repo.enqueue({ projectId: projA, kind: 'PULL', triggeredByUserId: user });
      const operationTwo = await repo.enqueue({ projectId: projB, kind: 'PULL', triggeredByUserId: user });
      const conflictOne = await repo.createConflict({ operationId: operationOne.id, path: 'a.adoc' });
      await repo.createConflict({ operationId: operationTwo.id, path: 'b.adoc' });

      expect(await repo.listConflicts(operationOne.id)).toEqual([conflictOne]);
    });

    it('returns null for a conflict id that does not exist', async () => {
      const { client } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client);

      expect(await repo.getConflict(GitConflictId.create(randomUUID()))).toBeNull();
    });

    it('clears every conflict recorded for an operation, leaving other operations’ conflicts untouched', async () => {
      const { client } = fakePrismaClient();
      const repo = new PrismaGitOperationRepository(client);
      const operationOne = await repo.enqueue({ projectId: projA, kind: 'PULL', triggeredByUserId: user });
      const operationTwo = await repo.enqueue({ projectId: projB, kind: 'PULL', triggeredByUserId: user });
      await repo.createConflict({ operationId: operationOne.id, path: 'a.adoc' });
      await repo.createConflict({ operationId: operationOne.id, path: 'b.adoc', isBinary: true });
      const untouched = await repo.createConflict({ operationId: operationTwo.id, path: 'c.adoc' });

      await repo.clearConflicts(operationOne.id);

      expect(await repo.listConflicts(operationOne.id)).toEqual([]);
      expect(await repo.listConflicts(operationTwo.id)).toEqual([untouched]);
    });
  });
});
