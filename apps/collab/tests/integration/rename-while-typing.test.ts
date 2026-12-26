import type { FileNodeId } from '@asciidocollab/domain';
import { sharedProject, type SharedFile } from '../helpers/shared-project';

const TITLE = '= Guide\n';

/** How often each place change is made while somebody types; the stress run sets more. */
const ROUNDS = Number(process.env['RENAME_ROUNDS'] ?? 3);

describe('a text somebody types in while its file changes its place', () => {
  let project: Awaited<ReturnType<typeof sharedProject>>;

  beforeAll(async () => {
    project = await sharedProject();
  });

  afterAll(async () => {
    await project?.cleanup();
  });

  /** Types into a file while something happens, then checks that nothing typed is missing and nothing is left over. */
  async function typeDuring(file: SharedFile, happen: () => Promise<unknown>): Promise<void> {
    const before = (await project.textOnDisk(file.id)) ?? '';
    const stop = await project.type(file);
    let words: string[];
    try {
      await new Promise((resolve) => setTimeout(resolve, 40));
      await happen();
      await new Promise((resolve) => setTimeout(resolve, 40));
    } finally {
      words = await stop();
    }
    const expected = before + words.map((word) => `${word}\n`).join('');
    // The last write-back is over once the room is unloaded.
    const deadline = Date.now() + 20_000;
    while (project.server.hocuspocus.documents.has(file.roomName) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(await project.textOnDisk(file.id)).toBe(expected);
    expect(await project.differences()).toEqual({ orphans: [], missing: [] });
  }

  /** Creates ten files in a folder at once. */
  function createTen(folder: FileNodeId, name: string): Promise<FileNodeId>[] {
    return Array.from({ length: 10 }, (_, index) => project.create(folder, `${name}${index}.adoc`, TITLE));
  }

  /** Adds a folder with some files, one of them to type into. */
  async function folderToDelete(name: string): Promise<{ folder: FileNodeId; file: SharedFile }> {
    const folder = await project.addFolder(project.rootId, `/${name}`);
    const inner = await project.addFolder(folder, `/${name}/inner`);
    for (let index = 0; index < 10; index += 1) await project.addFile(inner, `/${name}/inner/f${index}.adoc`, TITLE);
    return { folder, file: await project.addFile(inner, `/${name}/inner/typed.adoc`, TITLE) };
  }

  it('keeps every word when its folder of 300 files is renamed', async () => {
    const folder = await project.addFolder(project.rootId, '/chapters');
    for (let index = 0; index < 300; index += 1) await project.addFile(folder, `/chapters/f${index}.adoc`, TITLE);
    for (let round = 0; round < ROUNDS; round += 1) {
      const file = await project.addFile(folder, `${await project.pathOf(folder)}/typed${round}.adoc`, TITLE);
      await typeDuring(file, () => project.rename(folder, `chapters${round}`));
    }
    await project.remove(folder);
  });

  it('keeps every word when the file itself is renamed again and again', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const file = await project.addFile(project.rootId, `/single${round}.adoc`, TITLE);
      await typeDuring(file, async () => {
        for (let time = 0; time < 20; time += 1) await project.rename(file.id, `single${round}-${time}.adoc`);
      });
      await project.remove(file.id);
    }
  });

  it('keeps every word when the file is moved between two folders', async () => {
    const folders: FileNodeId[] = [await project.addFolder(project.rootId, '/one'), await project.addFolder(project.rootId, '/two')];
    for (let round = 0; round < ROUNDS; round += 1) {
      const file = await project.addFile(folders[1]!, `/two/moved${round}.adoc`, TITLE);
      await typeDuring(file, async () => {
        for (let time = 0; time < 20; time += 1) await project.move(file.id, folders[time % 2]!);
      });
      await project.remove(file.id);
    }
  });

  it('keeps every word, and every file, when the database loses the rename and the files go back', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const folder = await project.addFolder(project.rootId, `/kept${round}`);
      for (let index = 0; index < 20; index += 1) await project.addFile(folder, `/kept${round}/f${index}.adoc`, TITLE);
      const file = await project.addFile(folder, `/kept${round}/typed.adoc`, TITLE);

      await typeDuring(file, () => expect(project.rename(folder, `lost${round}`, project.filesThatLoseTheDatabase())).rejects.toThrow());
      await typeDuring(file, () => expect(project.rename(file.id, 'lost.adoc', project.filesThatLoseTheDatabase())).rejects.toThrow());

      expect(await project.pathOf(file.id)).toBe(`/kept${round}/typed.adoc`);
      await project.remove(folder);
    }
  });

  it('opens a file for the first time with its text while its folder is renamed', async () => {
    const folder = await project.addFolder(project.rootId, '/first');
    const files: SharedFile[] = [];
    for (let index = 0; index < 100; index += 1) files.push(await project.addFile(folder, `/first/f${index}.adoc`, TITLE));

    let isRenaming = true;
    const renaming = (async () => {
      for (let time = 0; time < 10; time += 1) await project.rename(folder, `first${time}`);
      isRenaming = false;
    })();
    const seen: string[] = [];
    for (const file of files) if (isRenaming || seen.length === 0) seen.push(await project.open(file));
    await renaming;

    expect(new Set(seen)).toEqual(new Set([TITLE]));
    await project.remove(folder);
  });

  it('leaves nothing on disk when the file is renamed and deleted at once while somebody types', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const file = await project.addFile(project.rootId, `/gone${round}.adoc`, TITLE);
      const stop = await project.type(file);
      const renaming = project.rename(file.id, `goner${round}.adoc`).catch((error: unknown) => error);
      await project.remove(file.id);
      await renaming;
      await stop();
      expect(await project.pathOf(file.id)).toBeNull();
      expect(await project.differences()).toEqual({ orphans: [], missing: [] });
    }
  });

  it('keeps every word when a file and the folder it is in are renamed at once', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const outer = await project.addFolder(project.rootId, `/outer${round}`);
      const inner = await project.addFolder(outer, `/outer${round}/inner`);
      const file = await project.addFile(inner, `/outer${round}/inner/typed.adoc`, TITLE);
      await typeDuring(file, async () => {
        for (let time = 0; time < 5; time += 1) {
          // Whichever comes second may find its path changed, and is then refused with nothing done.
          await Promise.allSettled([
            project.rename(outer, `outer${round}-${time}`),
            project.rename(inner, `inner${time}`),
            project.rename(file.id, `typed${time}.adoc`),
          ]);
        }
      });
      await project.remove(outer);
    }
  });

  it('creates files where their folder is by then, while it is renamed again and again', async () => {
    const folder = await project.addFolder(project.rootId, '/growing');
    for (let round = 0; round < ROUNDS; round += 1) {
      const renaming = (async () => {
        for (let time = 0; time < 5; time += 1) await project.rename(folder, `growing${round}-${time}`);
      })();
      const created = await Promise.all(Array.from({ length: 20 }, (_, index) => project.create(folder, `new${round}-${index}.adoc`, TITLE)));
      await renaming;

      expect(await Promise.all(created.map((id) => project.textOnDisk(id)))).toEqual(created.map(() => TITLE));
      expect(await project.differences()).toEqual({ orphans: [], missing: [] });
    }
    await project.remove(folder);
  });

  it('leaves no difference between disk and tree when files are created in a folder that is deleted or whose parent is renamed', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const outer = await project.addFolder(project.rootId, `/shelf${round}`);
      const inner = await project.addFolder(outer, `/shelf${round}/inner`);

      const created = await Promise.all([...createTen(inner, 'early'), project.rename(outer, `shelf${round}-b`).then(() => outer)]);
      expect(created).toHaveLength(11);
      expect(await project.differences()).toEqual({ orphans: [], missing: [] });

      // Whatever comes after the folder is gone is refused.
      const creating = Promise.allSettled(createTen(inner, 'late'));
      await project.remove(outer);
      await creating;
      expect(await project.pathOf(inner)).toBeNull();
      expect(await project.differences()).toEqual({ orphans: [], missing: [] });
    }
  });

  it('keeps every file when the database loses the rename of a folder into which others create files', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const folder = await project.addFolder(project.rootId, `/busy${round}`);
      const inner = await project.addFolder(folder, `/busy${round}/inner`);
      const old = [await project.addFile(folder, `/busy${round}/a.adoc`, TITLE), await project.addFile(inner, `/busy${round}/inner/b.adoc`, TITLE)];

      const renaming = expect(project.rename(folder, `idle${round}`, project.filesThatLoseTheDatabase())).rejects.toThrow();
      // Those created while the connection is lost fail, with nothing left of them.
      const created = await Promise.allSettled(createTen(folder, 'new'));
      await renaming;

      expect(await Promise.all(old.map((file) => project.textOnDisk(file.id)))).toEqual([TITLE, TITLE]);
      for (const one of created) if (one.status === 'fulfilled') expect(await project.textOnDisk(one.value)).toBe(TITLE);
      expect(await project.differences()).toEqual({ orphans: [], missing: [] });
      await project.remove(folder);
    }
  });

  describe('when the API dies while it deletes', () => {
    // Each death starts a process.
    const deaths = Math.ceil(ROUNDS / 3);

    it.each([
      ['before the files are set aside', 0],
      ['before the deletion is saved', 1],
    ])('%s, keeps every file and every word', async (step, setAside) => {
      for (let round = 0; round < deaths; round += 1) {
        const { folder, file } = await folderToDelete(`kept${setAside}-${round}`);
        for (const doomed of [file.id, folder]) {
          await typeDuring(file, async () => {
            expect(await project.removeAndDie(doomed, step)).toBe('');
            expect(await project.setAside()).toBe(setAside);
            expect(await project.settle()).toEqual({ putBack: setAside, removed: 0 });
          });
        }
        await project.remove(folder);
      }
    });

    it('and is away so long that the text is written anew, keeps every file and every word', async () => {
      const { folder, file } = await folderToDelete('away');
      await typeDuring(file, async () => {
        expect(await project.removeAndDie(folder, 'before the deletion is saved')).toBe('');
        await new Promise((resolve) => setTimeout(resolve, 7000));
        expect(await project.settle()).toEqual({ putBack: 1, removed: 0 });
      });
      await project.remove(folder);
    });

    it.each(['before the files are removed', 'while the files are removed'])('%s, leaves nothing', async (step) => {
      for (let round = 0; round < deaths; round += 1) {
        const { folder, file } = await folderToDelete(`gone${round}`);
        for (const doomed of [file.id, folder]) {
          expect(await project.removeAndDie(doomed, step)).toBe('');
          expect(await project.pathOf(doomed)).toBeNull();
          // A single file is gone at once.
          const isGone = doomed === file.id && step === 'while the files are removed';
          expect(await project.settle()).toEqual({ putBack: 0, removed: isGone ? 0 : 1 });
          expect(await project.differences()).toEqual({ orphans: [], missing: [] });
          expect(await project.setAside()).toBe(0);
        }
      }
    });
  });
});
