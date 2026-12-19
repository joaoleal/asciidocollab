import { ProjectId, UserId } from '@asciidocollab/domain';
import type { GitOperation, GitOperationRepository } from '@asciidocollab/domain';
import { ClaimLostError, confirmClaim } from '../src/claim.js';
import { HeartbeatingGitOperationRepository } from '../src/heartbeating-git-operation-repository.js';
import { OperationsHeldHere } from '../src/operations-held-here.js';
import { InMemoryGitOperationRepository } from './helpers/in-memory-git-operation-repository.js';

const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440900');
const ACTOR_ID = UserId.create('550e8400-e29b-41d4-a716-446655440901');
const HEARTBEAT_INTERVAL_MS = 5000;
const STALE_AFTER_MS = 30_000;
const OPTIONS = { heartbeatIntervalMs: HEARTBEAT_INTERVAL_MS, confirmedForMs: STALE_AFTER_MS / 2 };

/** A PULL left AWAITING_CONFLICT, exactly as a conflicted pull leaves it for the user to resolve. */
async function seedAwaitingConflict(repository: GitOperationRepository): Promise<GitOperation> {
  await repository.enqueue({ projectId: PROJECT_ID, kind: 'PULL', triggeredByUserId: ACTOR_ID });
  const claimed = await repository.claimNextQueued(STALE_AFTER_MS);
  if (claimed === null) throw new Error('expected the pull to be claimed');
  const awaiting = await repository.transition(claimed.id, 'AWAITING_CONFLICT');
  if (!awaiting.success) throw new Error('expected the pull to await conflict resolution');
  return claimed;
}

describe('HeartbeatingGitOperationRepository', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('without it, a resolve that outlasts the stale threshold is reclaimed out from under itself', async () => {
    const repository = new InMemoryGitOperationRepository();
    const operation = await seedAwaitingConflict(repository);

    await repository.transition(operation.id, 'RUNNING');
    await jest.advanceTimersByTimeAsync(STALE_AFTER_MS * 2);

    const reclaimed = await repository.claimNextQueued(STALE_AFTER_MS);
    expect(reclaimed?.id.value).toBe(operation.id.value);
  });

  it('keeps an operation a synchronous use case resumed into RUNNING from being reclaimed while it works', async () => {
    const inner = new InMemoryGitOperationRepository();
    const operation = await seedAwaitingConflict(inner);
    const repository = new HeartbeatingGitOperationRepository(inner, OPTIONS);

    try {
      await repository.transition(operation.id, 'RUNNING');
      await jest.advanceTimersByTimeAsync(STALE_AFTER_MS * 4);

      expect(await inner.claimNextQueued(STALE_AFTER_MS)).toBeNull();
    } finally {
      repository.stopAll();
    }
  });

  it('stops heartbeating once the operation leaves RUNNING through it', async () => {
    const inner = new InMemoryGitOperationRepository();
    const operation = await seedAwaitingConflict(inner);
    const heartbeat = jest.spyOn(inner, 'heartbeat');
    const repository = new HeartbeatingGitOperationRepository(inner, OPTIONS);

    try {
      await repository.transition(operation.id, 'RUNNING');
      await jest.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS * 2);
      expect(heartbeat).toHaveBeenCalledTimes(2);

      await repository.transition(operation.id, 'AWAITING_CONFLICT');
      await jest.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS * 4);
      expect(heartbeat).toHaveBeenCalledTimes(2);
    } finally {
      repository.stopAll();
    }
  });

  it('stopAll ends the heartbeat of an operation a failed use case left RUNNING, so it becomes reclaimable', async () => {
    const inner = new InMemoryGitOperationRepository();
    const operation = await seedAwaitingConflict(inner);
    const repository = new HeartbeatingGitOperationRepository(inner, OPTIONS);

    await repository.transition(operation.id, 'RUNNING');
    repository.stopAll();
    await jest.advanceTimersByTimeAsync(STALE_AFTER_MS * 2);

    const reclaimed = await inner.claimNextQueued(STALE_AFTER_MS);
    expect(reclaimed?.id.value).toBe(operation.id.value);
  });

  it('starts nothing when the transition is refused', async () => {
    const inner = new InMemoryGitOperationRepository();
    await inner.enqueue({ projectId: PROJECT_ID, kind: 'PULL', triggeredByUserId: ACTOR_ID });
    const queued = await inner.findActiveOperation(PROJECT_ID);
    if (queued === null) throw new Error('expected a queued operation');
    const heartbeat = jest.spyOn(inner, 'heartbeat');
    const repository = new HeartbeatingGitOperationRepository(inner, OPTIONS);

    const refused = await repository.transition(queued.id, 'RUNNING');
    await jest.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS * 3);

    expect(refused.success).toBe(false);
    expect(heartbeat).not.toHaveBeenCalled();
  });

  it('stops a use case whose operation was taken over while this process was suspended', async () => {
    const inner = new InMemoryGitOperationRepository();
    const operation = await seedAwaitingConflict(inner);
    const repository = new HeartbeatingGitOperationRepository(inner, OPTIONS);
    const changed: string[] = [];

    const work = repository.run(async () => {
      await repository.transition(operation.id, 'RUNNING');
      await confirmClaim();
      changed.push('before');
      // The process is suspended: the clock goes on, its timers do not.
      jest.setSystemTime(Date.now() + STALE_AFTER_MS * 2);
      await inner.claimNextQueued(STALE_AFTER_MS);
      await confirmClaim();
      changed.push('after');
    });

    await expect(work).rejects.toBeInstanceOf(ClaimLostError);
    expect(changed).toEqual(['before']);
  });

  it('does not end the run of a worker that took the operation over', async () => {
    const inner = new InMemoryGitOperationRepository();
    const operation = await seedAwaitingConflict(inner);
    const repository = new HeartbeatingGitOperationRepository(inner, OPTIONS);
    await repository.transition(operation.id, 'RUNNING');
    jest.setSystemTime(Date.now() + STALE_AFTER_MS * 2);
    await inner.claimNextQueued(STALE_AFTER_MS);

    const refused = await repository.transition(operation.id, 'FAILED');

    expect(refused.success).toBe(false);
    expect(await inner.findById(operation.id)).toMatchObject({ state: 'RUNNING' });
    repository.stopAll();
  });

  it('goes on under the new claim when the run loop of this same process claims the operation again', async () => {
    const inner = new InMemoryGitOperationRepository();
    const operation = await seedAwaitingConflict(inner);
    const heldHere = new OperationsHeldHere();
    const repository = new HeartbeatingGitOperationRepository(inner, { ...OPTIONS, heldHere });
    const changed: string[] = [];

    const work = repository.run(async () => {
      await repository.transition(operation.id, 'RUNNING');
      // Suspended for longer than the stale threshold; only this worker identity resumes its operations,
      // so the claim comes from this very process.
      jest.setSystemTime(Date.now() + STALE_AFTER_MS * 2);
      const reclaimed = await inner.claimNextQueued(STALE_AFTER_MS);
      if (reclaimed === null) throw new Error('expected the stale operation to be claimed');
      expect(heldHere.handOver(reclaimed)).toBe(true);
      await confirmClaim();
      changed.push('after');
      return repository.transition(operation.id, 'SUCCEEDED');
    });

    const ended = await work;
    expect(changed).toEqual(['after']);
    expect(ended.success).toBe(true);
    expect(await inner.findById(operation.id)).toMatchObject({ state: 'SUCCEEDED' });
  });

  it('heartbeats under the claim it was handed', async () => {
    const inner = new InMemoryGitOperationRepository();
    const operation = await seedAwaitingConflict(inner);
    const heldHere = new OperationsHeldHere();
    const repository = new HeartbeatingGitOperationRepository(inner, { ...OPTIONS, heldHere });
    const heartbeat = jest.spyOn(inner, 'heartbeat');
    try {
      await repository.transition(operation.id, 'RUNNING');
      jest.setSystemTime(Date.now() + STALE_AFTER_MS * 2);
      const reclaimed = await inner.claimNextQueued(STALE_AFTER_MS);
      if (reclaimed === null) throw new Error('expected the stale operation to be claimed');
      heldHere.handOver(reclaimed);

      await jest.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS);

      expect(heartbeat).toHaveBeenLastCalledWith(operation.id, reclaimed.claimId);
      await expect(heartbeat.mock.results.at(-1)?.value).resolves.toBe(true);
    } finally {
      repository.stopAll();
    }
  });

  it('tells the run loop once an operation no longer runs here', async () => {
    const inner = new InMemoryGitOperationRepository();
    const operation = await seedAwaitingConflict(inner);
    const heldHere = new OperationsHeldHere();
    const repository = new HeartbeatingGitOperationRepository(inner, { ...OPTIONS, heldHere });
    await repository.transition(operation.id, 'RUNNING');
    const running = await inner.findById(operation.id);
    if (running === null) throw new Error('expected the operation');

    await repository.transition(operation.id, 'AWAITING_CONFLICT');
    expect(heldHere.handOver(running)).toBe(false);

    await repository.transition(operation.id, 'RUNNING');
    repository.stopAll();
    expect(heldHere.handOver(running)).toBe(false);
  });

  it('keeps an operation that it began itself', async () => {
    const inner = new InMemoryGitOperationRepository();
    const repository = new HeartbeatingGitOperationRepository(inner, OPTIONS);
    try {
      await repository.begin({ projectId: PROJECT_ID, kind: 'DISCARD', triggeredByUserId: ACTOR_ID });
      await jest.advanceTimersByTimeAsync(STALE_AFTER_MS * 4);
      expect(await inner.claimNextQueued(STALE_AFTER_MS)).toBeNull();
    } finally {
      repository.stopAll();
    }
  });
});
