import {
  GitOperation,
  GitOperationId,
  GitProvider,
  GitRepository,
  GitRepositoryId,
  PermissionDeniedError,
  ProjectId,
  ProjectNotFoundError,
  UserId,
  type DomainError,
  type Result,
} from '@asciidocollab/domain';
import {
  createSettleWebhook,
  withWebhookSettled,
  withWebhookSettledAfterOperation,
} from '../../src/webhooks/webhook-on-connection.js';

const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440000');
const REPOSITORY = new GitRepository(
  GitRepositoryId.create('550e8400-e29b-41d4-a716-446655440099'),
  PROJECT_ID,
  GitProvider.create('gitlab'),
  'https://gitlab.com/group/project.git',
  PROJECT_ID.value,
);
const IMPORT_OPERATION = new GitOperation(
  GitOperationId.create('550e8400-e29b-41d4-a716-446655440040'),
  PROJECT_ID,
  'IMPORT',
  'RUNNING',
  UserId.create('550e8400-e29b-41d4-a716-446655440001'),
  null,
);

/** Builds the step over one connected repository, recording reconciles and logged failures. */
function build(reconcile: () => Promise<void> = async () => {}, repository: GitRepository | null = REPOSITORY) {
  const reconciled: string[] = [];
  const errors: string[] = [];
  const settle = createSettleWebhook({
    gitRepositoryRepository: { findByProjectId: async () => repository },
    reconciler: {
      async reconcile(target) {
        reconciled.push(target.projectId.value);
        await reconcile();
      },
    },
    logger: { error: (_context, message) => errors.push(message) },
    maxWaitMs: 20,
  });
  return { settle, reconciled, errors };
}

describe('createSettleWebhook', () => {
  it('reconciles the newly connected repository', async () => {
    const { settle, reconciled, errors } = build();
    await settle(PROJECT_ID);
    expect(reconciled).toEqual([PROJECT_ID.value]);
    expect(errors).toEqual([]);
  });

  it('does nothing when the link is gone again', async () => {
    const { settle, reconciled } = build(undefined, null);
    await settle(PROJECT_ID);
    expect(reconciled).toEqual([]);
  });

  it('logs an unexpected failure without failing the connection', async () => {
    const { settle, errors } = build(() => Promise.reject(new Error('database unreachable')));
    await expect(settle(PROJECT_ID)).resolves.toBeUndefined();
    expect(errors).toHaveLength(1);
  });

  it('is quiet when the project is deleted meanwhile', async () => {
    const { settle, errors } = build(() => Promise.reject(new ProjectNotFoundError(PROJECT_ID.value)));
    await settle(PROJECT_ID);
    expect(errors).toEqual([]);
  });

  it('does not hold the connection up for a provider that never answers', async () => {
    const { settle, reconciled } = build(() => new Promise(() => {}));
    await settle(PROJECT_ID);
    expect(reconciled).toEqual([PROJECT_ID.value]);
  });
});

describe('settling after a connection', () => {
  it('settles after an op fn that succeeded, and hands its result on', async () => {
    const { settle, reconciled } = build();
    const result = await withWebhookSettled(async () => ({ success: true, value: 'connected' }), settle)({ projectId: PROJECT_ID.value });
    expect(result).toEqual({ success: true, value: 'connected' });
    expect(reconciled).toEqual([PROJECT_ID.value]);
  });

  it('leaves the webhook alone when the op fn failed', async () => {
    const { settle, reconciled } = build();
    const failed: Result<string, DomainError> = { success: false, error: new PermissionDeniedError('denied') };
    expect(await withWebhookSettled(async () => failed, settle)({ projectId: PROJECT_ID.value })).toBe(failed);
    expect(reconciled).toEqual([]);
  });

  it('settles after a queued operation that succeeded, but not after one that failed', async () => {
    const { settle, reconciled } = build();
    const failed = withWebhookSettledAfterOperation(async () => ({ kind: 'failed', errorCode: 'CLONE_FAILED' }), settle);
    expect(await failed(IMPORT_OPERATION)).toEqual({ kind: 'failed', errorCode: 'CLONE_FAILED' });
    expect(reconciled).toEqual([]);

    const succeeded = withWebhookSettledAfterOperation(async () => ({ kind: 'succeeded' }), settle);
    expect(await succeeded(IMPORT_OPERATION)).toEqual({ kind: 'succeeded' });
    expect(reconciled).toEqual([PROJECT_ID.value]);
  });
});
