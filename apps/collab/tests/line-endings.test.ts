import { FilePath, textVersion } from '@asciidocollab/domain';
import * as Y from 'yjs';
import { applyEditsToDocument, readDocumentContent, replaceDocumentContent } from '../src/apply-edits';
import { rememberedLineEnding, rememberLineEnding } from '../src/line-endings';
import { persistedDocumentFixture } from './helpers/persisted-document';
import { waitUntil } from './helpers/wait-until';

const INTRO = FilePath.create('/intro.adoc');
const WINDOWS = 'one\r\ntwo\r\nthree\r\n';

type Fixture = Awaited<ReturnType<typeof persistedDocumentFixture>>;

/** Opens the document as an editor does and makes one change, given what the editor shows. */
async function inEditor(project: Fixture, change: (text: Y.Text, shown: string) => void): Promise<string> {
  const editor = await project.server.hocuspocus.openDirectConnection(project.roomName);
  let shown = '';
  try {
    await editor.transact((document) => {
      const text = document.getText('codemirror');
      // CodeMirror splits a text into lines at any line break, and counts each break as one character.
      shown = text.toString().split(/\r\n?|\n/).join('\n');
      change(text, shown);
      shown = text.toString();
    });
  } finally {
    await editor.disconnect();
  }
  return shown;
}

/** Types `typed` in front of `place`, at the offset the editor has for it. */
function typeBefore(place: string, typed: string) {
  return (text: Y.Text, shown: string) => text.insert(shown.indexOf(place), typed);
}

/** A project whose document holds `file`, as it was before anybody opened it. */
async function projectWith(file: string): Promise<Fixture> {
  const project = await persistedDocumentFixture();
  await project.fileStore.write(project.projectId, INTRO, Buffer.from(file, 'utf8'));
  return project;
}

async function withProject(file: string, run: (project: Fixture) => Promise<void>): Promise<void> {
  const project = await projectWith(file);
  try {
    await run(project);
  } finally {
    await project.cleanup();
  }
}

describe('editing a file with Windows line endings', () => {
  it('puts typed text where the editor shows it and keeps every line ending', async () => {
    await withProject(WINDOWS, async (project) => {
      expect(await inEditor(project, typeBefore('three', 'X'))).toBe('one\ntwo\nXthree\n');
      expect(await project.fileText('/intro.adoc')).toBe('one\r\ntwo\r\nXthree\r\n');
    });
  });

  it('does the same after the server was restarted in between', async () => {
    await withProject(WINDOWS, async (project) => {
      await inEditor(project, typeBefore('two', 'X'));
      // Every session starts from what was saved, as after a restart.
      await inEditor(project, typeBefore('three', 'a new line\n'));
      expect(await project.persistedText()).toBe('one\nXtwo\na new line\nthree\n');
      expect(await project.fileText('/intro.adoc')).toBe('one\r\nXtwo\r\na new line\r\nthree\r\n');
    });
  });

  it('remembers the line ending when everything was cut, saved, and pasted back', async () => {
    await withProject(WINDOWS, async (project) => {
      await inEditor(project, (text) => text.delete(0, text.length));
      expect(await project.fileText('/intro.adoc')).toBe('');
      await inEditor(project, (text) => text.insert(0, 'one\ntwo\n'));
      expect(await project.fileText('/intro.adoc')).toBe('one\r\ntwo\r\n');
    });
  });

  it('changes nothing but the edited line where the file mixes line endings', async () => {
    await withProject('one\r\ntwo\nthree\r\nfour\r\n', async (project) => {
      await inEditor(project, typeBefore('four', 'X'));
      expect(await project.fileText('/intro.adoc')).toBe('one\r\ntwo\nthree\r\nXfour\r\n');
    });
  });

  it('remembers the line ending of a document whose file is gone', async () => {
    await withProject(WINDOWS, async (project) => {
      await inEditor(project, () => undefined);
      await project.fileStore.remove(project.projectId, INTRO);
      await inEditor(project, typeBefore('three', 'X'));
      // It may be on its way back, so it is not made anew at once.
      const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 6000);
      await waitUntil(() => !project.persistence.isHeld(project.roomName));
      clock.mockRestore();
      expect(await project.fileText('/intro.adoc')).toBe('one\r\ntwo\r\nXthree\r\n');
    });
  });

  it('leaves files with Unix line endings as they are', async () => {
    await withProject('one\ntwo\n', async (project) => {
      await inEditor(project, typeBefore('two', 'X'));
      expect(await project.fileText('/intro.adoc')).toBe('one\nXtwo\n');
    });
  });
});

const ids = (project: Fixture) => ({ projectId: project.projectId.value, yjsStateId: project.yjsStateId.value });

describe('changes the server makes in a document with Windows line endings', () => {
  it('makes edits at the places found in its lines, whatever version of the line breaks was scanned', async () => {
    await withProject(WINDOWS, async (project) => {
      const edits = [
        { from: 0, to: 3, insert: 'first' },
        { from: 8, to: 8, insert: 'and ' },
      ];
      expect(await applyEditsToDocument(project.server.hocuspocus, { ...ids(project), baseVersion: textVersion(WINDOWS), edits }))
        .toEqual({ kind: 'applied', leftOut: 0 });
      expect(await project.persistedText()).toBe('first\ntwo\nand three\n');
      expect(await project.fileText('/intro.adoc')).toBe('first\r\ntwo\r\nand three\r\n');
    });
  });

  it('makes the edits in the right places of a document that holds Windows line endings itself', async () => {
    await withProject('', async (project) => {
      await inEditor(project, (text) => text.insert(0, 'a\r\nbc\r\rd\r\ne\r\n'));
      const edits = [{ from: 1, to: 2, insert: ' ' }, { from: 2, to: 3, insert: 'B' }, { from: 6, to: 7, insert: 'D' }, { from: 8, to: 9, insert: 'E' }];
      const stale = await applyEditsToDocument(project.server.hocuspocus, { ...ids(project), baseVersion: textVersion('other'), edits });
      expect(stale).toEqual({ kind: 'changed', text: 'a\nbc\n\nd\ne\n' });
      await applyEditsToDocument(project.server.hocuspocus, { ...ids(project), baseVersion: textVersion('a\nbc\n\nd\ne\n'), edits });
      expect(await project.persistedText()).toBe('a Bc\r\rD\r\nE\r\n');
    });
  });

  it('lands what git brings in without touching what was typed since, and keeps the line endings', async () => {
    await withProject(WINDOWS, async (project) => {
      const editor = await project.server.hocuspocus.openDirectConnection(project.roomName);
      try {
        await editor.transact((document) => typeBefore('three', 'typed ')(document.getText('codemirror'), 'one\ntwo\nthree\n'));
        const content = 'one\r\ntwo from git\r\nthree\r\n';
        await project.fileStore.write(project.projectId, INTRO, Buffer.from(content, 'utf8'));
        await replaceDocumentContent(project.server.hocuspocus, { ...ids(project), content, base: WINDOWS }, project.persistence);
      } finally {
        await editor.disconnect();
      }
      expect(await project.persistedText()).toBe('one\ntwo from git\ntyped three\n');
      expect(await project.fileText('/intro.adoc')).toBe('one\r\ntwo from git\r\ntyped three\r\n');
    });
  });

  it('takes over the line endings git brings in', async () => {
    await withProject(WINDOWS, async (project) => {
      await inEditor(project, typeBefore('two', 'X'));
      const content = 'one\ntwo\n';
      await project.fileStore.write(project.projectId, INTRO, Buffer.from(content, 'utf8'));
      await replaceDocumentContent(project.server.hocuspocus, { ...ids(project), content }, project.persistence);
      expect(await project.fileText('/intro.adoc')).toBe(content);
      // Also once the file itself no longer tells.
      await inEditor(project, (text) => text.delete(0, text.length));
      await inEditor(project, (text) => text.insert(0, 'a\nb\n'));
      expect(await project.fileText('/intro.adoc')).toBe('a\nb\n');
    });
  });

  it('gives the API the text as the file will hold it, with the room open or closed', async () => {
    await withProject(WINDOWS, async (project) => {
      const read = () =>
        readDocumentContent(project.server.hocuspocus, project.yjsStateStore, ids(project), project.persistence);
      const editor = await project.server.hocuspocus.openDirectConnection(project.roomName);
      try {
        await editor.transact((document) => typeBefore('three', 'X')(document.getText('codemirror'), 'one\ntwo\nthree\n'));
        expect(await read()).toBe('one\r\ntwo\r\nXthree\r\n');
      } finally {
        await editor.disconnect();
      }
      expect(await read()).toBe('one\r\ntwo\r\nXthree\r\n');
    });
  });
});

describe('what a document remembers about its file', () => {
  it('is not taken from whatever somebody put there', () => {
    const document = new Y.Doc();
    document.getMap('file').set('lineEnding', 'surprise');
    expect(rememberedLineEnding(document)).toBe('\n');
  });

  it('leaves a document alone that needs nothing', () => {
    const document = new Y.Doc();
    document.getText('codemirror').insert(0, 'one\ntwo\n');
    const before = Y.encodeStateAsUpdate(document);
    rememberLineEnding(document, 'one\ntwo\n');
    rememberLineEnding(document, 'a single line');
    expect(Y.encodeStateAsUpdate(document)).toEqual(before);
  });
});

describe('a file that waits while git is at work', () => {
  it('is written with the line endings it has by then', async () => {
    let gitAtWork = false;
    const project = await persistedDocumentFixture({ isChangingContent: async () => gitAtWork });
    try {
      await project.fileStore.write(project.projectId, INTRO, Buffer.from(WINDOWS, 'utf8'));
      const editor = await project.server.hocuspocus.openDirectConnection(project.roomName);
      gitAtWork = true;
      await editor.transact((document) => document.getText('codemirror').insert(0, 'typed\n'));
      await editor.disconnect();
      expect(await project.fileText('/intro.adoc')).toBe(WINDOWS);

      await project.fileStore.write(project.projectId, INTRO, Buffer.from('one\r\ntwo\nthree\r\n', 'utf8'));
      await project.persistence.writeHeld(project.projectId.value);
      expect(await project.fileText('/intro.adoc')).toBe('typed\r\none\r\ntwo\nthree\r\n');
    } finally {
      await project.cleanup();
    }
  });

  it('is not taken for a newer file once a save has been written after it', async () => {
    let gitAtWork = false;
    const project = await persistedDocumentFixture({ isChangingContent: async () => gitAtWork });
    await project.fileStore.write(project.projectId, INTRO, Buffer.from('a bird', 'utf8'));
    const editor = await project.server.hocuspocus.openDirectConnection(project.roomName);
    try {
      const live = project.server.hocuspocus.documents.get(project.roomName);
      if (live === undefined) throw new Error('the room is not open');
      const text = live.getText('codemirror');
      const retype = (animal: string) =>
        live.transact(() => {
          text.delete(2, text.length - 2);
          text.insert(2, animal);
        });
      gitAtWork = true;
      retype('cat');
      await waitUntil(() => project.persistence.isHeld(project.roomName));
      gitAtWork = false;
      await project.persistence.writeHeld(project.projectId.value);
      expect(await project.fileText('/intro.adoc')).toBe('a cat');

      retype('dog');
      await project.persistence.writeSaved(project.roomName, live, Buffer.from('a dog', 'utf8'));
      text.insert(5, 's');
      await editor.disconnect();

      expect(await project.fileText('/intro.adoc')).toBe('a dogs');
    } finally {
      await editor.disconnect();
      await project.cleanup();
    }
  });
});
