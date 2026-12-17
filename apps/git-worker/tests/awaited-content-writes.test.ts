import { GitOperation, GitOperationId, ProjectId, UserId, type ProjectContentWrites } from '@asciidocollab/domain';
import { afterContentWrites, flushingAfterContentWrites } from '../src/awaited-content-writes.js';

const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440002');

/** Writes of other processes that are over, or last longer than anyone waits. */
function writesOfOthers(areOver: boolean, steps: string[]): ProjectContentWrites {
  return {
    during: (_projectId, write) => write(),
    areFinished: async () => {
      steps.push('waited');
      return areOver;
    },
  };
}

function pull(): GitOperation {
  return new GitOperation(
    GitOperationId.create('550e8400-e29b-41d4-a716-446655440003'),
    PROJECT_ID,
    'PULL',
    'RUNNING',
    UserId.create('550e8400-e29b-41d4-a716-446655440001'),
  );
}

describe('a queued operation', () => {
  it('begins once the writes of other processes are over', async () => {
    const steps: string[] = [];
    const handler = afterContentWrites(writesOfOthers(true, steps), async () => {
      steps.push('ran');
      return { kind: 'succeeded' };
    });

    expect(await handler(pull())).toEqual({ kind: 'succeeded' });
    expect(steps).toEqual(['waited', 'ran']);
  });

  it('is left to be claimed again, untouched, while something is still being written', async () => {
    const steps: string[] = [];
    const handler = afterContentWrites(writesOfOthers(false, steps), async () => {
      steps.push('ran');
      return { kind: 'succeeded' };
    });

    expect(await handler(pull())).toEqual({ kind: 'unfinished' });
    expect(steps).toEqual(['waited']);
  });
});

describe('landing pending edits for an action somebody waits for', () => {
  it.each([
    [true, ['waited', 'flushed']],
    [false, ['waited']],
  ])('counts the writes of other processes among them (over: %s)', async (areOver, expected) => {
    const steps: string[] = [];
    const flusher = flushingAfterContentWrites(writesOfOthers(areOver, steps), {
      flushPendingWritebacks: async () => {
        steps.push('flushed');
        return { success: true, value: undefined };
      },
    });

    const flushed = await flusher.flushPendingWritebacks(PROJECT_ID, { forRunningGitAction: true });

    expect(flushed.success).toBe(areOver);
    expect(steps).toEqual(expected);
  });
});
