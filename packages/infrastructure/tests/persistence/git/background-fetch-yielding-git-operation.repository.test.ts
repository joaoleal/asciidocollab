import {
  GitConflict,
  GitConflictId,
  GitOperation,
  GitOperationId,
  GitOperationInProgressError,
  ProjectId,
  UserId,
  type EnqueueGitOperationInput,
  type GitOperationKind,
  type GitOperationState,
  type Result,
} from '@asciidocollab/domain';
import {
  BackgroundFetchYieldingGitOperationRepository,
  type WithdrawableFetchRepository,
} from '../../../src/persistence/git/background-fetch-yielding-git-operation.repository';

const PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440301');
const USER = UserId.create('550e8400-e29b-41d4-a716-446655440302');
const OPERATION_ID = GitOperationId.create('550e8400-e29b-41d4-a716-446655440303');
const CONFLICT_ID = GitConflictId.create('550e8400-e29b-41d4-a716-446655440304');

function operation(kind: GitOperationKind, state: GitOperationState = 'RUNNING'): GitOperation {
  return new GitOperation(OPERATION_ID, PROJECT, kind, state, USER);
}

/**
 * A single-slot stand-in for the real repository: one active operation per project, which a test
 * finishes after a number of reads to model a background `FETCH` completing while the caller waits.
 * Every delegated call is recorded so pass-through can be asserted.
 */
class SingleSlotRepository implements WithdrawableFetchRepository {
  active: GitOperation | null = null;
  /** After this many `findActiveOperation` reads the active operation finishes (Infinity: never). */
  finishAfterReads = Number.POSITIVE_INFINITY;
  /**
   * Models the project's guard lease being held with no active row visible yet: the background
   * refresher's own `enqueue` holds the lease across its insert, so for that instant a caller is
   * refused while `findActiveOperation` still reads null. The insert lands (the `FETCH` becomes the
   * active operation) on the next read.
   */
  fetchInsertInFlight = false;
  /** How many more guard/enqueue attempts the lease refuses with no row ever appearing (another short guard). */
  leaseHeldAttempts = 0;
  /** The same, starting only once the active operation finishes: its worker still holds the lease. */
  leaseHeldAttemptsAfterFinish = 0;
  /** A worker claims the queued refresh in the instant before it can be withdrawn. */
  startedBeforeWithdrawal = false;
  readonly calls: string[] = [];
  private reads = 0;

  private slotBusy(): boolean {
    if (this.leaseHeldAttempts > 0) {
      this.leaseHeldAttempts -= 1;
      return true;
    }
    return this.fetchInsertInFlight || this.active !== null;
  }

  async enqueue(input: EnqueueGitOperationInput): Promise<GitOperation> {
    this.calls.push(`enqueue:${input.kind}`);
    if (this.slotBusy()) throw new GitOperationInProgressError();
    this.active = operation(input.kind, 'QUEUED');
    return this.active;
  }

  async withGuard<T>(_projectId: ProjectId, action: () => Promise<T>): Promise<Result<T, GitOperationInProgressError>> {
    this.calls.push('withGuard');
    if (this.slotBusy()) return { success: false, error: new GitOperationInProgressError() };
    return { success: true, value: await action() };
  }

  /** Never asked here: the yielding wrapper only forwards it. */
  async isGuardedByWorkerFor(): Promise<boolean> {
    return false;
  }

  async findActiveOperation(): Promise<GitOperation | null> {
    this.reads += 1;
    if (this.fetchInsertInFlight) {
      // The refresher's insert has not committed yet: nothing is visible on this read.
      this.fetchInsertInFlight = false;
      this.active = operation('FETCH', 'QUEUED');
      return null;
    }
    if (this.active !== null && this.reads > this.finishAfterReads) {
      this.active = null;
      this.leaseHeldAttempts = this.leaseHeldAttemptsAfterFinish;
    }
    return this.active;
  }

  async withdrawQueuedFetch(): Promise<boolean> {
    this.calls.push('withdrawQueuedFetch');
    if (this.startedBeforeWithdrawal && this.active !== null) this.active = operation('FETCH', 'RUNNING');
    if (this.active?.kind !== 'FETCH' || this.active.state !== 'QUEUED') return false;
    this.active = null;
    return true;
  }

  async claimNextQueued(): Promise<GitOperation | null> {
    this.calls.push('claimNextQueued');
    return null;
  }
  async heartbeat(): Promise<boolean> {
    this.calls.push('heartbeat');
    return true;
  }
  async begin(input: EnqueueGitOperationInput): Promise<GitOperation> {
    this.calls.push('begin');
    return operation(input.kind);
  }
  async transition(): Promise<Result<GitOperation, never>> {
    this.calls.push('transition');
    return { success: true, value: operation('PULL', 'SUCCEEDED') };
  }
  async findById(): Promise<GitOperation | null> {
    this.calls.push('findById');
    return null;
  }
  async findMostRecentByKind(): Promise<GitOperation | null> {
    this.calls.push('findMostRecentByKind');
    return null;
  }
  async findMostRecentByKinds(): Promise<GitOperation | null> {
    this.calls.push('findMostRecentByKinds');
    return null;
  }
  async findRecentByKinds(): Promise<GitOperation[]> {
    this.calls.push('findRecentByKinds');
    return [];
  }
  async createConflict(): Promise<GitConflict> {
    this.calls.push('createConflict');
    return new GitConflict(CONFLICT_ID, OPERATION_ID, 'a.adoc', false);
  }
  async listConflicts(): Promise<GitConflict[]> {
    this.calls.push('listConflicts');
    return [];
  }
  async getConflict(): Promise<GitConflict | null> {
    this.calls.push('getConflict');
    return null;
  }
  async clearConflicts(): Promise<void> {
    this.calls.push('clearConflicts');
  }
  async resolveConflict(): Promise<Result<GitConflict, never>> {
    this.calls.push('resolveConflict');
    return { success: true, value: new GitConflict(CONFLICT_ID, OPERATION_ID, 'a.adoc', false) };
  }
}

/** Builds the decorator over `inner` with a virtual clock that each `sleep` advances. */
function yielding(inner: SingleSlotRepository, maxWaitMs = 1000) {
  let clock = 0;
  const sleeps: number[] = [];
  const repository = new BackgroundFetchYieldingGitOperationRepository(inner, {
    maxWaitMs,
    pollMs: 100,
    now: () => clock,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
  });
  return { repository, sleeps };
}

describe('BackgroundFetchYieldingGitOperationRepository', () => {
  describe('enqueue', () => {
    it("waits for a background refresh to finish, then queues the member's operation", async () => {
      const inner = new SingleSlotRepository();
      inner.active = operation('FETCH');
      inner.finishAfterReads = 3;
      const { repository, sleeps } = yielding(inner);

      const queued = await repository.enqueue({ projectId: PROJECT, kind: 'PULL', triggeredByUserId: USER });

      expect(queued.kind).toBe('PULL');
      expect(sleeps.length).toBeGreaterThan(0);
    });

    it('refuses at once when another member’s operation holds the slot', async () => {
      const inner = new SingleSlotRepository();
      inner.active = operation('PUSH');
      const { repository, sleeps } = yielding(inner);

      await expect(
        repository.enqueue({ projectId: PROJECT, kind: 'PULL', triggeredByUserId: USER }),
      ).rejects.toBeInstanceOf(GitOperationInProgressError);
      expect(sleeps).toEqual([]);
    });

    it('gives up and refuses as before once the refresh outlasts the wait', async () => {
      const inner = new SingleSlotRepository();
      inner.active = operation('FETCH');
      const { repository, sleeps } = yielding(inner, 500);

      await expect(
        repository.enqueue({ projectId: PROJECT, kind: 'PUSH', triggeredByUserId: USER }),
      ).rejects.toBeInstanceOf(GitOperationInProgressError);
      expect(sleeps.reduce((total, ms) => total + ms, 0)).toBe(500);
    });

    it('waits out a refresh whose insert is still in flight when the enqueue is refused', async () => {
      const inner = new SingleSlotRepository();
      inner.fetchInsertInFlight = true;
      inner.finishAfterReads = 3;
      const { repository } = yielding(inner);

      const queued = await repository.enqueue({ projectId: PROJECT, kind: 'PULL', triggeredByUserId: USER });

      expect(queued.kind).toBe('PULL');
    });

    it('still waits out a briefly held lease after a refresh that took longer than that grace', async () => {
      const inner = new SingleSlotRepository();
      inner.active = operation('FETCH');
      inner.finishAfterReads = 40;
      inner.leaseHeldAttemptsAfterFinish = 3;
      const { repository } = yielding(inner, 15_000);

      const queued = await repository.enqueue({ projectId: PROJECT, kind: 'BRANCH_SWITCH', triggeredByUserId: USER });

      expect(queued.kind).toBe('BRANCH_SWITCH');
    });

    it('refuses once a lease with nothing visible outlasts its grace, also after a long refresh', async () => {
      const inner = new SingleSlotRepository();
      inner.active = operation('FETCH');
      inner.finishAfterReads = 40;
      inner.leaseHeldAttemptsAfterFinish = Number.POSITIVE_INFINITY;
      const { repository, sleeps } = yielding(inner, 15_000);

      await expect(
        repository.enqueue({ projectId: PROJECT, kind: 'BRANCH_SWITCH', triggeredByUserId: USER }),
      ).rejects.toBeInstanceOf(GitOperationInProgressError);
      expect(sleeps.reduce((total, ms) => total + ms, 0)).toBe(6000);
    });

    it('never makes a refresh wait for another refresh', async () => {
      const inner = new SingleSlotRepository();
      inner.active = operation('FETCH');
      const { repository, sleeps } = yielding(inner);

      await expect(
        repository.enqueue({ projectId: PROJECT, kind: 'FETCH', triggeredByUserId: USER }),
      ).rejects.toBeInstanceOf(GitOperationInProgressError);
      expect(sleeps).toEqual([]);
    });

    it('passes any other failure straight through', async () => {
      const inner = new SingleSlotRepository();
      inner.enqueue = async () => {
        throw new Error('database down');
      };
      const { repository } = yielding(inner);

      await expect(
        repository.enqueue({ projectId: PROJECT, kind: 'PULL', triggeredByUserId: USER }),
      ).rejects.toThrow('database down');
    });
  });

  describe('withGuard', () => {
    it("waits for a background refresh to finish, then runs the member's action", async () => {
      const inner = new SingleSlotRepository();
      inner.active = operation('FETCH', 'QUEUED');
      inner.finishAfterReads = 2;
      const { repository } = yielding(inner);

      const result = await repository.withGuard(PROJECT, async () => 'committed', { purpose: 'COMMIT' });

      expect(result).toEqual({ success: true, value: 'committed' });
    });

    it("withdraws a refresh no worker gets round to, instead of waiting behind another project's import", async () => {
      const inner = new SingleSlotRepository();
      inner.active = operation('FETCH', 'QUEUED');
      const { repository, sleeps } = yielding(inner, 15_000);

      const result = await repository.withGuard(PROJECT, async () => 'committed', { purpose: 'COMMIT' });

      expect(result).toEqual({ success: true, value: 'committed' });
      expect(sleeps.reduce((total, ms) => total + ms, 0)).toBe(2000);
      expect(inner.calls.filter((call) => call === 'withdrawQueuedFetch')).toHaveLength(1);
    });

    it('keeps waiting for a refresh that a worker started just before it could be withdrawn', async () => {
      const inner = new SingleSlotRepository();
      inner.active = operation('FETCH', 'QUEUED');
      inner.startedBeforeWithdrawal = true;
      inner.finishAfterReads = 25;
      const { repository } = yielding(inner, 15_000);

      expect(await repository.withGuard(PROJECT, async () => 'committed', { purpose: 'COMMIT' })).toEqual({ success: true, value: 'committed' });
      expect(inner.calls.filter((call) => call === 'withdrawQueuedFetch')).toHaveLength(1);
    });

    it('never withdraws a refresh that is already running', async () => {
      const inner = new SingleSlotRepository();
      inner.active = operation('FETCH', 'RUNNING');
      const { repository } = yielding(inner, 5000);

      const result = await repository.withGuard(PROJECT, async () => 'committed', { purpose: 'COMMIT' });
      expect(result.success).toBe(false);
      expect(inner.calls).not.toContain('withdrawQueuedFetch');
    });

    it('refuses at once when a conflict is awaiting resolution', async () => {
      const inner = new SingleSlotRepository();
      inner.active = operation('PULL', 'AWAITING_CONFLICT');
      const { repository, sleeps } = yielding(inner);
      const action = jest.fn(async () => 'committed');

      const result = await repository.withGuard(PROJECT, action, { purpose: 'COMMIT' });

      expect(result.success).toBe(false);
      expect(action).not.toHaveBeenCalled();
      expect(sleeps).toEqual([]);
    });

    it('refuses once the refresh outlasts the wait, without ever running the action', async () => {
      const inner = new SingleSlotRepository();
      inner.active = operation('FETCH');
      const { repository } = yielding(inner, 300);
      const action = jest.fn(async () => 'committed');

      const result = await repository.withGuard(PROJECT, action, { purpose: 'COMMIT' });

      expect(result.success).toBe(false);
      expect(action).not.toHaveBeenCalled();
    });

    it('waits out a refresh whose insert is still in flight when the guard is refused', async () => {
      const inner = new SingleSlotRepository();
      inner.fetchInsertInFlight = true;
      inner.finishAfterReads = 3;
      const { repository } = yielding(inner);
      const action = jest.fn(async () => 'committed');

      const result = await repository.withGuard(PROJECT, action, { purpose: 'COMMIT' });

      expect(result).toEqual({ success: true, value: 'committed' });
      expect(action).toHaveBeenCalledTimes(1);
    });

    it('runs once a briefly held lease is released, though no operation was ever visible', async () => {
      const inner = new SingleSlotRepository();
      inner.leaseHeldAttempts = 2;
      const { repository } = yielding(inner);

      expect(await repository.withGuard(PROJECT, async () => 'committed', { purpose: 'COMMIT' })).toEqual({ success: true, value: 'committed' });
    });

    it('refuses after a short grace, not the whole wait, when the lease stays held with nothing visible', async () => {
      const inner = new SingleSlotRepository();
      inner.leaseHeldAttempts = Number.POSITIVE_INFINITY;
      const { repository, sleeps } = yielding(inner, 10_000);
      const action = jest.fn(async () => 'committed');

      const result = await repository.withGuard(PROJECT, action, { purpose: 'COMMIT' });

      expect(result.success).toBe(false);
      expect(action).not.toHaveBeenCalled();
      const waited = sleeps.reduce((total, ms) => total + ms, 0);
      expect(waited).toBeGreaterThan(0);
      expect(waited).toBeLessThan(10_000);
    });

    it('runs straight away when the project is free', async () => {
      const inner = new SingleSlotRepository();
      const { repository, sleeps } = yielding(inner);

      expect(await repository.withGuard(PROJECT, async () => 1, { purpose: 'COMMIT' })).toEqual({ success: true, value: 1 });
      expect(sleeps).toEqual([]);
    });
  });

  it('uses real timers by default', async () => {
    const inner = new SingleSlotRepository();
    inner.active = operation('FETCH');
    inner.finishAfterReads = 2;
    const repository = new BackgroundFetchYieldingGitOperationRepository(inner, { pollMs: 1 });

    const result = await repository.withGuard(PROJECT, async () => 'done', { purpose: 'COMMIT' });

    expect(result).toEqual({ success: true, value: 'done' });
  });

  it('delegates every other call unchanged', async () => {
    const inner = new SingleSlotRepository();
    const repository = new BackgroundFetchYieldingGitOperationRepository(inner);

    await repository.claimNextQueued(1000);
    expect(await repository.heartbeat(OPERATION_ID)).toBe(true);
    await repository.begin({ projectId: PROJECT, kind: 'DISCARD', triggeredByUserId: USER });
    await repository.transition(OPERATION_ID, 'SUCCEEDED');
    await repository.findById(OPERATION_ID);
    await repository.findMostRecentByKind(PROJECT, 'PULL');
    await repository.findMostRecentByKinds(PROJECT, ['PULL']);
    await repository.findRecentByKinds(PROJECT, ['PULL'], 3);
    await repository.createConflict({ operationId: OPERATION_ID, path: 'a.adoc', isBinary: false });
    await repository.listConflicts(OPERATION_ID);
    await repository.getConflict(CONFLICT_ID);
    await repository.clearConflicts(OPERATION_ID);
    await repository.resolveConflict(OPERATION_ID, 'a.adoc', 'ours');
    expect(await repository.findActiveOperation(PROJECT)).toBeNull();

    expect(inner.calls).toEqual([
      'claimNextQueued',
      'heartbeat',
      'begin',
      'transition',
      'findById',
      'findMostRecentByKind',
      'findMostRecentByKinds',
      'findRecentByKinds',
      'createConflict',
      'listConflicts',
      'getConflict',
      'clearConflicts',
      'resolveConflict',
    ]);
  });
});
