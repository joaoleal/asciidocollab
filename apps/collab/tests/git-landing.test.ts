import { FilePath } from '@asciidocollab/domain';
import { replaceDocumentContent } from '../src/apply-edits';
import { flushProjectWritebacks } from '../src/flush-writebacks';
import { editInSession, persistedDocumentFixture } from './helpers/persisted-document';
import { waitUntil } from './helpers/wait-until';

const BEFORE = '= Guide\n\nIntroduction\n\nClosing words\n';
const AFTER = '= Guide\n\nIntroduction from the remote\n\nClosing words\n';
const INTRO = FilePath.create('/intro.adoc');

/**
 * A git operation on the fixture's document, which a person has open: the test says when git is at work
 * in the files, when it has put its result there, and when that result is landed.
 */
async function openDocumentDuringGit() {
  let gitAtWork = false;
  const fixture = await persistedDocumentFixture({ isChangingContent: async () => gitAtWork });
  await editInSession(fixture.server, fixture.roomName, (text) => text.insert(0, BEFORE));
  const editor = await fixture.server.hocuspocus.openDirectConnection(fixture.roomName);
  const { hocuspocus } = fixture.server;
  const projectId = fixture.projectId.value;

  return {
    ...fixture,
    editor,
    async shown() {
      let text = '';
      await editor.transact((document) => {
        text = document.getText('codemirror').toString();
      });
      return text;
    },
    /** Types at the end of the line that holds `line`. */
    async typeAfter(line: string, typed: string) {
      await editor.transact((document) => {
        const text = document.getText('codemirror');
        text.insert(text.toString().indexOf(line) + line.length, typed);
      });
    },
    /** Lets every write-back that was due happen. */
    letWritebacksRun: () => new Promise((resolve) => setTimeout(resolve, 120)),
    startGit: () => {
      gitAtWork = true;
    },
    endGit: () => {
      gitAtWork = false;
    },
    gitWrites: (content: string) => fixture.fileStore.write(fixture.projectId, INTRO, Buffer.from(content, 'utf8')),
    gitRemoves: () => fixture.fileStore.remove(fixture.projectId, INTRO),
    /** Lands the result exactly as the git worker does: the file first, then the document. */
    async land(content: string, base?: string) {
      await fixture.fileStore.write(fixture.projectId, INTRO, Buffer.from(content, 'utf8'));
      await replaceDocumentContent(hocuspocus, { projectId, yjsStateId: fixture.yjsStateId.value, content, base }, fixture.persistence);
    },
    flush: (forRunningGitAction: boolean) =>
      flushProjectWritebacks(hocuspocus, { projectId, forRunningGitAction }, fixture.persistence),
    async cleanup() {
      await editor.disconnect();
      await fixture.cleanup();
    },
  };
}

describe('typing in an open document between git finishing and its result reaching the document', () => {
  it.each([
    ['on a line git did not touch', 'Closing words', '= Guide\n\nIntroduction from the remote\n\nClosing words typed\n'],
    ['on the very line git changed', 'Introduction', '= Guide\n\nIntroduction from the remote typed\n\nClosing words\n'],
  ])('keeps the text %s, in the document and in the file', async (_where, line, expected) => {
    const project = await openDocumentDuringGit();
    try {
      project.startGit();
      await project.gitWrites(AFTER);
      await project.typeAfter(line, ' typed');

      await project.land(AFTER, BEFORE);

      expect(await project.shown()).toBe(expected);
      expect(await project.fileText('/intro.adoc')).toBe(expected);
      expect(await project.persistedText()).toBe(expected);
    } finally {
      await project.cleanup();
    }
  });

  it('does not let a save of the open document undo what git put in the file', async () => {
    const project = await openDocumentDuringGit();
    try {
      project.startGit();
      await project.gitWrites(AFTER);
      await project.typeAfter('Closing words', ' typed');
      await waitUntil(async () => {
        const persisted = await project.persistedText();
        return persisted?.includes('Closing words typed') ?? false;
      });
      await project.letWritebacksRun();

      expect(await project.fileText('/intro.adoc')).toBe(AFTER);
      expect(await project.persistedText()).toContain('Closing words typed'); // safe all the same
    } finally {
      await project.cleanup();
    }
  });

  it('does not bring back a file git has just removed', async () => {
    const project = await openDocumentDuringGit();
    try {
      project.startGit();
      await project.gitRemoves();
      await project.typeAfter('Closing words', ' typed');
      await project.letWritebacksRun();

      expect(await project.fileText('/intro.adoc')).toBeNull();
    } finally {
      await project.cleanup();
    }
  });

  it('writes the file once git is done, also for a document git did not change and nobody has open any more', async () => {
    const project = await openDocumentDuringGit();
    try {
      project.startGit();
      await project.typeAfter('Closing words', ' typed');
      await project.editor.disconnect();
      expect(await project.fileText('/intro.adoc')).toBe(BEFORE);

      project.endGit();
      await waitUntil(async () => (await project.fileText('/intro.adoc')) !== BEFORE);

      expect(await project.fileText('/intro.adoc')).toContain('Closing words typed');
    } finally {
      await project.cleanup();
    }
  });

  it('keeps text whose author closed the document before the result arrived', async () => {
    const project = await openDocumentDuringGit();
    try {
      project.startGit();
      await project.gitWrites(AFTER);
      await project.typeAfter('Closing words', ' typed');
      await project.editor.disconnect();
      expect(project.server.hocuspocus.documents.has(project.roomName)).toBe(false);

      await project.land(AFTER, BEFORE);

      expect(await project.persistedText()).toBe('= Guide\n\nIntroduction from the remote\n\nClosing words typed\n');
      expect(await project.fileText('/intro.adoc')).toBe('= Guide\n\nIntroduction from the remote\n\nClosing words typed\n');
    } finally {
      await project.cleanup();
    }
  });

  it('lands the same result only once when the landing is repeated', async () => {
    const project = await openDocumentDuringGit();
    try {
      project.startGit();
      await project.typeAfter('Closing words', ' typed');
      await project.land(AFTER, BEFORE);
      await project.typeAfter('= Guide', ' and more');

      await project.land(AFTER, BEFORE);

      expect(await project.shown()).toBe('= Guide and more\n\nIntroduction from the remote\n\nClosing words typed\n');
    } finally {
      await project.cleanup();
    }
  });

  it('lands the same change again after somebody took it back by hand', async () => {
    const project = await openDocumentDuringGit();
    try {
      await project.land(AFTER, BEFORE);
      await project.editor.transact((document) => {
        const text = document.getText('codemirror');
        text.delete(0, text.length);
        text.insert(0, BEFORE);
      });

      await project.land(AFTER, BEFORE);

      expect(await project.shown()).toBe(AFTER);
    } finally {
      await project.cleanup();
    }
  });
});

// An out-of-date live state that nobody typed into (the file was saved some other way since) is not an
// edit: what git worked from is the file, and the document simply becomes the result.
it('replaces a document nobody has open when its stored state is older than the file git worked from', async () => {
  const fixture = await persistedDocumentFixture();
  try {
    await editInSession(fixture.server, fixture.roomName, (text) => text.insert(0, 'an older text\n'));

    await replaceDocumentContent(
      fixture.server.hocuspocus,
      { projectId: fixture.projectId.value, yjsStateId: fixture.yjsStateId.value, content: AFTER, base: BEFORE },
      fixture.persistence,
    );

    expect(await fixture.persistedText()).toBe(AFTER);
  } finally {
    await fixture.cleanup();
  }
});

describe('flushing while git is at work', () => {
  it('writes for the git action that holds the project, and for nobody else', async () => {
    const project = await openDocumentDuringGit();
    try {
      project.startGit();
      await project.typeAfter('Closing words', ' typed');

      await project.flush(false);
      expect(await project.fileText('/intro.adoc')).toBe(BEFORE);

      await project.flush(true);
      expect(await project.fileText('/intro.adoc')).toContain('Closing words typed');
    } finally {
      await project.cleanup();
    }
  });
});

/** Records the order in which a write is announced, git is looked up, and the file is written. */
async function recordedDocument(options: { gitAtWork?: boolean; announcingFails?: boolean } = {}) {
  const steps: string[] = [];
  const fixture = await persistedDocumentFixture(
    {
      isChangingContent: async () => {
        steps.push('looked');
        return options.gitAtWork === true;
      },
    },
    {
      async during(_projectId, write) {
        if (options.announcingFails) throw new Error('the database is away');
        steps.push('announced');
        const result = await write();
        steps.push('over');
        return result;
      },
      areFinished: async () => true,
    },
  );
  const write = fixture.fileStore.write.bind(fixture.fileStore);
  fixture.fileStore.write = async (...content) => {
    steps.push('written');
    return write(...content);
  };
  return { ...fixture, steps };
}

describe('telling git about a write to the file', () => {
  it('announces it before looking whether git is at work, until the file is written', async () => {
    const project = await recordedDocument();
    try {
      await editInSession(project.server, project.roomName, (text) => text.insert(0, BEFORE));

      expect(project.steps.slice(0, 4)).toEqual(['announced', 'looked', 'written', 'over']);
    } finally {
      await project.cleanup();
    }
  });

  it('is over without a write when git is at work, and the text waits', async () => {
    const project = await recordedDocument({ gitAtWork: true });
    try {
      await editInSession(project.server, project.roomName, (text) => text.insert(0, BEFORE));

      expect(project.steps.slice(0, 3)).toEqual(['announced', 'looked', 'over']);
      expect(await project.fileStore.read(project.projectId, INTRO)).toBeNull();
      expect(await project.persistedText()).toBe(BEFORE);
    } finally {
      await project.cleanup();
    }
  });

  it('saves the text also when git can not be told', async () => {
    const project = await recordedDocument({ announcingFails: true });
    try {
      await editInSession(project.server, project.roomName, (text) => text.insert(0, BEFORE));

      expect(await project.fileText('/intro.adoc')).toBe(BEFORE);
    } finally {
      await project.cleanup();
    }
  });
});
