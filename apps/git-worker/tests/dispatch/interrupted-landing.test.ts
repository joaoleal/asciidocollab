import {
  GitCommandFailedError,
  GitOperation,
  GitOperationId,
  LandingUnfinishedError,
  ProjectId,
  UserId,
  type DomainError,
  type GitReconcileAnomaly,
  type ResumeOperationInput,
  type Result,
} from '@asciidocollab/domain';
import { leaveUnfinished } from '../../src/dispatch/interrupted-landing.js';
import { createResumedActionHandler } from '../../src/dispatch/resumed-action-handler.js';

const MINUTE = 60_000;

/** An undo that has been running for a while. */
function runningFor(minutes: number): GitOperation {
  const since = new Date(Date.now() - minutes * MINUTE);
  return new GitOperation(
    GitOperationId.create('550e8400-e29b-41d4-a716-446655440003'),
    ProjectId.create('550e8400-e29b-41d4-a716-446655440002'),
    'UNDO_PULL',
    'RUNNING',
    UserId.create('550e8400-e29b-41d4-a716-446655440001'),
    null,
    0,
    since,
    null,
    since,
  );
}

type Resumed = Result<{ readonly anomalies: readonly GitReconcileAnomaly[] }, DomainError>;

/** Claims the operation once, with a use case that answers as told. */
async function pickUp(operation: GitOperation, answer: () => Promise<Resumed>) {
  const asked: ResumeOperationInput[] = [];
  const outcome = await createResumedActionHandler({
    resume: (input) => {
      asked.push(input);
      return answer();
    },
  })(operation);
  return { outcome, asked: asked[0] };
}

const unfinished = async (): Promise<Resumed> => ({ success: false, error: new LandingUnfinishedError() });

describe('picking up an operation whose changes have not reached the whole project', () => {
  it('insists on every change at first, and asks to be claimed again while some can not be delivered', async () => {
    const { outcome, asked } = await pickUp(runningFor(1), unfinished);

    expect(outcome).toEqual({ kind: 'unfinished' });
    expect(asked).toMatchObject({ settleForLess: false });
  });

  it('settles for what can be delivered after a while, and passes on what was left out', async () => {
    const anomalies: GitReconcileAnomaly[] = [{ path: 'stuck.adoc', kind: 'content_not_delivered', applied: false, message: 'left out' }];

    const { outcome, asked } = await pickUp(runningFor(6), async () => ({ success: true, value: { anomalies } }));

    expect(asked).toMatchObject({ settleForLess: true });
    expect(outcome).toMatchObject({ kind: 'succeeded', driftSummary: { droppedCount: 1 } });
  });

  it('counts from the first landing that stayed unfinished, not from the long fetch before it', async () => {
    const operation = runningFor(50);
    leaveUnfinished(operation);

    const { outcome, asked } = await pickUp(operation, unfinished);

    expect(asked).toMatchObject({ settleForLess: false });
    expect(outcome).toEqual({ kind: 'unfinished' });
    await pickUp(operation, async () => ({ success: true, value: { anomalies: [] } }));
  });

  it('gives the project back in the end, even when nothing works', async () => {
    const { outcome } = await pickUp(runningFor(16), unfinished);

    expect(outcome).toEqual({ kind: 'failed', errorCode: 'LANDING_NOT_FINISHED' });
  });

  it('tries again after an unexpected failure', async () => {
    const { outcome } = await pickUp(runningFor(1), async () => {
      throw new Error('the database is away');
    });

    expect(outcome).toEqual({ kind: 'unfinished' });
  });

  it('fails one that had not changed anything yet', async () => {
    const { outcome } = await pickUp(runningFor(1), async () => ({ success: false, error: new GitCommandFailedError('nothing was undone') }));

    expect(outcome).toEqual({ kind: 'failed', errorCode: 'ACTION_INTERRUPTED' });
  });
});
