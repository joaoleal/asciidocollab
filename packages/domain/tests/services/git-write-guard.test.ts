import { GitOperationInProgressError, GitWriteGuard, ProjectId, UserId } from '../../src';
import type { GitOperationKind } from '../../src';
import { InMemoryGitOperationRepository } from '../ports/git/in-memory-git-operation-repository';
import { InMemoryProjectContentWrites } from '../ports/git/in-memory-project-content-writes';

const PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440011');
const USER = UserId.create('550e8400-e29b-41d4-a716-446655440001');

function setUp(): { guard: GitWriteGuard; writes: InMemoryProjectContentWrites; operations: InMemoryGitOperationRepository } {
  const writes = new InMemoryProjectContentWrites();
  const operations = new InMemoryGitOperationRepository();
  return { guard: new GitWriteGuard(writes, operations), writes, operations };
}

/** A write that fails part-way. */
async function failing(): Promise<never> {
  throw new Error('disk full');
}

describe('GitWriteGuard', () => {
  it('runs the work while holding the write announcement for all of it', async () => {
    const { guard, writes } = setUp();
    let heldDuringWork = 0;
    const result = await guard.during(PROJECT, async () => {
      await Promise.resolve();
      heldDuringWork = writes.inFlight(PROJECT);
      return 'written';
    });
    expect(result).toEqual({ success: true, value: 'written' });
    expect(heldDuringWork).toBe(1);
    expect(writes.inFlight(PROJECT)).toBe(0);
  });

  it.each<GitOperationKind>(['IMPORT', 'PULL', 'BRANCH_SWITCH', 'DISCARD', 'UNDO_PULL'])(
    'refuses without running the work while a %s holds the project',
    async (kind) => {
      const { guard, operations, writes } = setUp();
      await operations.enqueue({ projectId: PROJECT, kind, triggeredByUserId: USER });
      const work = jest.fn(async () => 'written');
      const result = await guard.during(PROJECT, work);
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBeInstanceOf(GitOperationInProgressError);
      expect(work).not.toHaveBeenCalled();
      expect(writes.inFlight(PROJECT)).toBe(0);
    },
  );

  it('lets the work run while an operation that changes no files is active', async () => {
    const { guard, operations } = setUp();
    await operations.enqueue({ projectId: PROJECT, kind: 'PUSH', triggeredByUserId: USER });
    expect(await guard.during(PROJECT, async () => 1)).toEqual({ success: true, value: 1 });
  });

  it('releases the announcement when the work fails', async () => {
    const { guard, writes } = setUp();
    await expect(guard.during(PROJECT, failing)).rejects.toThrow('disk full');
    expect(writes.inFlight(PROJECT)).toBe(0);
  });
});
