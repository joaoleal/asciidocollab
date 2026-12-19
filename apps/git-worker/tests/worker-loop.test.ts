import pino from 'pino';
import { IllegalGitOperationTransitionError, ProjectId, UserId } from '@asciidocollab/domain';
import type { GitOperation } from '@asciidocollab/domain';
import { ClaimLostError, confirmClaim } from '../src/claim.js';
import { createGitWorkerLoop } from '../src/worker-loop.js';
import { OperationsHeldHere } from '../src/operations-held-here.js';
import type { GitOperationHandlerRegistry } from '../src/dispatch/git-operation-dispatcher.js';
import { InMemoryGitOperationRepository } from './helpers/in-memory-git-operation-repository.js';
import { InMemoryAuditLogRepository } from './helpers/in-memory-audit-log-repository.js';

const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440100');
const otherProjectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440102');
const thirdProjectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440103');
const user = UserId.create('550e8400-e29b-41d4-a716-446655440101');

/** Silent logger — the loop logs diagnostics on error paths that are expected in several tests here. */
const logger = pino({ level: 'silent' });

/** Polls `predicate` until it is true or `timeoutMs` elapses, without busy-spinning the CPU. */
async function waitUntil(predicate: () => boolean | Promise<boolean>, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!(await predicate())) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('waitUntil: condition was never met');
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Builds a loop with fast, test-sized timings and the given handler registry, defaulting collaborators to no-ops/fakes. */
function buildLoop(overrides: {
  gitOperationRepository?: InMemoryGitOperationRepository;
  auditLogRepository?: InMemoryAuditLogRepository;
  handlers?: GitOperationHandlerRegistry;
  recoverWorkingTree?: jest.Mock;
  pollIntervalMs?: number;
  heartbeatIntervalMs?: number;
  staleHeartbeatAfterMs?: number;
  maxConcurrentOperations?: number;
  heldHere?: OperationsHeldHere;
}) {
  const gitOperationRepository = overrides.gitOperationRepository ?? new InMemoryGitOperationRepository();
  const auditLogRepository = overrides.auditLogRepository ?? new InMemoryAuditLogRepository();
  const recoverWorkingTree = overrides.recoverWorkingTree ?? jest.fn(async () => {});

  const loop = createGitWorkerLoop({
    gitOperationRepository,
    auditLogRepository,
    handlers: overrides.handlers ?? {},
    recoverWorkingTree,
    logger,
    pollIntervalMs: overrides.pollIntervalMs ?? 10,
    heartbeatIntervalMs: overrides.heartbeatIntervalMs ?? 10,
    staleHeartbeatAfterMs: overrides.staleHeartbeatAfterMs ?? 30_000,
    maxConcurrentOperations: overrides.maxConcurrentOperations ?? 1,
    ...(overrides.heldHere ? { heldHere: overrides.heldHere } : {}),
  });

  return { loop, gitOperationRepository, auditLogRepository, recoverWorkingTree };
}

describe('git-worker run loop', () => {
  it('claims a QUEUED operation and dispatches it to the handler registered for its kind', async () => {
    const calls: GitOperation[] = [];
    const handlers: GitOperationHandlerRegistry = {
      PUSH: async (operation) => {
        calls.push(operation);
        return { kind: 'succeeded' };
      },
    };
    const { loop, gitOperationRepository } = buildLoop({ handlers });
    const enqueued = await gitOperationRepository.enqueue({ projectId, kind: 'PUSH', triggeredByUserId: user });

    loop.start();
    try {
      await waitUntil(() => calls.length === 1);
      expect(calls[0].id.value).toBe(enqueued.id.value);
    } finally {
      await loop.stop();
    }
  });

  it('does not dispatch a claimed operation to a handler registered for a different kind', async () => {
    const pushCalls: string[] = [];
    const pullCalls: string[] = [];
    const handlers: GitOperationHandlerRegistry = {
      PUSH: async (op) => {
        pushCalls.push(op.id.value);
        return { kind: 'succeeded' };
      },
      PULL: async (op) => {
        pullCalls.push(op.id.value);
        return { kind: 'succeeded' };
      },
    };
    const { loop, gitOperationRepository } = buildLoop({ handlers });
    const enqueued = await gitOperationRepository.enqueue({ projectId, kind: 'PULL', triggeredByUserId: user });

    loop.start();
    try {
      await waitUntil(() => pullCalls.length === 1);
      expect(pullCalls).toEqual([enqueued.id.value]);
      expect(pushCalls).toEqual([]);
    } finally {
      await loop.stop();
    }
  });

  it('recovers the claimed operation\'s working tree before dispatching its handler', async () => {
    const callOrder: string[] = [];
    const recoverWorkingTree = jest.fn(async () => {
      callOrder.push('recover');
    });
    const handlers: GitOperationHandlerRegistry = {
      COMMIT: async () => {
        callOrder.push('handler');
        return { kind: 'succeeded' };
      },
    };
    const { loop, gitOperationRepository } = buildLoop({ handlers, recoverWorkingTree });
    await gitOperationRepository.enqueue({ projectId, kind: 'COMMIT', triggeredByUserId: user });

    loop.start();
    try {
      await waitUntil(() => callOrder.length === 2);
      expect(callOrder).toEqual(['recover', 'handler']);
      expect(recoverWorkingTree).toHaveBeenCalledTimes(1);
    } finally {
      await loop.stop();
    }
  });

  // A refs-only operation reads and writes no working-tree content, so it has no use for the recovery
  // step — and the background remote refresh enqueues a FETCH for every connected repository every
  // sweep, so skipping it keeps that hot path to the fetch alone.
  it.each(['FETCH', 'PUSH'] as const)(
    'skips the working-tree recovery before a %s, which only touches refs',
    async (kind) => {
      const dispatched: string[] = [];
      const handlers: GitOperationHandlerRegistry = {
        [kind]: async () => {
          dispatched.push(kind);
          return { kind: 'succeeded' };
        },
      };
      const { loop, gitOperationRepository, recoverWorkingTree } = buildLoop({ handlers });
      await gitOperationRepository.enqueue({ projectId, kind, triggeredByUserId: user });

      loop.start();
      try {
        await waitUntil(() => dispatched.length === 1);
        expect(recoverWorkingTree).not.toHaveBeenCalled();
      } finally {
        await loop.stop();
      }
    },
  );

  it.each(['PULL', 'BRANCH_SWITCH', 'IMPORT', 'INITIALIZE'] as const)(
    'recovers the working tree before a content-touching %s',
    async (kind) => {
      const dispatched: string[] = [];
      const handlers: GitOperationHandlerRegistry = {
        [kind]: async () => {
          dispatched.push(kind);
          return { kind: 'succeeded' };
        },
      };
      const { loop, gitOperationRepository, recoverWorkingTree } = buildLoop({ handlers });
      await gitOperationRepository.enqueue({ projectId, kind, triggeredByUserId: user });

      loop.start();
      try {
        await waitUntil(() => dispatched.length === 1);
        expect(recoverWorkingTree).toHaveBeenCalledTimes(1);
      } finally {
        await loop.stop();
      }
    },
  );

  it('refreshes the heartbeat on an interval while a claimed job is running', async () => {
    const { promise: blocker, resolve: releaseHandler } = Promise.withResolvers<void>();
    const handlers: GitOperationHandlerRegistry = {
      FETCH: async () => {
        await blocker;
        return { kind: 'succeeded' };
      },
    };
    const { loop, gitOperationRepository } = buildLoop({ handlers, heartbeatIntervalMs: 10 });
    const heartbeatSpy = jest.spyOn(gitOperationRepository, 'heartbeat');
    await gitOperationRepository.enqueue({ projectId, kind: 'FETCH', triggeredByUserId: user });

    loop.start();
    try {
      await waitUntil(() => heartbeatSpy.mock.calls.length >= 2);
    } finally {
      releaseHandler();
      await loop.stop();
    }
  });

  it('sets SUCCEEDED and records an AuditLog entry when the handler succeeds', async () => {
    const handlers: GitOperationHandlerRegistry = { PUSH: async () => ({ kind: 'succeeded' }) };
    const { loop, gitOperationRepository, auditLogRepository } = buildLoop({ handlers });
    const enqueued = await gitOperationRepository.enqueue({ projectId, kind: 'PUSH', triggeredByUserId: user });

    loop.start();
    try {
      await waitUntil(async () => {
        const logs = await auditLogRepository.findAll();
        return logs.length === 1;
      });
    } finally {
      await loop.stop();
    }

    const logs = await auditLogRepository.findAll();
    expect(logs).toHaveLength(1);
    expect(logs[0].action).toBe('git.operation_succeeded');
    expect(logs[0].resourceId).toBe(enqueued.id.value);
    expect(logs[0].projectId?.value).toBe(projectId.value);
    expect(logs[0].userId?.value).toBe(user.value);

    // Re-fetch via claimNextQueued would move it again; assert terminal state directly isn't
    // exposed by the port beyond claim/transition, so assert through a fresh transition attempt
    // instead: SUCCEEDED is terminal, so any further transition must be rejected as illegal.
    const result = await gitOperationRepository.transition(enqueued.id, 'FAILED', { errorCode: 'X' });
    expect(result.success).toBe(false);
  });

  it('persists the driftSummary carried by a succeeded outcome onto the operation', async () => {
    const driftSummary = {
      total: 1,
      droppedCount: 1,
      anomalies: [{ path: 'docs', kind: 'content_dropped_folder_occupies_path', applied: false }],
    };
    const handlers: GitOperationHandlerRegistry = { PULL: async () => ({ kind: 'succeeded', driftSummary }) };
    const { loop, gitOperationRepository, auditLogRepository } = buildLoop({ handlers });
    const enqueued = await gitOperationRepository.enqueue({ projectId, kind: 'PULL', triggeredByUserId: user });

    loop.start();
    try {
      await waitUntil(async () => {
        const logs = await auditLogRepository.findAll();
        return logs.length === 1;
      });
    } finally {
      await loop.stop();
    }

    const stored = await gitOperationRepository.findById(enqueued.id);
    expect(stored?.state).toBe('SUCCEEDED');
    expect(stored?.driftSummary).toEqual(driftSummary);
  });

  it('sets FAILED and records an AuditLog entry with the errorCode when the handler fails', async () => {
    const handlers: GitOperationHandlerRegistry = {
      PULL: async () => ({ kind: 'failed', errorCode: 'REPOSITORY_UNREACHABLE' }),
    };
    const { loop, gitOperationRepository, auditLogRepository } = buildLoop({ handlers });
    const enqueued = await gitOperationRepository.enqueue({ projectId, kind: 'PULL', triggeredByUserId: user });

    loop.start();
    try {
      await waitUntil(async () => {
        const logs = await auditLogRepository.findAll();
        return logs.length === 1;
      });
    } finally {
      await loop.stop();
    }

    const logs = await auditLogRepository.findAll();
    expect(logs[0].action).toBe('git.operation_failed');
    expect(logs[0].resourceId).toBe(enqueued.id.value);
    expect(logs[0].metadata.errorCode).toBe('REPOSITORY_UNREACHABLE');
  });

  it('sets FAILED with UNHANDLED_GIT_OPERATION_KIND when no handler is registered for the claimed kind', async () => {
    const { loop, gitOperationRepository, auditLogRepository } = buildLoop({ handlers: {} });
    await gitOperationRepository.enqueue({ projectId, kind: 'BRANCH_CREATE', triggeredByUserId: user });

    loop.start();
    try {
      await waitUntil(async () => {
        const logs = await auditLogRepository.findAll();
        return logs.length === 1;
      });
    } finally {
      await loop.stop();
    }

    const logs = await auditLogRepository.findAll();
    expect(logs[0].action).toBe('git.operation_failed');
    expect(logs[0].metadata.errorCode).toBe('UNHANDLED_GIT_OPERATION_KIND');
  });

  it('sets FAILED via the safe generic error code when a registered handler throws', async () => {
    const handlers: GitOperationHandlerRegistry = {
      PUSH: async () => {
        throw new Error('leaking internals should never reach the terminal state or the audit log');
      },
    };
    const { loop, gitOperationRepository, auditLogRepository } = buildLoop({ handlers });
    await gitOperationRepository.enqueue({ projectId, kind: 'PUSH', triggeredByUserId: user });

    loop.start();
    try {
      await waitUntil(async () => {
        const logs = await auditLogRepository.findAll();
        return logs.length === 1;
      });
    } finally {
      await loop.stop();
    }

    const logs = await auditLogRepository.findAll();
    expect(logs[0].action).toBe('git.operation_failed');
    expect(logs[0].metadata.errorCode).toBe('GIT_OPERATION_HANDLER_FAILED');
    expect(JSON.stringify(logs[0].metadata)).not.toContain('leaking internals');
  });

  it('moves a claimed operation to AWAITING_CONFLICT without recording an AuditLog entry', async () => {
    const handlers: GitOperationHandlerRegistry = { PULL: async () => ({ kind: 'awaitingConflict' }) };
    const { loop, gitOperationRepository, auditLogRepository } = buildLoop({ handlers });
    const enqueued = await gitOperationRepository.enqueue({ projectId, kind: 'PULL', triggeredByUserId: user });

    loop.start();
    try {
      await waitUntil(async () => {
        // AWAITING_CONFLICT is active, so a second op on the same project is refused by withGuard.
        const guard = await gitOperationRepository.withGuard(projectId, async () => 'blocked', { purpose: 'COMMIT' });
        return !guard.success;
      });
    } finally {
      await loop.stop();
    }

    expect(await auditLogRepository.findAll()).toEqual([]);
    // Sanity: the operation really did land in AWAITING_CONFLICT (RUNNING -> AWAITING_CONFLICT is
    // legal; RUNNING -> RUNNING is not, so this transition attempt distinguishes the two).
    const backToRunning = await gitOperationRepository.transition(enqueued.id, 'RUNNING');
    expect(backToRunning.success).toBe(true);
  });

  it('sets ABORTED and records an AuditLog entry when the handler reports aborted', async () => {
    const handlers: GitOperationHandlerRegistry = { DISCARD: async () => ({ kind: 'aborted' }) };
    const { loop, gitOperationRepository, auditLogRepository } = buildLoop({ handlers });
    await gitOperationRepository.enqueue({ projectId, kind: 'DISCARD', triggeredByUserId: user });

    loop.start();
    try {
      await waitUntil(async () => {
        const logs = await auditLogRepository.findAll();
        return logs.length === 1;
      });
    } finally {
      await loop.stop();
    }

    const logs = await auditLogRepository.findAll();
    expect(logs[0].action).toBe('git.operation_aborted');
  });

  it('opportunistically reclaims a stale RUNNING operation left by a crashed worker', async () => {
    const calls: string[] = [];
    const handlers: GitOperationHandlerRegistry = {
      PUSH: async (op) => {
        calls.push(op.id.value);
        return { kind: 'succeeded' };
      },
    };
    const gitOperationRepository = new InMemoryGitOperationRepository();
    const enqueued = await gitOperationRepository.enqueue({ projectId, kind: 'PUSH', triggeredByUserId: user });
    // Simulate a worker that claimed the op and then crashed: it is now RUNNING with a heartbeat
    // that will be stale well before the loop's very short threshold below.
    await gitOperationRepository.claimNextQueued(30_000);

    const { loop } = buildLoop({ handlers, gitOperationRepository, staleHeartbeatAfterMs: 5 });

    await new Promise((resolve) => setTimeout(resolve, 20)); // let the heartbeat go stale
    loop.start();
    try {
      await waitUntil(() => calls.includes(enqueued.id.value));
    } finally {
      await loop.stop();
    }
  });

  it('sets FAILED with a safe error code when the working-tree recovery throws, never reaching the handler', async () => {
    const handlerCalls: string[] = [];
    const handlers: GitOperationHandlerRegistry = {
      // A content-landing kind: ref-only kinds (FETCH/PUSH) never run the recovery at all.
      PULL: async (op) => {
        handlerCalls.push(op.id.value);
        return { kind: 'succeeded' };
      },
    };
    const recoverWorkingTree = jest.fn(async () => {
      throw new Error('merge --abort failed: leaking internals should never reach the audit log');
    });
    const { loop, gitOperationRepository, auditLogRepository } = buildLoop({ handlers, recoverWorkingTree });
    await gitOperationRepository.enqueue({ projectId, kind: 'PULL', triggeredByUserId: user });

    loop.start();
    try {
      await waitUntil(async () => {
        const logs = await auditLogRepository.findAll();
        return logs.length === 1;
      });
    } finally {
      await loop.stop();
    }

    const logs = await auditLogRepository.findAll();
    expect(logs[0].action).toBe('git.operation_failed');
    expect(logs[0].metadata.errorCode).toBe('WORKING_TREE_RECOVERY_FAILED');
    expect(handlerCalls).toEqual([]);
    expect(JSON.stringify(logs[0].metadata)).not.toContain('leaking internals');
  });

  it('does not busy-spin: it claims only once while nothing is queued over several poll intervals', async () => {
    const { loop, gitOperationRepository } = buildLoop({ pollIntervalMs: 20 });
    const claimSpy = jest.spyOn(gitOperationRepository, 'claimNextQueued');

    loop.start();
    await new Promise((resolve) => setTimeout(resolve, 65));
    await loop.stop();

    // Over ~65ms with a 20ms poll interval, a non-busy-spinning loop claims a small, bounded
    // number of times (~3-4), never anywhere close to what a tight busy-loop would rack up.
    expect(claimSpy.mock.calls.length).toBeLessThan(10);
    expect(claimSpy.mock.calls.length).toBeGreaterThan(0);
  });

  it('stops cleanly: stop() resolves and no further claims happen afterwards', async () => {
    const { loop, gitOperationRepository } = buildLoop({});
    loop.start();
    await new Promise((resolve) => setTimeout(resolve, 15));
    await loop.stop();

    const claimSpy = jest.spyOn(gitOperationRepository, 'claimNextQueued');
    await gitOperationRepository.enqueue({ projectId, kind: 'PUSH', triggeredByUserId: user });
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(claimSpy).not.toHaveBeenCalled();
  });
});

async function hasAudited(auditLogRepository: InMemoryAuditLogRepository, count: number): Promise<boolean> {
  const logs = await auditLogRepository.findAll();
  return logs.length === count;
}

/** A PULL handler that holds every operation until it is let go, and records which ones it got. */
function holdingHandler() {
  const started: string[] = [];
  const held = new Map<string, () => void>();
  const handlers: GitOperationHandlerRegistry = {
    PULL: async (operation) => {
      started.push(operation.projectId.value);
      await new Promise<void>((resolve) => held.set(operation.projectId.value, resolve));
      return { kind: 'succeeded' };
    },
  };
  return { started, handlers, letGo: (project: ProjectId) => held.get(project.value)?.() };
}

describe('git-worker run loop with several projects', () => {
  const projects = [projectId, otherProjectId, thirdProjectId];

  async function loopWithQueuedPulls(overrides: Omit<Parameters<typeof buildLoop>[0], 'handlers'>) {
    const held = holdingHandler();
    const built = buildLoop({ ...overrides, handlers: held.handlers });
    for (const id of projects) {
      await built.gitOperationRepository.enqueue({ projectId: id, kind: 'PULL', triggeredByUserId: user });
    }
    return { ...held, ...built };
  }

  it("runs one project's operation while another project's long one is still going", async () => {
    const { loop, started, letGo, auditLogRepository } = await loopWithQueuedPulls({ maxConcurrentOperations: 4 });
    loop.start();
    try {
      await waitUntil(() => started.length === 3);
      letGo(otherProjectId);
      await waitUntil(() => hasAudited(auditLogRepository, 1));
      const [log] = await auditLogRepository.findAll();
      expect(log.projectId?.value).toBe(otherProjectId.value);
    } finally {
      for (const id of projects) letGo(id);
      await loop.stop();
    }
  });

  it('never runs more at a time than allowed, and fills a free place at once', async () => {
    const { loop, started, letGo, gitOperationRepository } = await loopWithQueuedPulls({
      maxConcurrentOperations: 2,
      pollIntervalMs: 60_000,
    });
    const claim = jest.spyOn(gitOperationRepository, 'claimNextQueued');
    loop.start();
    try {
      await waitUntil(() => started.length === 2);
      await new Promise((resolve) => setTimeout(resolve, 30));
      // What can not be run yet stays queued, where another worker may take it.
      expect(claim).toHaveBeenCalledTimes(2);
      letGo(projectId);
      await waitUntil(() => started.length === 3);
    } finally {
      for (const id of projects) letGo(id);
      await waitUntil(() => started.length === 3);
      for (const id of projects) letGo(id);
      await loop.stop();
    }
  });

  it('keeps the heartbeat of every running operation going', async () => {
    const { loop, letGo, gitOperationRepository } = await loopWithQueuedPulls({ maxConcurrentOperations: 4 });
    const heartbeat = jest.spyOn(gitOperationRepository, 'heartbeat');
    loop.start();
    try {
      await waitUntil(() => new Set(heartbeat.mock.calls.map(([id]) => id.value)).size === 3);
    } finally {
      for (const id of projects) letGo(id);
      await loop.stop();
    }
  });

  it('stops only once every running operation has ended, claiming nothing more', async () => {
    const { loop, started, letGo, gitOperationRepository, auditLogRepository } = await loopWithQueuedPulls({
      maxConcurrentOperations: 2,
    });
    loop.start();
    await waitUntil(() => started.length === 2);
    const claim = jest.spyOn(gitOperationRepository, 'claimNextQueued');

    let stopped = false;
    const stopping = loop.stop().then(() => {
      stopped = true;
    });
    letGo(projectId);
    await waitUntil(() => hasAudited(auditLogRepository, 1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(stopped).toBe(false);

    letGo(otherProjectId);
    await stopping;
    expect(await auditLogRepository.findAll()).toHaveLength(2);
    expect(claim).not.toHaveBeenCalled();
    expect(started).toHaveLength(2);
  });

  it('does not run an operation twice when its heartbeats could not be recorded in time', async () => {
    const { handlers, started, letGo } = holdingHandler();
    const { loop, gitOperationRepository, auditLogRepository } = buildLoop({
      handlers,
      maxConcurrentOperations: 4,
      staleHeartbeatAfterMs: 5,
    });
    jest.spyOn(gitOperationRepository, 'heartbeat').mockRejectedValue(new Error('the database is away'));
    const claim = jest.spyOn(gitOperationRepository, 'claimNextQueued');
    await gitOperationRepository.enqueue({ projectId, kind: 'PULL', triggeredByUserId: user });
    loop.start();
    try {
      // Claimed again as if its worker had crashed, by the very worker that is running it.
      await waitUntil(async () => {
        const claimed = await Promise.all(claim.mock.results.map(({ value }) => value));
        return claimed.filter((operation) => operation !== null).length >= 3;
      });
      expect(started).toHaveLength(1);
    } finally {
      letGo(projectId);
      await loop.stop();
    }
    expect(await auditLogRepository.findAll()).toHaveLength(1);
  });

  it('hands an operation that a request still runs here the new claim instead of running it a second time', async () => {
    const ran: GitOperation[] = [];
    const heldHere = new OperationsHeldHere();
    const { loop, gitOperationRepository } = buildLoop({
      handlers: {
        DISCARD: async (operation) => {
          ran.push(operation);
          return { kind: 'succeeded' };
        },
      },
      heldHere,
      staleHeartbeatAfterMs: 5,
    });
    // A discard served over the internal RPC: running here, outside the loop, its heartbeats unrecorded.
    const discard = await gitOperationRepository.begin({ projectId, kind: 'DISCARD', triggeredByUserId: user });
    const handedOver: GitOperation[] = [];
    heldHere.hold(discard.id.value, (operation) => handedOver.push(operation));
    loop.start();
    try {
      await waitUntil(() => handedOver.length > 0);
    } finally {
      await loop.stop();
    }
    expect(handedOver[0].id.value).toBe(discard.id.value);
    expect(handedOver[0].claimId).not.toBe(discard.claimId);
    expect(ran).toHaveLength(0);
    expect(await gitOperationRepository.findById(discard.id)).toMatchObject({ state: 'RUNNING' });
  });

  it('runs an operation that a request left behind here once it no longer runs', async () => {
    const ran: GitOperation[] = [];
    const heldHere = new OperationsHeldHere();
    const { loop, gitOperationRepository } = buildLoop({
      handlers: {
        DISCARD: async (operation) => {
          ran.push(operation);
          return { kind: 'succeeded' };
        },
      },
      heldHere,
      staleHeartbeatAfterMs: 5,
    });
    const discard = await gitOperationRepository.begin({ projectId, kind: 'DISCARD', triggeredByUserId: user });
    heldHere.hold(discard.id.value, () => {});
    heldHere.letGo(discard.id.value);
    loop.start();
    try {
      await waitUntil(() => ran.length === 1);
    } finally {
      await loop.stop();
    }
    expect(await gitOperationRepository.findById(discard.id)).toMatchObject({ state: 'SUCCEEDED' });
  });

  it('goes on after the outcome of an operation could not be recorded', async () => {
    const { loop, started, letGo, gitOperationRepository, auditLogRepository } = await loopWithQueuedPulls({});
    jest.spyOn(gitOperationRepository, 'transition').mockRejectedValueOnce(new Error('the database is away'));
    loop.start();
    try {
      await waitUntil(() => started.length === 1);
      letGo(projectId);
      await waitUntil(() => started.length === 2);
      letGo(otherProjectId);
      await waitUntil(() => hasAudited(auditLogRepository, 1));
    } finally {
      await waitUntil(() => started.length === 3);
      letGo(thirdProjectId);
      await loop.stop();
    }
  });

  it('stops an operation that another worker took over while this one was stalled, and leaves its end to that one', async () => {
    const changed: string[] = [];
    const { promise: stalled, resolve: resume } = Promise.withResolvers<void>();
    const { loop, gitOperationRepository, auditLogRepository } = buildLoop({
      staleHeartbeatAfterMs: 20,
      handlers: {
        PULL: async () => {
          await confirmClaim();
          changed.push('before');
          await stalled;
          await confirmClaim();
          changed.push('after');
          return { kind: 'succeeded' };
        },
      },
    });
    const enqueued = await gitOperationRepository.enqueue({ projectId, kind: 'PULL', triggeredByUserId: user });
    loop.start();
    await waitUntil(() => changed.length === 1);
    // Nothing is heard from the first worker, so the operation goes to a second one.
    const heartbeat = jest.spyOn(gitOperationRepository, 'heartbeat').mockRejectedValue(new Error('the database is away'));
    await waitUntil(async () => (await gitOperationRepository.claimNextQueued(20)) !== null);
    heartbeat.mockRestore();
    const takenOver = await gitOperationRepository.findById(enqueued.id);
    resume();
    await loop.stop();

    expect(changed).toEqual(['before']);
    expect(await gitOperationRepository.findById(enqueued.id)).toMatchObject({ state: 'RUNNING', claimId: takenOver?.claimId });
    expect(await auditLogRepository.findAll()).toHaveLength(0);
  });

  it('leaves an operation that was stopped half done to be picked up again, whatever its handler made of that', async () => {
    const { loop, gitOperationRepository } = buildLoop({
      staleHeartbeatAfterMs: 0,
      handlers: {
        PULL: async () => {
          jest.spyOn(gitOperationRepository, 'heartbeat').mockRejectedValue(new Error('the database is away'));
          jest.spyOn(gitOperationRepository, 'claimNextQueued').mockResolvedValue(null);
          const stopped = await confirmClaim().then(() => false, () => true);
          return { kind: 'failed', errorCode: stopped ? 'stopped' : 'went on' };
        },
      },
    });
    const enqueued = await gitOperationRepository.enqueue({ projectId, kind: 'PULL', triggeredByUserId: user });
    loop.start();
    await waitUntil(async () => {
      const operation = await gitOperationRepository.findById(enqueued.id);
      return operation?.state === 'RUNNING';
    });
    await loop.stop();

    expect(await gitOperationRepository.findById(enqueued.id)).toMatchObject({ state: 'RUNNING' });
  });
  it.each([
    ['a failure', 'FAILED', { kind: 'failed', errorCode: 'X' }],
    ['a conflict', 'AWAITING_CONFLICT', { kind: 'awaitingConflict' }],
  ] as const)('records nothing more when the move to the state of %s is refused', async (_label, toState, outcome) => {
    const { loop, gitOperationRepository, auditLogRepository } = buildLoop({ handlers: { PULL: async () => outcome } });
    const enqueued = await gitOperationRepository.enqueue({ projectId, kind: 'PULL', triggeredByUserId: user });
    const transition = jest
      .spyOn(gitOperationRepository, 'transition')
      .mockResolvedValueOnce({ success: false, error: new IllegalGitOperationTransitionError('RUNNING', toState) });

    loop.start();
    try {
      await waitUntil(() => transition.mock.calls.length === 1);
    } finally {
      await loop.stop();
    }

    expect(transition.mock.calls[0]?.[1]).toBe(toState);
    expect(await auditLogRepository.findAll()).toEqual([]);
    expect(await gitOperationRepository.findById(enqueued.id)).toMatchObject({ state: 'RUNNING' });
  });

  it('leaves an operation to be picked up again when another worker took it over during the recovery', async () => {
    const handlerCalls: string[] = [];
    const recoverWorkingTree = jest.fn(async () => {
      throw new ClaimLostError();
    });
    const { loop, gitOperationRepository, auditLogRepository } = buildLoop({
      recoverWorkingTree,
      handlers: {
        PULL: async (op) => {
          handlerCalls.push(op.id.value);
          return { kind: 'succeeded' };
        },
      },
    });
    const enqueued = await gitOperationRepository.enqueue({ projectId, kind: 'PULL', triggeredByUserId: user });

    loop.start();
    try {
      await waitUntil(() => recoverWorkingTree.mock.calls.length > 0);
    } finally {
      await loop.stop();
    }

    expect(handlerCalls).toEqual([]);
    expect(await auditLogRepository.findAll()).toEqual([]);
    expect(await gitOperationRepository.findById(enqueued.id)).toMatchObject({ state: 'RUNNING' });
  });

  it('runs one loop however often it is started', async () => {
    const { loop, gitOperationRepository } = buildLoop({ pollIntervalMs: 60_000 });
    const claims = jest.spyOn(gitOperationRepository, 'claimNextQueued');

    loop.start();
    loop.start();
    try {
      await waitUntil(() => claims.mock.calls.length > 0);
      await new Promise((resolve) => setTimeout(resolve, 50));
    } finally {
      await loop.stop();
    }

    expect(claims).toHaveBeenCalledTimes(1);
  });
});
