import * as Y from 'yjs';
import { FilePath, ProjectId, YjsStateId } from '@asciidocollab/domain';
import { DatabaseContentionError } from '@asciidocollab/infrastructure';
import { flushProjectWritebacks } from '../src/flush-writebacks';
import { persistedDocumentFixture } from './helpers/persisted-document';
import { waitUntil } from './helpers/wait-until';

const OLD = FilePath.create('/intro.adoc');
const NEW = FilePath.create('/start.adoc');
const TEXT = '= Guide\n';

/** How long a write is left alone before what it left is looked at. */
const LOOK_AGAIN_MS = 30_000;

/** A database that is there but does not get to it. */
const isBusy = async () => {
  throw new DatabaseContentionError();
};

type Fixture = Awaited<ReturnType<typeof persistedDocumentFixture>>;

describe('a write the database does not keep in its place', () => {
  let fixture: Fixture;
  let document: Y.Doc;

  beforeEach(async () => {
    fixture = await persistedDocumentFixture();
    await fixture.fileStore.write(fixture.projectId, OLD, Buffer.from(TEXT, 'utf8'));
    document = new Y.Doc();
    await fixture.persistence.onLoadDocument({ documentName: fixture.roomName, document });
  });

  afterEach(async () => {
    jest.useRealTimers();
    await fixture.cleanup();
  });

  const typed = async (word: string) => {
    const text = document.getText('codemirror');
    text.insert(text.length, `${word}\n`);
    await fixture.persistence.onStoreDocument({ documentName: fixture.roomName, document });
  };
  const isWaiting = () => fixture.persistence.isHeld(fixture.roomName);

  /** The database keeps files in place again from the second write on; the first runs `keep` instead. */
  const loseFirst = (keep: Fixture['fileNodeRepository']['whileInPlace']) => {
    jest.spyOn(fixture.fileNodeRepository, 'whileInPlace').mockImplementationOnce(keep);
  };

  /** The next write goes to the old path although a rename goes through first, as when the database let go of the file. */
  const writeToOldPathAfterRename = () => {
    const write = fixture.fileStore.write.bind(fixture.fileStore);
    loseFirst(async (_id, work) => {
      jest.spyOn(fixture.fileStore, 'write').mockImplementationOnce(async (...content) => {
        await fixture.fileStore.move(fixture.projectId, OLD, NEW);
        fixture.moveTo(NEW.value);
        await write(...content);
      });
      await work(OLD);
      throw new Error('connection lost');
    });
  };

  it('is not mistaken for a newer save when only the answer was lost', async () => {
    loseFirst(async (_id, work) => {
      await work(OLD);
      throw new Error('connection lost');
    });

    await typed('one');
    expect(await fixture.fileText(OLD.value)).toBe(`${TEXT}one\n`);
    expect(isWaiting()).toBe(true);
    await typed('two');

    expect(document.getText('codemirror').toString()).toBe(`${TEXT}one\ntwo\n`);
    expect(await fixture.fileText(OLD.value)).toBe(`${TEXT}one\ntwo\n`);
    expect(isWaiting()).toBe(false);
  });

  it('looks after what it wrote once, however often it tries again before the database is back', async () => {
    // Each try still learns the path, and then finds the database away, also when it asks for the document.
    const findNode = fixture.fileNodeRepository.findById.bind(fixture.fileNodeRepository);
    let isAway = false;
    const keep = jest.spyOn(fixture.fileNodeRepository, 'whileInPlace').mockImplementation(async () => {
      isAway = true;
      throw new Error('no database');
    });
    const lookUp = jest.spyOn(fixture.fileNodeRepository, 'findById').mockImplementation(async (id) => {
      if (!isAway) return findNode(id);
      isAway = false;
      throw new Error('no database');
    });
    const timers = jest.spyOn(globalThis, 'setTimeout');
    const looks = () => timers.mock.calls.filter(([, delay]) => delay === LOOK_AGAIN_MS).length;

    await typed('one');
    const looksOfTheWrite = looks();
    const tries = keep.mock.calls.length;
    await waitUntil(() => keep.mock.calls.length >= tries + 3);
    expect(looks()).toBe(looksOfTheWrite);

    timers.mockRestore();
    lookUp.mockRestore();
    keep.mockRestore();
    await waitUntil(() => !isWaiting());
    expect(await fixture.fileText(OLD.value)).toBe(`${TEXT}one\n`);
  });

  it('still reports a disk that fails while the database is away, and gets the text there with the next write', async () => {
    loseFirst(async () => {
      throw new Error('connection lost before the write');
    });
    // Nor can it go where the file was a moment ago.
    const write = jest.spyOn(fixture.fileStore, 'write').mockRejectedValueOnce(new Error('disk busy'));

    await expect(typed('one')).rejects.toThrow('disk busy');
    write.mockRestore();
    await typed('two');

    expect(await fixture.fileText(OLD.value)).toBe(`${TEXT}one\ntwo\n`);
  });

  it('does not go over a file that was saved some other way while it waited', async () => {
    loseFirst(async () => {
      throw new Error('connection lost');
    });
    await typed('one');
    expect(isWaiting()).toBe(true);
    await fixture.fileStore.write(fixture.projectId, OLD, Buffer.from('= Guide, saved elsewhere\n', 'utf8'));
    await waitUntil(() => !isWaiting());
    expect(await fixture.fileText(OLD.value)).toBe('= Guide, saved elsewhere\n');

    await typed('two');

    const live = document.getText('codemirror').toString();
    expect(live).toContain('saved elsewhere');
    expect(live).toContain('one\ntwo\n');
    expect(await fixture.fileText(OLD.value)).toBe(live);
  });

  it('gets the text to where the file went, and leaves nothing where it was', async () => {
    writeToOldPathAfterRename();
    jest.useFakeTimers({ doNotFake: ['Date', 'hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval'] });

    await typed('one');
    expect(isWaiting()).toBe(true);
    jest.advanceTimersByTime(LOOK_AGAIN_MS);
    await waitUntil(async () => (await fixture.fileText(OLD.value)) === null && !isWaiting());

    expect(await fixture.fileText(NEW.value)).toBe(`${TEXT}one\n`);
    expect(await fixture.persistedText()).toBe(`${TEXT}one\n`);
  });

  it('does not remove the file when the document comes back to its old path at that moment', async () => {
    writeToOldPathAfterRename();
    // The late look reads the records, sees the new path, and only then the document comes back.
    const listNodes = fixture.fileNodeRepository.findByProjectId.bind(fixture.fileNodeRepository);
    let looks = 0;
    jest.useFakeTimers({ doNotFake: ['Date', 'hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval'] });
    await typed('one');
    jest.spyOn(fixture.fileNodeRepository, 'findByProjectId').mockImplementation(async (id) => {
      const nodes = await listNodes(id);
      looks += 1;
      if (looks === 2) {
        await fixture.fileStore.move(fixture.projectId, NEW, OLD);
        fixture.moveTo(OLD.value);
      }
      return nodes;
    });

    jest.advanceTimersByTime(LOOK_AGAIN_MS);
    await waitUntil(() => looks >= 3);

    expect(await fixture.fileText(OLD.value)).toBe(`${TEXT}one\n`);
  });

  it('waits for a file that is on its way back', async () => {
    await fixture.fileStore.move(fixture.projectId, OLD, NEW);

    await typed('one');
    expect(await fixture.fileText(OLD.value)).toBeNull();
    expect(isWaiting()).toBe(true);
    await fixture.fileStore.move(fixture.projectId, NEW, OLD);
    await waitUntil(() => !isWaiting());

    expect(await fixture.fileText(OLD.value)).toBe(`${TEXT}one\n`);
  });

  it('makes a new file in the end when the old one does not come back', async () => {
    await fixture.fileStore.remove(fixture.projectId, OLD);

    await typed('one');
    expect(isWaiting()).toBe(true);
    // Typing on does not put it off.
    const now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now + 6000);
    await typed('two');
    clock.mockRestore();

    expect(await fixture.fileText(OLD.value)).toBe(`${TEXT}one\ntwo\n`);
    expect(isWaiting()).toBe(false);
  });

  it('waits while its folder is being renamed, and is not written where it was', async () => {
    loseFirst(isBusy);

    await typed('one');

    expect(await fixture.fileText(OLD.value)).toBe(TEXT);
    expect(isWaiting()).toBe(true);
    await waitUntil(() => !isWaiting());
    expect(await fixture.fileText(OLD.value)).toBe(`${TEXT}one\n`);
  });

  it('does not keep the files of another project waiting when it can not be written yet', async () => {
    const other = ProjectId.create('770e8400-e29b-41d4-a716-446655440004');
    const otherRoom = `${other.value}/${fixture.yjsStateId.value}`;
    await fixture.fileStore.write(other, OLD, Buffer.from(TEXT, 'utf8'));
    const otherDocument = new Y.Doc();
    await fixture.persistence.onLoadDocument({ documentName: otherRoom, document: otherDocument });
    loseFirst(isBusy);
    await typed('one');
    loseFirst(isBusy);
    otherDocument.getText('codemirror').insert(0, 'x');
    await fixture.persistence.onStoreDocument({ documentName: otherRoom, document: otherDocument });
    const loadState = fixture.yjsStateStore.load.bind(fixture.yjsStateStore);
    const load = jest.spyOn(fixture.yjsStateStore, 'load').mockImplementation(async (projectId, stateId) => {
      if (projectId.equals(fixture.projectId)) throw new Error('disk busy');
      return loadState(projectId, stateId);
    });

    await waitUntil(() => !fixture.persistence.isHeld(otherRoom));
    expect(isWaiting()).toBe(true);
    expect(String(await fixture.fileStore.read(other, OLD))).toBe(`x${TEXT}`);

    load.mockRestore();
    await waitUntil(() => !isWaiting());
    expect(await fixture.fileText(OLD.value)).toBe(`${TEXT}one\n`);
  });

  it('is announced to git until every file that waited is written, also when one fails at once', async () => {
    const secondState = YjsStateId.create('66666666-e29b-41d4-a716-446655440666');
    const second = `${fixture.projectId.value}/${secondState.value}`;
    const ownDocument = await fixture.documentRepository.findByYjsStateId(fixture.yjsStateId);
    jest.spyOn(fixture.documentRepository, 'findByYjsStateId').mockResolvedValue(ownDocument);
    loseFirst(isBusy);
    await typed('one');
    loseFirst(isBusy);
    await fixture.persistence.onStoreDocument({ documentName: second, document: new Y.Doc() });
    const loadState = fixture.yjsStateStore.load.bind(fixture.yjsStateStore);
    let isWritten = false;
    const load = jest.spyOn(fixture.yjsStateStore, 'load').mockImplementation(async (projectId, stateId) => {
      if (stateId.equals(secondState)) throw new Error('disk busy');
      await new Promise((resolve) => setTimeout(resolve, 50));
      return loadState(projectId, stateId);
    });
    const { write } = fixture.fileStore;
    jest.spyOn(fixture.fileStore, 'write').mockImplementation(async (...file) => {
      await write.apply(fixture.fileStore, file);
      isWritten = true;
    });

    await expect(fixture.persistence.writeHeld(fixture.projectId.value)).rejects.toThrow('disk busy');

    expect(isWritten).toBe(true);
    load.mockRestore();
  });

  it('waits only a moment more once it waits, so that an API request with several writes is answered in time', async () => {
    const waits: (number | undefined)[] = [];
    const keep = jest.spyOn(fixture.fileNodeRepository, 'whileInPlace').mockImplementation(async (_id, _work, waitMs) => {
      waits.push(waitMs);
      throw new DatabaseContentionError();
    });

    await typed('one');
    await typed('two');
    await fixture.persistence.writeSaved(fixture.roomName, document, Buffer.from(TEXT, 'utf8'));

    expect(waits[0]).toBe(2000);
    expect(new Set(waits.slice(1))).toEqual(new Set([250]));
    keep.mockRestore();
  });

  it('is tried again when git looks at the files, which is told when it still can not be written', async () => {
    const { hocuspocus } = fixture.server;
    const request = { projectId: fixture.projectId.value };
    const keep = jest.spyOn(fixture.fileNodeRepository, 'whileInPlace').mockImplementation(isBusy);
    await typed('one');

    await expect(flushProjectWritebacks(hocuspocus, request, fixture.persistence)).rejects.toThrow('did not keep a file in its place');
    keep.mockRestore();
    await flushProjectWritebacks(hocuspocus, request, fixture.persistence);

    expect(await fixture.fileText(OLD.value)).toBe(`${TEXT}one\n`);
  });

  it('is written for git also when it waited for a git action before, which is over by now', async () => {
    let isGitAtWork = true;
    const project = await persistedDocumentFixture({ isChangingContent: async () => isGitAtWork });
    try {
      await project.fileStore.write(project.projectId, OLD, Buffer.from(TEXT, 'utf8'));
      const open = new Y.Doc();
      await project.persistence.onLoadDocument({ documentName: project.roomName, document: open });
      open.getText('codemirror').insert(0, 'x');
      await project.persistence.onStoreDocument({ documentName: project.roomName, document: open });
      const request = { projectId: project.projectId.value };
      const keep = jest.spyOn(project.fileNodeRepository, 'whileInPlace').mockImplementation(isBusy);

      await flushProjectWritebacks(project.server.hocuspocus, request, project.persistence);
      expect(await project.fileText(OLD.value)).toBe(TEXT);
      isGitAtWork = false;
      await expect(flushProjectWritebacks(project.server.hocuspocus, request, project.persistence)).rejects.toThrow('did not keep a file in its place');
      keep.mockRestore();
      await flushProjectWritebacks(project.server.hocuspocus, request, project.persistence);

      expect(await project.fileText(OLD.value)).toBe(`x${TEXT}`);
    } finally {
      await project.cleanup();
    }
  });

  it('is tried once more when the server stops', async () => {
    loseFirst(isBusy);
    await typed('one');
    expect(isWaiting()).toBe(true);

    await fixture.persistence.onDestroy();

    expect(await fixture.fileText(OLD.value)).toBe(`${TEXT}one\n`);
    expect(isWaiting()).toBe(false);
  });

  it('has a save handed over by the API wait like any other', async () => {
    loseFirst(async () => {
      throw new Error('connection lost');
    });
    document.getText('codemirror').insert(0, 'x');

    await fixture.persistence.writeSaved(fixture.roomName, document, Buffer.from(`x${TEXT}`, 'utf8'));

    expect(isWaiting()).toBe(true);
    await waitUntil(() => !isWaiting());
    expect(await fixture.fileText(OLD.value)).toBe(`x${TEXT}`);
  });
});
