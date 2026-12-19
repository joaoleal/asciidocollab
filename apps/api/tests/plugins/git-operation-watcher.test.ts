import Fastify from 'fastify';
import {
  GitOperation,
  GitOperationId,
  ProjectId,
  UserId,
  type GitGuardPurpose,
  type GitOperationKind,
  type GitOperationState,
} from '@asciidocollab/domain';
import { fileTreeEventBusPlugin } from '../../src/plugins/file-tree-event-bus';
import {
  gitOperationWatcherPlugin,
  WATCH_CONNECT_GIVE_UP_AFTER_MS,
  WATCH_INTERVAL_MS,
  WATCH_SLOW_AFTER_MS,
  WATCH_SLOW_INTERVAL_MS,
} from '../../src/plugins/git-operation-watcher';
import { decorateApp } from '../helpers/decorate-app';

const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440002');
const OPERATION_ID = GitOperationId.create('550e8400-e29b-41d4-a716-446655440040');
const ACTOR_ID = UserId.create('550e8400-e29b-41d4-a716-446655440001');

/** The watched operation's row, in the given state. */
function operationIn(state: GitOperationState, kind: GitOperationKind = 'PULL'): GitOperation {
  return new GitOperation(OPERATION_ID, PROJECT_ID, kind, state, ACTOR_ID, null);
}

/** Builds a server whose operation row each test changes, and counts the events its clients receive. */
async function build() {
  const findById = jest.fn<Promise<GitOperation | null>, [GitOperationId]>().mockResolvedValue(operationIn('RUNNING'));
  const findActiveOperation = jest.fn<Promise<GitOperation | null>, [ProjectId]>().mockResolvedValue(null);
  const isGuardedByWorkerFor = jest.fn<Promise<boolean>, [ProjectId, GitGuardPurpose]>().mockResolvedValue(true);
  const app = Fastify();
  decorateApp(app, 'repos', { gitOperation: { findById, findActiveOperation, isGuardedByWorkerFor } });
  await app.register(fileTreeEventBusPlugin);
  await app.register(gitOperationWatcherPlugin);
  await app.ready();
  const received: string[] = [];
  app.fileTreeEventBus.subscribe(PROJECT_ID.value, (event) => received.push(event.type));
  return { app, findById, findActiveOperation, isGuardedByWorkerFor, received };
}

describe('git operation watcher', () => {
  beforeEach(() => jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] }));
  afterEach(() => jest.useRealTimers());

  it.each<GitOperationState>(['SUCCEEDED', 'FAILED', 'AWAITING_CONFLICT'])(
    'announces a whole-tree change once when the operation ends up %s',
    async (state) => {
      const { app, findById, received } = await build();
      app.gitOperationWatcher.watch(operationIn('QUEUED'));
      await jest.advanceTimersByTimeAsync(WATCH_INTERVAL_MS * 3);
      expect(received).toEqual([]);

      findById.mockResolvedValue(operationIn(state));
      await jest.advanceTimersByTimeAsync(WATCH_INTERVAL_MS * 5);

      expect(received).toEqual(['tree-changed']);
      expect(findById).toHaveBeenCalledTimes(4);
      await app.close();
    },
  );

  it.each<GitOperationKind>(['FETCH', 'PUSH', 'INITIALIZE', 'IMPORT'])('does not watch a %s, which changes no project file anyone has open', async (kind) => {
    const { app, findById } = await build();
    app.gitOperationWatcher.watch(operationIn('QUEUED', kind));
    await jest.advanceTimersByTimeAsync(WATCH_INTERVAL_MS * 2);
    expect(findById).not.toHaveBeenCalled();
    await app.close();
  });

  it.each<GitOperationKind>(['DISCARD', 'UNDO_PULL'])('announces the end of a %s the worker had to finish', async (kind) => {
    const { app, findById, findActiveOperation, received } = await build();
    findActiveOperation.mockResolvedValue(operationIn('RUNNING', kind));
    await app.gitOperationWatcher.watchActive(PROJECT_ID);
    findById.mockResolvedValue(operationIn('SUCCEEDED', kind));
    await jest.advanceTimersByTimeAsync(WATCH_INTERVAL_MS * 2);
    expect(received).toEqual(['tree-changed']);
    await app.close();
  });

  it('picks up an operation already running when a client connects, without watching it twice', async () => {
    const { app, findById, findActiveOperation, received } = await build();
    findActiveOperation.mockResolvedValue(operationIn('RUNNING', 'BRANCH_SWITCH'));
    await app.gitOperationWatcher.watchActive(PROJECT_ID);
    await app.gitOperationWatcher.watchActive(PROJECT_ID);

    findById.mockResolvedValue(operationIn('SUCCEEDED', 'BRANCH_SWITCH'));
    await jest.advanceTimersByTimeAsync(WATCH_INTERVAL_MS * 2);

    expect(received).toEqual(['tree-changed']);
    expect(findById).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it('leaves a paused operation alone: completing or undoing it announces itself', async () => {
    const { app, findById, findActiveOperation } = await build();
    findActiveOperation.mockResolvedValue(operationIn('AWAITING_CONFLICT'));
    await app.gitOperationWatcher.watchActive(PROJECT_ID);
    await jest.advanceTimersByTimeAsync(WATCH_INTERVAL_MS * 2);
    expect(findById).not.toHaveBeenCalled();
    await app.close();
  });

  it('keeps trying when the row cannot be read, and never rejects', async () => {
    const { app, findById, findActiveOperation, received } = await build();
    const warn = jest.spyOn(app.log, 'warn');
    findActiveOperation.mockRejectedValueOnce(new Error('database unreachable'));
    await expect(app.gitOperationWatcher.watchActive(PROJECT_ID)).resolves.toBeUndefined();

    findById.mockRejectedValueOnce(new Error('database unreachable')).mockResolvedValue(operationIn('SUCCEEDED'));
    app.gitOperationWatcher.watch(operationIn('QUEUED'));
    await jest.advanceTimersByTimeAsync(WATCH_INTERVAL_MS * 2);

    expect(received).toEqual(['tree-changed']);
    expect(warn).toHaveBeenCalledTimes(2);
    await app.close();
  });

  it('stops quietly when the project and its operation were deleted', async () => {
    const { app, findById, received } = await build();
    findById.mockResolvedValue(null);
    app.gitOperationWatcher.watch(operationIn('QUEUED'));
    await jest.advanceTimersByTimeAsync(WATCH_INTERVAL_MS * 5);
    expect(findById).toHaveBeenCalledTimes(1);
    expect(received).toEqual([]);
    await app.close();
  });

  it('reads a long-running operation less often, and not at all once the server closed', async () => {
    const { app, findById } = await build();
    app.gitOperationWatcher.watch(operationIn('QUEUED'));
    await jest.advanceTimersByTimeAsync(WATCH_SLOW_AFTER_MS + WATCH_INTERVAL_MS);
    findById.mockClear();
    await jest.advanceTimersByTimeAsync(WATCH_SLOW_INTERVAL_MS * 3);
    expect(findById).toHaveBeenCalledTimes(3);

    await app.close();
    findById.mockClear();
    await jest.advanceTimersByTimeAsync(WATCH_SLOW_INTERVAL_MS * 3);
    expect(findById).not.toHaveBeenCalled();
  });

  it('announces a new repository state once the worker that is connecting the project lets go of it', async () => {
    const { app, isGuardedByWorkerFor, received } = await build();
    app.gitOperationWatcher.watchConnect(PROJECT_ID);
    app.gitOperationWatcher.watchConnect(PROJECT_ID);
    await jest.advanceTimersByTimeAsync(WATCH_INTERVAL_MS * 3);
    expect(received).toEqual([]);
    expect(isGuardedByWorkerFor).toHaveBeenCalledTimes(3);

    isGuardedByWorkerFor.mockResolvedValue(false);
    await jest.advanceTimersByTimeAsync(WATCH_INTERVAL_MS * 5);

    expect(received).toEqual(['git-state-changed']);
    expect(isGuardedByWorkerFor).toHaveBeenCalledTimes(4);
    expect(isGuardedByWorkerFor).toHaveBeenCalledWith(expect.objectContaining({ value: PROJECT_ID.value }), 'CONNECT');
    await app.close();
  });

  it('keeps watching a connect when the guard cannot be read, and stops once the server closed', async () => {
    const { app, isGuardedByWorkerFor, received } = await build();
    const warn = jest.spyOn(app.log, 'warn');
    isGuardedByWorkerFor.mockRejectedValueOnce(new Error('database unreachable'));
    app.gitOperationWatcher.watchConnect(PROJECT_ID);
    await jest.advanceTimersByTimeAsync(WATCH_INTERVAL_MS * 2);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(received).toEqual([]);

    await app.close();
    isGuardedByWorkerFor.mockClear();
    await jest.advanceTimersByTimeAsync(WATCH_SLOW_INTERVAL_MS * 3);
    expect(isGuardedByWorkerFor).not.toHaveBeenCalled();
  });

  it('stops watching a connect after a bounded time, even while the guard stays held or cannot be read', async () => {
    for (const guard of ['held', 'unreadable'] as const) {
      const { app, isGuardedByWorkerFor, received } = await build();
      if (guard === 'unreadable') isGuardedByWorkerFor.mockRejectedValue(new Error('database unreachable'));
      app.gitOperationWatcher.watchConnect(PROJECT_ID);
      await jest.advanceTimersByTimeAsync(WATCH_CONNECT_GIVE_UP_AFTER_MS + WATCH_SLOW_INTERVAL_MS);
      // The page is told to read the repository again, so it does not wait for an announcement forever.
      expect(received).toEqual(['git-state-changed']);

      isGuardedByWorkerFor.mockClear();
      await jest.advanceTimersByTimeAsync(WATCH_SLOW_INTERVAL_MS * 3);
      expect(isGuardedByWorkerFor).not.toHaveBeenCalled();
      await app.close();
    }
  });
});
