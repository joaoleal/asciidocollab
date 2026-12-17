import { FilePath } from '@asciidocollab/domain';
import * as Y from 'yjs';
import { applyEditsToDocument, readDocumentContent, replaceDocumentContent } from '../src/apply-edits';
import { rememberedLineEnding, rememberLineEnding, settleLineEndings } from '../src/line-endings';
import { persistedDocumentFixture } from './helpers/persisted-document';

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

  it('leaves files with Unix line endings as they are', async () => {
    await withProject('one\ntwo\n', async (project) => {
      await inEditor(project, typeBefore('two', 'X'));
      expect(await project.fileText('/intro.adoc')).toBe('one\nXtwo\n');
    });
  });
});

/** Saves a live state as the server did before it knew about line endings; returns a comment on "three". */
async function saveOldState(project: Fixture, content: string): Promise<Y.RelativePosition> {
  const old = new Y.Doc();
  const text = old.getText('codemirror');
  text.insert(0, content);
  const position = Y.createRelativePositionFromTypeIndex(text, content.indexOf('three'));
  await project.yjsStateStore.save(project.projectId, project.yjsStateId, Buffer.from(Y.encodeStateAsUpdate(old)));
  old.destroy();
  return position;
}

describe('opening a document that was saved with Windows line endings in its live state', () => {
  it('corrects the state, for good, before anybody sees it', async () => {
    await withProject(WINDOWS, async (project) => {
      await saveOldState(project, WINDOWS);
      const editor = await project.server.hocuspocus.openDirectConnection(project.roomName);
      try {
        expect(await project.persistedText()).toBe('one\ntwo\nthree\n');
      } finally {
        await editor.disconnect();
      }
      expect(await inEditor(project, typeBefore('three', 'X'))).toBe('one\ntwo\nXthree\n');
      expect(await project.fileText('/intro.adoc')).toBe('one\r\ntwo\r\nXthree\r\n');
    });
  });

  it('shows a lone carriage return as the line break the editor showed before', async () => {
    await withProject('one\rtwo\r\nthree\r\n', async (project) => {
      await saveOldState(project, 'one\rtwo\r\nthree\r\n');
      expect(await inEditor(project, () => undefined)).toBe('one\ntwo\nthree\n');
      expect(await project.fileText('/intro.adoc')).toBe('one\rtwo\r\nthree\r\n');
    });
  });

  it('keeps comments on the text they were made on', async () => {
    await withProject(WINDOWS, async (project) => {
      const comment = await saveOldState(project, WINDOWS);
      const editor = await project.server.hocuspocus.openDirectConnection(project.roomName);
      try {
        await editor.transact((document) => {
          const place = Y.createAbsolutePositionFromRelativePosition(comment, document);
          expect(place?.index).toBe('one\ntwo\n'.length);
        });
      } finally {
        await editor.disconnect();
      }
    });
  });

  it('remembers the line ending of a document whose file is gone', async () => {
    await withProject(WINDOWS, async (project) => {
      await saveOldState(project, WINDOWS);
      await project.fileStore.remove(project.projectId, INTRO);
      await inEditor(project, typeBefore('three', 'X'));
      expect(await project.fileText('/intro.adoc')).toBe('one\r\ntwo\r\nXthree\r\n');
    });
  });
});

const ids = (project: Fixture) => ({ projectId: project.projectId.value, yjsStateId: project.yjsStateId.value });

describe('changes the server makes in a document with Windows line endings', () => {
  it('replaces text that was found in the file, also across a line break', async () => {
    await withProject(WINDOWS, async (project) => {
      const replacements = [
        { find: 'two\r\nthree', replace: 'two\r\nand three' },
        { find: 'one\n', replace: 'first\n' },
      ];
      expect(await applyEditsToDocument(project.server.hocuspocus, { ...ids(project), replacements })).toBe(2);
      expect(await project.persistedText()).toBe('first\ntwo\nand three\n');
      expect(await project.fileText('/intro.adoc')).toBe('first\r\ntwo\r\nand three\r\n');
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
    expect(settleLineEndings(document)).toBe(false);
    rememberLineEnding(document, 'one\ntwo\n');
    rememberLineEnding(document, 'a single line');
    expect(Y.encodeStateAsUpdate(document)).toEqual(before);
  });

  it('is settled quickly in a long document', () => {
    const document = new Y.Doc();
    document.getText('codemirror').insert(0, 'a line of text\r\n'.repeat(20_000));
    const start = performance.now();
    expect(settleLineEndings(document)).toBe(true);
    expect(performance.now() - start).toBeLessThan(5000);
    expect(document.getText('codemirror').toString()).toBe('a line of text\n'.repeat(20_000));
    expect(rememberedLineEnding(document)).toBe('\r\n');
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
});
