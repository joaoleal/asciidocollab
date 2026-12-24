import { createRequire } from 'node:module';
import type { Logger } from 'pino';
import * as Y from 'yjs';
import type { ProjectContentWrites } from '@asciidocollab/domain';
import { waitUntil } from './helpers/wait-until';

const mockLines: string[] = [];
const mockRequireCjs = createRequire(import.meta.url);
const mockRealPino: (options: unknown, stream: unknown) => Logger = mockRequireCjs('pino');
jest.unstable_mockModule('pino', () => ({
  __esModule: true,
  default: (options: unknown) => mockRealPino(options, { write: (chunk: string) => mockLines.push(chunk) }),
}));

const { FilePath } = await import('@asciidocollab/domain');
const { persistedDocumentFixture } = await import('./helpers/persisted-document');

const TEXT = '= Guide\n\nTyped by a person\n';
const PATH = '/intro.adoc';
const realSetTimeout = setTimeout;

type Fixture = Awaited<ReturnType<typeof persistedDocumentFixture>>;

function typedDocument(): Y.Doc {
  const document = new Y.Doc();
  document.getText('codemirror').insert(0, TEXT);
  return document;
}

/** Runs something once, just before or just after the nth write of a kind reaches the disk. */
function around(fixture: Fixture, kind: 'file' | 'state', moment: 'before' | 'after', nth: number, act: () => Promise<void>): void {
  let count = 0;
  const wrapped = async (write: () => Promise<void>) => {
    count += 1;
    const isTheOne = count === nth;
    if (isTheOne && moment === 'before') await act();
    await write();
    if (isTheOne && moment === 'after') await act();
  };
  if (kind === 'file') {
    const write = fixture.fileStore.write.bind(fixture.fileStore);
    fixture.fileStore.write = (...content) => wrapped(() => write(...content));
  } else {
    const save = fixture.yjsStateStore.save.bind(fixture.yjsStateStore);
    fixture.yjsStateStore.save = (...state) => wrapped(() => save(...state));
  }
}

const nothing = async () => {};

/** How long a write is left alone before it is looked at again. */
const LOOK_AGAIN_MS = 30_000;

/** Puts timers in the test's hands; reading and writing files goes on as usual. */
const fakeLongWaits = () => {
  jest.useFakeTimers({
    doNotFake: ['Date', 'hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval'],
  });
};

/** Has the time pass until the next look at what was left behind. */
const waitForLook = () => { jest.advanceTimersByTime(LOOK_AGAIN_MS); };

/** Time for a look under way to do what it should not. */
const aMoment = () => new Promise<void>((resolve) => { realSetTimeout(resolve, 100); });

async function expectNothingLeft(fixture: Fixture): Promise<void> {
  waitForLook();
  await waitUntil(async () => {
    const left = await fixture.onDisk();
    return left.length === 0;
  });
}

describe('a document deleted while it is being written', () => {
  let fixture: Fixture;
  let gitIsAtWork = false;
  /** Happens between a store's look at the document and its write to the file. */
  let whileLookingForGit = nothing;

  beforeEach(async () => {
    fakeLongWaits();
    mockLines.length = 0;
    gitIsAtWork = false;
    whileLookingForGit = nothing;
    fixture = await persistedDocumentFixture({
      isChangingContent: async () => {
        await whileLookingForGit();
        return gitIsAtWork;
      },
    });
  });

  afterEach(async () => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    await fixture.cleanup();
  });

  const store = () => fixture.persistence.onStoreDocument({ documentName: fixture.roomName, document: typedDocument() });
  const writeSaved = () => fixture.persistence.writeSaved(fixture.roomName, typedDocument(), Buffer.from(TEXT, 'utf8'));

  describe.each(['before', 'after'] as const)('just %s the bytes land', (moment) => {
    it.each([
      ['the state', 'state', 1],
      ['the file', 'file', 1],
      ['the state that remembers the file', 'state', 2],
    ] as const)('a store leaves nothing behind when it happens at %s', async (_name, kind, nth) => {
      const deletion = jest.fn(() => fixture.deleteProject());
      around(fixture, kind, moment, nth, deletion);

      await store();

      expect(deletion).toHaveBeenCalledTimes(1);
      await expectNothingLeft(fixture);
    });

    it.each([
      ['the file', 'file'],
      ['the state', 'state'],
    ] as const)('a save through the API fails and leaves nothing behind when it happens at %s', async (_name, kind) => {
      const deletion = jest.fn(() => fixture.deleteProject());
      around(fixture, kind, moment, 1, deletion);

      await expect(writeSaved()).rejects.toThrow('The saved document has no file');

      expect(deletion).toHaveBeenCalledTimes(1);
      await expectNothingLeft(fixture);
    });

    it('a write that waited for git leaves nothing behind and stops waiting', async () => {
      gitIsAtWork = true;
      await store();
      expect(fixture.persistence.isHeld(fixture.roomName)).toBe(true);
      const deletion = jest.fn(() => fixture.deleteProject());
      around(fixture, 'file', moment, 1, deletion);

      await fixture.persistence.writeHeld(fixture.projectId.value);

      expect(deletion).toHaveBeenCalledTimes(1);
      gitIsAtWork = false;
      await expectNothingLeft(fixture);
      expect(fixture.persistence.isHeld(fixture.roomName)).toBe(false);
    });

    it('a first load leaves nothing behind', async () => {
      await store();
      await fixture.yjsStateStore.delete(fixture.projectId, fixture.yjsStateId);
      const deletion = jest.fn(() => fixture.deleteProject());
      around(fixture, 'state', moment, 1, deletion);

      await fixture.persistence.onLoadDocument({ documentName: fixture.roomName, document: new Y.Doc() });

      expect(deletion).toHaveBeenCalledTimes(1);
      await expectNothingLeft(fixture);
    });
  });

  it('is no failure when the deletion makes the write itself fail', async () => {
    around(fixture, 'file', 'before', 1, async () => {
      await fixture.deleteProject();
      throw new Error('ENOENT: its folder is gone');
    });

    await store();

    await expectNothingLeft(fixture);
  });

  it('takes the file back when the database could not say that the document is gone', async () => {
    around(fixture, 'file', 'before', 1, async () => {
      await fixture.deleteProject();
      fixture.failLookups(new Error('the database is away'));
    });
    await expect(store()).resolves.toBeUndefined();
    expect(await fixture.fileText(PATH)).toBe(TEXT);
    fixture.failLookups(null);

    await expectNothingLeft(fixture);
  });

  it('looks again when the clean-up fails', async () => {
    const findNodes = jest.spyOn(fixture.fileNodeRepository, 'findByProjectId').mockRejectedValueOnce(new Error('the database is away'));
    around(fixture, 'file', 'before', 1, () => fixture.deleteProject());
    await store();
    waitForLook();
    await waitUntil(() => findNodes.mock.calls.length === 1 && jest.getTimerCount() === 1);
    expect(await fixture.fileText(PATH)).toBe(TEXT);

    await expectNothingLeft(fixture);
  });

  it('gives up a clean-up that goes on failing, and says once what stays', async () => {
    around(fixture, 'file', 'before', 1, () => fixture.deleteDocument());
    await store();
    const remove = jest.spyOn(fixture.fileStore, 'remove').mockRejectedValue(new Error('read-only file system'));

    let looks = 0;
    while (jest.getTimerCount() > 0) {
      looks += 1;
      expect(looks).toBeLessThanOrEqual(100);
      waitForLook();
      await waitUntil(() => remove.mock.calls.length === looks);
      await aMoment();
    }

    expect(looks).toBeGreaterThan(1);
    const errors = mockLines.map((line) => JSON.parse(line)).filter(({ level }) => level >= 50);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ projectId: fixture.projectId.value, path: PATH });
    expect(await fixture.fileText(PATH)).toBe(TEXT);
  });

  it('leaves the clean-up of a file to git for as long as git is at work', async () => {
    const removeState = jest.spyOn(fixture.yjsStateStore, 'delete');
    around(fixture, 'file', 'before', 1, () => fixture.deleteDocument());
    await store();
    removeState.mockClear();
    gitIsAtWork = true;
    // An hour, as long as a transfer may take.
    for (let look = 0; look < 120; look += 1) {
      waitForLook();
      await waitUntil(() => jest.getTimerCount() === 1);
    }
    expect(await fixture.fileText(PATH)).toBe(TEXT);
    expect(removeState).not.toHaveBeenCalled();

    gitIsAtWork = false;
    waitForLook();

    await waitUntil(async () => (await fixture.fileText(PATH)) === null);
  });

  it('removes nothing while nobody can say whether git is at work, and gives up in the end', async () => {
    around(fixture, 'file', 'before', 1, () => fixture.deleteDocument());
    await store();
    const removeState = jest.spyOn(fixture.yjsStateStore, 'delete');
    const looked = jest.fn(async () => { throw new Error('the database is away'); });
    whileLookingForGit = looked;

    let looks = 0;
    while (jest.getTimerCount() > 0) {
      looks += 1;
      expect(looks).toBeLessThanOrEqual(100);
      waitForLook();
      await waitUntil(() => looked.mock.calls.length === looks);
      await aMoment();
    }

    expect(looks).toBeGreaterThan(1);
    expect(removeState).not.toHaveBeenCalled();
    expect(await fixture.fileText(PATH)).toBe(TEXT);
    expect(mockLines.filter((line) => JSON.parse(line).level >= 50)).toHaveLength(1);
  });

  it('leaves a project alone that was rebuilt under the same id', async () => {
    around(fixture, 'file', 'before', 1, () => fixture.deleteProject());
    await store();
    await fixture.rebuildProject('the new text');
    const looked = jest.spyOn(fixture.documentRepository, 'findByYjsStateId');

    waitForLook();
    await waitUntil(() => looked.mock.calls.length > 0);
    await aMoment();

    expect(await fixture.fileText(PATH)).toBe('the new text');
    expect(jest.getTimerCount()).toBe(0);
  });

  it('keeps the other files of a project rebuilt under the same id without this one', async () => {
    around(fixture, 'file', 'before', 1, () => fixture.deleteProject());
    await store();
    await fixture.rebuildProject(null);
    await fixture.createBytes('/other.adoc', 'the new text');
    fixture.recordOther('/other.adoc');

    waitForLook();
    await waitUntil(async () => (await fixture.fileText(PATH)) === null);
    await aMoment();

    expect(await fixture.fileText('/other.adoc')).toBe('the new text');
  });

  it('keeps what a rebuild under the same id has on disk before its records', async () => {
    around(fixture, 'file', 'before', 1, () => fixture.deleteProject());
    await store();
    await fixture.createBytes('/chapters/new.adoc', 'the new text');

    waitForLook();
    await waitUntil(async () => (await fixture.fileText(PATH)) === null);
    await aMoment();

    expect(await fixture.fileText('/chapters/new.adoc')).toBe('the new text');
  });

  describe('when only the file was deleted', () => {
    it('takes the file back only once a file being created there would be recorded', async () => {
      around(fixture, 'file', 'before', 1, () => fixture.deleteDocument());
      await store();

      jest.advanceTimersByTime(LOOK_AGAIN_MS - 1);
      await aMoment();
      expect(await fixture.fileText(PATH)).toBe(TEXT);

      jest.advanceTimersByTime(1);
      await waitUntil(async () => (await fixture.fileText(PATH)) === null);
      expect(jest.getTimerCount()).toBe(0);
    });

    it('takes its state back', async () => {
      around(fixture, 'state', 'before', 1, () => fixture.deleteDocument());
      await store();
      expect(await fixture.persistedText()).toBe(TEXT);

      waitForLook();

      await waitUntil(async () => (await fixture.persistedText()) === null);
    });

    it('ends when the folder it was in is a file by then', async () => {
      fixture.moveTo('/drafts/a.adoc');
      around(fixture, 'file', 'before', 1, async () => {
        await fixture.deleteDocument();
        await fixture.fileStore.removeDirectory(fixture.projectId, FilePath.create('/drafts'));
        await fixture.createBytes('/drafts', 'a file');
        fixture.recordOther('/drafts');
      });
      await store();
      const looked = jest.spyOn(fixture.fileNodeRepository, 'findByProjectId');

      waitForLook();
      await waitUntil(() => looked.mock.calls.length > 0);
      await aMoment();

      expect(jest.getTimerCount()).toBe(0);
      expect(await fixture.fileText('/drafts')).toBe('a file');
    });

    describe('with the folders it was in', () => {
      const NESTED = '/drafts/old/a.adoc';

      /** Has a store land just after the file and the folders around it were deleted. */
      async function storeLate(): Promise<void> {
        fixture.moveTo(NESTED);
        around(fixture, 'file', 'before', 1, () => fixture.deleteDocument());
        await store();
        expect(await fixture.fileText(NESTED)).toBe(TEXT);
      }

      it('takes back the folders the write brought back too', async () => {
        await storeLate();
        waitForLook();
        await waitUntil(async () => {
          const left = await fixture.folderOnDisk('drafts');
          return left.length === 0;
        });
        // The project's own folder stays.
        expect(await fixture.onDisk()).toContain(fixture.projectId.value);
      });

      it('leaves a folder that is in the project', async () => {
        await storeLate();
        fixture.recordOther('/drafts', 'folder');
        waitForLook();
        await waitUntil(async () => {
          const left = await fixture.folderOnDisk('drafts');
          return !left.includes('drafts/old');
        });
        await aMoment();
        expect(await fixture.folderOnDisk('drafts')).toEqual(['drafts']);
      });

      it('leaves a folder that is put in the project during the look', async () => {
        await storeLate();
        const removeFolder = fixture.fileStore.removeEmptyDirectory.bind(fixture.fileStore);
        fixture.fileStore.removeEmptyDirectory = async (projectId, folder) => {
          fixture.recordOther('/drafts', 'folder');
          return removeFolder(projectId, folder);
        };
        waitForLook();
        await waitUntil(async () => {
          const left = await fixture.folderOnDisk('drafts');
          return !left.includes('drafts/old');
        });
        await aMoment();
        expect(await fixture.folderOnDisk('drafts')).toEqual(['drafts']);
      });

      it('leaves a folder that holds something, recorded or not', async () => {
        await storeLate();
        await fixture.createBytes('/drafts/new.adoc', 'being created');
        waitForLook();
        await waitUntil(async () => {
          const left = await fixture.folderOnDisk('drafts');
          return !left.includes('drafts/old');
        });
        await aMoment();
        expect(await fixture.folderOnDisk('drafts')).toEqual(['drafts', 'drafts/new.adoc']);
      });
    });

    it('leaves a file that is created again its bytes, though its record comes last', async () => {
      around(fixture, 'file', 'before', 1, async () => {
        await fixture.deleteDocument();
        await fixture.createBytes(PATH, TEXT);
      });
      await store();
      expect(await fixture.fileText(PATH)).toBe(TEXT);
      fixture.recordOther(PATH);

      const looked = jest.spyOn(fixture.fileNodeRepository, 'findByProjectId');
      waitForLook();
      await waitUntil(() => looked.mock.calls.length > 0);
      await aMoment();

      expect(await fixture.fileText(PATH)).toBe(TEXT);
      expect(jest.getTimerCount()).toBe(0);
    });

    it('leaves the file when it holds something else by then', async () => {
      around(fixture, 'file', 'before', 1, () => fixture.deleteDocument());
      await store();
      await fixture.fileStore.write(fixture.projectId, FilePath.create(PATH), Buffer.from('other bytes', 'utf8'));

      const looked = jest.spyOn(fixture.fileNodeRepository, 'findByProjectId');
      waitForLook();
      await waitUntil(() => looked.mock.calls.length > 0);
      await aMoment();

      expect(await fixture.fileText(PATH)).toBe('other bytes');
    });

    it('does not write at all when the file was deleted before its turn came', async () => {
      const write = jest.spyOn(fixture.fileStore, 'write');
      whileLookingForGit = async () => {
        whileLookingForGit = nothing;
        await fixture.deleteDocument();
        await fixture.createBytes(PATH, 'the new file');
      };

      await store();

      expect(write).not.toHaveBeenCalled();
      expect(await fixture.fileText(PATH)).toBe('the new file');
      expect(await fixture.persistedText()).toBeNull();
    });

    it('does nothing any more after the server stopped', async () => {
      around(fixture, 'file', 'before', 1, () => fixture.deleteDocument());
      await store();

      await fixture.persistence.onDestroy();

      expect(jest.getTimerCount()).toBe(0);
    });

    it('does not look again after the server stopped during a look that failed', async () => {
      around(fixture, 'file', 'before', 1, () => fixture.deleteDocument());
      await store();
      const answered = Promise.withResolvers<void>();
      const looked = jest.spyOn(fixture.fileNodeRepository, 'findByProjectId').mockImplementation(async () => {
        await answered.promise;
        throw new Error('the database is away');
      });
      waitForLook();
      await waitUntil(() => looked.mock.calls.length > 0);

      await fixture.persistence.onDestroy();
      answered.resolve();
      await aMoment();

      expect(jest.getTimerCount()).toBe(0);
    });
  });

  it('leaves a new file alone that was created at the same path meanwhile', async () => {
    around(fixture, 'file', 'after', 1, async () => {
      await fixture.deleteDocument();
      await fixture.createBytes(PATH, 'the new file');
      fixture.recordOther(PATH);
    });

    await store();
    waitForLook();
    await aMoment();

    expect(await fixture.fileText(PATH)).toBe('the new file');
    expect(await fixture.persistedText()).toBeNull();
  });

  it('leaves a new file alone also when it holds the very same text', async () => {
    around(fixture, 'file', 'after', 1, async () => {
      await fixture.deleteDocument();
      await fixture.createBytes(PATH, TEXT);
      fixture.recordOther(PATH);
    });

    await store();
    waitForLook();
    await aMoment();

    expect(await fixture.fileText(PATH)).toBe(TEXT);
  });
});

describe('a database that does not answer while a document is being written', () => {
  it.each([
    ['the state', 'state'],
    ['the file', 'file'],
  ] as const)('costs no text when it goes away at %s', async (_name, kind) => {
    fakeLongWaits();
    const fixture = await persistedDocumentFixture();
    try {
      around(fixture, kind, 'after', 1, async () => fixture.failLookups(new Error('the database is away')));

      await fixture.persistence.onStoreDocument({ documentName: fixture.roomName, document: typedDocument() });

      // Also once the database is back and is asked again.
      fixture.failLookups(null);
      const asked = jest.spyOn(fixture.documentRepository, 'findByYjsStateId');
      waitForLook();
      await waitUntil(() => asked.mock.calls.length > 0);
      await aMoment();
      expect(await fixture.fileText(PATH)).toBe(TEXT);
      expect(await fixture.persistedText()).toBe(TEXT);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
      await fixture.cleanup();
    }
  });

  it('still reports a write that failed for another reason', async () => {
    const fixture = await persistedDocumentFixture();
    try {
      around(fixture, 'file', 'before', 1, async () => {
        throw new Error('the disk is full');
      });

      await expect(
        fixture.persistence.onStoreDocument({ documentName: fixture.roomName, document: typedDocument() }),
      ).rejects.toThrow('the disk is full');
    } finally {
      await fixture.cleanup();
    }
  });
});

async function announcing(during: ProjectContentWrites['during']) {
  return persistedDocumentFixture(undefined, { during, areFinished: async () => true });
}

describe('the removal of what a late write left', () => {
  let isAnnounced = false;
  let isAnnounceable = true;
  let fixture: Fixture;

  beforeEach(async () => {
    fakeLongWaits();
    isAnnounced = false;
    isAnnounceable = true;
    fixture = await announcing(async (_projectId, write) => {
      if (!isAnnounceable) throw new Error('Foreign key constraint violated');
      isAnnounced = true;
      try {
        return await write();
      } finally {
        isAnnounced = false;
      }
    });
  });

  afterEach(async () => {
    jest.useRealTimers();
    await fixture.cleanup();
  });

  const store = () => fixture.persistence.onStoreDocument({ documentName: fixture.roomName, document: typedDocument() });

  it('is announced to git', async () => {
    around(fixture, 'file', 'before', 1, () => fixture.deleteDocument());
    await store();
    const announced: boolean[] = [];
    const remove = fixture.fileStore.remove.bind(fixture.fileStore);
    fixture.fileStore.remove = async (projectId, filePath) => {
      announced.push(isAnnounced);
      await remove(projectId, filePath);
    };

    waitForLook();

    await waitUntil(async () => (await fixture.fileText(PATH)) === null);
    expect(announced).toEqual([true]);
  });

  it('waits while it can not be announced', async () => {
    around(fixture, 'file', 'before', 1, () => fixture.deleteDocument());
    await store();
    isAnnounceable = false;
    waitForLook();
    await waitUntil(() => jest.getTimerCount() === 1);
    expect(await fixture.fileText(PATH)).toBe(TEXT);

    isAnnounceable = true;
    waitForLook();

    await waitUntil(async () => (await fixture.fileText(PATH)) === null);
  });

  it('goes without an announcement once the project is gone, which has no git to tell', async () => {
    around(fixture, 'file', 'before', 1, async () => {
      await fixture.deleteProject();
      isAnnounceable = false;
    });
    await store();

    await expectNothingLeft(fixture);
  });
});

describe('a write that can not be announced', () => {
  it('is not made when the document is gone', async () => {
    const deletion = jest.fn();
    const fixture = await announcing(async () => {
      await deletion();
      throw new Error('Foreign key constraint violated');
    });
    try {
      deletion.mockImplementation(() => fixture.deleteProject());
      const write = jest.spyOn(fixture.fileStore, 'write');

      await fixture.persistence.onStoreDocument({ documentName: fixture.roomName, document: typedDocument() });

      expect(write).not.toHaveBeenCalled();
      expect(await fixture.onDisk()).toEqual([]);
      expect(fixture.persistence.isHeld(fixture.roomName)).toBe(false);
    } finally {
      await fixture.cleanup();
    }
  });

  it('does not go on waiting for git once the document is gone', async () => {
    let gitIsAtWork = true;
    let isAnnounceable = true;
    const fixture = await persistedDocumentFixture(
      { isChangingContent: async () => gitIsAtWork },
      {
        async during(_projectId, write) {
          if (!isAnnounceable) throw new Error('Foreign key constraint violated');
          return write();
        },
        areFinished: async () => true,
      },
    );
    try {
      await fixture.persistence.onStoreDocument({ documentName: fixture.roomName, document: typedDocument() });
      expect(fixture.persistence.isHeld(fixture.roomName)).toBe(true);
      const write = jest.spyOn(fixture.fileStore, 'write');
      await fixture.deleteProject();
      isAnnounceable = false;
      gitIsAtWork = false;

      await waitUntil(() => !fixture.persistence.isHeld(fixture.roomName));

      expect(write).not.toHaveBeenCalled();
      expect(await fixture.onDisk()).toEqual([]);
    } finally {
      await fixture.cleanup();
    }
  });

  it('is made when the database can not say whether the document is there', async () => {
    const goAway = jest.fn();
    const fixture = await announcing(async () => {
      goAway();
      throw new Error('the database is away');
    });
    try {
      goAway.mockImplementation(() => fixture.failLookups(new Error('the database is away')));

      await fixture.persistence.onStoreDocument({ documentName: fixture.roomName, document: typedDocument() });

      expect(await fixture.fileText(PATH)).toBe(TEXT);
      expect(await fixture.persistedText()).toBe(TEXT);
    } finally {
      await fixture.cleanup();
    }
  });
});
