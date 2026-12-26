import Fastify from 'fastify';
import { DELETED_FILES_INTERVAL_MS, deletedFilesCleanUp, settleDeletedFiles } from '../../src/plugins/deleted-files-clean-up';
import { decorateApp } from '../helpers/decorate-app';

/** An app with one node's files set aside; `at` is where the node is, null for a deleted one. */
function appWithFilesSetAside(at: string | null, listSetAside?: jest.Mock) {
  const app = Fastify();
  const files = { projectId: { value: 'p' }, fileNodeId: { value: 'n' }, putBack: jest.fn(async () => {}), discard: jest.fn(async () => {}) };
  decorateApp(app, 'repos', {
    project: { findById: jest.fn(async () => ({})) },
    fileNode: { whileInPlace: jest.fn(async (_id: unknown, work: (path: unknown) => Promise<unknown>) => (at === null ? null : { value: await work({ value: at }) })) },
  });
  decorateApp(app, 'stores', { fileStore: { listSetAside: listSetAside ?? jest.fn(async () => [files]) } });
  return { app, files };
}

describe('the clean-up of unfinished deletions', () => {
  it('puts the files back where their node is now', async () => {
    const { app, files } = appWithFilesSetAside('/a.adoc');
    await settleDeletedFiles(app);
    expect(files.putBack).toHaveBeenCalledWith({ value: '/a.adoc' });
    expect(files.discard).not.toHaveBeenCalled();
  });

  it('removes the files of a deleted node', async () => {
    const { app, files } = appWithFilesSetAside(null);
    await settleDeletedFiles(app);
    expect(files.discard).toHaveBeenCalledTimes(1);
    expect(files.putBack).not.toHaveBeenCalled();
  });

  it('does not keep the API from starting when the storage fails', async () => {
    const { app } = appWithFilesSetAside(null, jest.fn().mockRejectedValue(new Error('disk')));
    const warn = jest.spyOn(app.log, 'warn');
    await settleDeletedFiles(app);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('runs again and again, never twice at once, until the app closes', async () => {
    // Only the interval is faked: Fastify's boot runs on the real timers and immediates.
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'clearTimeout', 'queueMicrotask'] });
    try {
      const { promise, resolve } = Promise.withResolvers<never[]>();
      const listSetAside = jest.fn(() => promise);
      const { app } = appWithFilesSetAside(null, listSetAside);
      await app.register(deletedFilesCleanUp);
      await app.ready();
      jest.advanceTimersByTime(DELETED_FILES_INTERVAL_MS * 2);
      expect(listSetAside).toHaveBeenCalledTimes(1);
      resolve([]);
      await new Promise((done) => setImmediate(done));
      await jest.advanceTimersByTimeAsync(DELETED_FILES_INTERVAL_MS);
      expect(listSetAside).toHaveBeenCalledTimes(2);
      await app.close();
      jest.advanceTimersByTime(DELETED_FILES_INTERVAL_MS * 2);
      expect(listSetAside).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });
});
