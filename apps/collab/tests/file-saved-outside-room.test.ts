import { createRequire } from 'node:module';
import type { Logger } from 'pino';

// Native ESM: `pino` is mocked before the units under test load, so the warning the write-back gives
// when it keeps a file is read from genuine pino output.
const mockLines: string[] = [];
const mockRequireCjs = createRequire(import.meta.url);
const mockRealPino: (options: unknown, stream: unknown) => Logger = mockRequireCjs('pino');

jest.unstable_mockModule('pino', () => ({
  __esModule: true,
  default: (options: unknown) => mockRealPino(options, { write: (chunk: string) => mockLines.push(chunk) }),
}));

const { FilePath, UserId, AgentGrantId, textVersion } = await import('@asciidocollab/domain');
const { persistedDocumentFixture } = await import('./helpers/persisted-document');
const { YjsLiveDocumentGateway } = await import('../src/yjs-live-document-gateway');
const { readDocumentContent, replaceDocumentContent } = await import('../src/apply-edits');
const Y = await import('yjs');
const { RevisionRecorderExtension } = await import('../src/extensions/revision-recorder');

const INTRO = FilePath.create('/intro.adoc');
const FIRST = '= Guide\n\nThe first draft.\n';
const SAVED = '= Guide\n\nWhat the person saved.\n';
const AGENT = {
  userId: UserId.create('550e8400-e29b-41d4-a716-446655440001'),
  grantId: AgentGrantId.create('550e8400-e29b-41d4-a716-446655440004'),
  agentName: 'Helper',
};

/** What the revision journal was told: the author of each change, null for a change nobody made. */
const journaled: unknown[] = [];

/**
 * A document an agent has read once, so that its live state is saved, and nobody has open.
 *
 * @param gitAtWork - Says whether git is at work in the project's files.
 */
async function documentAnAgentRead(gitAtWork: () => boolean = () => false) {
  const recorder = new RevisionRecorderExtension({
    recordRevision: { execute: async ({ author }) => { journaled.push(author); return null; } },
    logger: mockRealPino({ level: 'silent' }, { write: () => undefined }),
  });
  const fixture = await persistedDocumentFixture({ isChangingContent: async () => gitAtWork() }, undefined, [recorder]);
  await fixture.fileStore.write(fixture.projectId, INTRO, Buffer.from(FIRST, 'utf8'));
  const gateway = new YjsLiveDocumentGateway(fixture.server.hocuspocus, fixture.yjsStateStore, fixture.persistence);
  const key = { projectId: fixture.projectId, yjsStateId: fixture.yjsStateId };
  const read = () => gateway.transact(key, null, (live) => live.text());
  expect(await read()).toBe(FIRST);
  expect(await fixture.persistedText()).toBe(FIRST);
  expect(fixture.server.hocuspocus.documents.has(fixture.roomName)).toBe(false);
  return {
    ...fixture,
    gateway,
    key,
    read,
    /** Saves the file as `PUT …/content` does: straight into the file store. */
    personSaves: (text: string) => fixture.fileStore.write(fixture.projectId, INTRO, Buffer.from(text, 'utf8')),
    /** Appends to the live text as an accepted agent suggestion does. */
    agentAppends: (text: string) =>
      gateway.transact(key, AGENT, (live) => {
        const end = live.text().length;
        live.replace({ from: end, to: end }, text);
      }),
  };
}

/** The warnings written since the test began, parsed. */
function warnings(): { level: number; msg: string; documentName?: string }[] {
  return mockLines.map((line) => JSON.parse(line)).filter((record) => record.level >= 40);
}

beforeEach(() => {
  mockLines.length = 0;
  journaled.length = 0;
});

describe('a file saved while its collaborative document is dormant', () => {
  it('is what the next agent read sees, not the older saved live state', async () => {
    const project = await documentAnAgentRead();
    try {
      await project.personSaves(SAVED);

      expect(await project.read()).toBe(SAVED);
    } finally {
      await project.cleanup();
    }
  });

  it('survives an agent change accepted afterwards, which lands on top of it', async () => {
    const project = await documentAnAgentRead();
    try {
      await project.personSaves(SAVED);

      await project.agentAppends('\nThe agent added this.\n');

      const expected = `${SAVED}\nThe agent added this.\n`;
      expect(await project.fileText('/intro.adoc')).toBe(expected);
      expect(await project.persistedText()).toBe(expected);
    } finally {
      await project.cleanup();
    }
  });

  it('reaches the room as a change nobody made, so agents holding a version of the older text read again', async () => {
    const project = await documentAnAgentRead();
    try {
      await project.agentAppends('More.\n');
      expect(journaled).toEqual([expect.objectContaining({ kind: 'agent' })]);

      await project.personSaves(SAVED);
      await project.agentAppends('Later.\n');

      expect(journaled).toEqual([expect.objectContaining({ kind: 'agent' }), null, expect.objectContaining({ kind: 'agent' })]);
    } finally {
      await project.cleanup();
    }
  });

  it('is left to git\'s landing while git is at work, which brings its result into the document', async () => {
    let gitAtWork = false;
    const project = await documentAnAgentRead(() => gitAtWork);
    try {
      gitAtWork = true;
      await project.personSaves(SAVED);

      expect(await project.read()).toBe(FIRST);
    } finally {
      await project.cleanup();
    }
  });

  it('is what the internal read of a dormant document answers, by answering nothing live', async () => {
    const project = await documentAnAgentRead();
    try {
      await project.personSaves(SAVED);

      const live = await readDocumentContent(
        project.server.hocuspocus,
        project.yjsStateStore,
        { projectId: project.projectId.value, yjsStateId: project.yjsStateId.value },
        project.persistence,
      );

      expect(live).toBeNull();
    } finally {
      await project.cleanup();
    }
  });

  it('keeps the live state as it was when the file did not change, as after git held its write', async () => {
    const project = await documentAnAgentRead();
    try {
      await project.agentAppends('More.\n');

      expect(await project.read()).toBe(`${FIRST}More.\n`);
      expect(await project.fileText('/intro.adoc')).toBe(`${FIRST}More.\n`);
    } finally {
      await project.cleanup();
    }
  });
});

describe('a file saved under a room that is loaded', () => {
  it('is merged with what the room typed by the room\'s write-back, so neither is lost', async () => {
    const project = await documentAnAgentRead();
    const editor = await project.server.hocuspocus.openDirectConnection(project.roomName);
    try {
      await project.personSaves(SAVED);
      await editor.transact((document) => document.getText('codemirror').insert(0, 'Typed. '));
      await editor.disconnect();

      expect(await project.fileText('/intro.adoc')).toBe(`Typed. ${SAVED}`);
      expect(warnings()).toEqual([]);
      // The next load finds the file and its document in step: both hold the two changes.
      expect(await project.read()).toBe(`Typed. ${SAVED}`);
    } finally {
      await editor.disconnect();
      await project.cleanup();
    }
  });

  it('is merged on every later write-back as well, never written over', async () => {
    const project = await documentAnAgentRead();
    const editor = await project.server.hocuspocus.openDirectConnection(project.roomName);
    try {
      await project.personSaves(SAVED);
      await editor.transact((document) => document.getText('codemirror').insert(0, 'Typed. '));
      await project.persistence.onStoreDocument({ documentName: project.roomName, document: editor.document! });
      await editor.transact((document) => {
        const text = document.getText('codemirror');
        text.insert(text.length, 'Later.\n');
      });
      await editor.disconnect();

      expect(await project.fileText('/intro.adoc')).toBe(`Typed. ${SAVED}Later.\n`);
    } finally {
      await editor.disconnect();
      await project.cleanup();
    }
  });
});

describe('a saved live state that holds edits its file never got, under a file that moved on', () => {
  it('keeps both texts when the room loads, and says so, since neither can be told to be the newer', async () => {
    const project = await documentAnAgentRead();
    try {
      // The live state took an edit its file never got (a write that waited for git, then the server stopped).
      const state = await project.yjsStateStore.load(project.projectId, project.yjsStateId);
      const saved = new Y.Doc();
      Y.applyUpdate(saved, state!);
      const text = saved.getText('codemirror');
      text.insert(text.length, 'Mine.\n');
      await project.yjsStateStore.save(project.projectId, project.yjsStateId, Buffer.from(Y.encodeStateAsUpdate(saved)));
      saved.destroy();
      await project.personSaves(SAVED);

      const merged = await project.read();

      expect(merged).toBe('= Guide\n\nThe first draft.\nMine.\nWhat the person saved.\n');
      expect(warnings()).toEqual([
        expect.objectContaining({ level: 50, documentName: project.roomName, msg: expect.stringContaining('both') }),
      ]);
      expect(await project.fileText('/intro.adoc')).toBe(merged);
    } finally {
      await project.cleanup();
    }
  });
});

describe('a save the API hands over to the collaboration server', () => {
  it('lands in the room an agent holds open and goes into the file byte for byte, before the call returns', async () => {
    const project = await documentAnAgentRead();
    const editor = await project.server.hocuspocus.openDirectConnection(project.roomName);
    try {
      const savedBytes = '= Guide\r\n\r\nWhat the person saved.\n';
      await replaceDocumentContent(
        project.server.hocuspocus,
        { projectId: project.projectId.value, yjsStateId: project.yjsStateId.value, content: savedBytes, saved: true },
        project.persistence,
      );

      expect(await project.fileText('/intro.adoc')).toBe(savedBytes);
      expect(editor.document!.getText('codemirror').toString()).toBe(SAVED);

      // The room knows the bytes its file holds, so what it types next is written, not refused.
      await editor.transact((document) => document.getText('codemirror').insert(0, 'Typed. '));
      await editor.disconnect();
      expect(await project.fileText('/intro.adoc')).toBe(`Typed. ${savedBytes}`);
      expect(warnings()).toEqual([]);
    } finally {
      await editor.disconnect();
      await project.cleanup();
    }
  });

  it('waits for git like any other write, with the text safe in the saved live state', async () => {
    let gitAtWork = false;
    const project = await documentAnAgentRead(() => gitAtWork);
    try {
      gitAtWork = true;
      await replaceDocumentContent(
        project.server.hocuspocus,
        { projectId: project.projectId.value, yjsStateId: project.yjsStateId.value, content: SAVED, saved: true },
        project.persistence,
      );

      expect(await project.fileText('/intro.adoc')).toBe(FIRST);
      expect(await project.persistedText()).toBe(SAVED);
      expect(project.persistence.isHeld(project.roomName)).toBe(true);
    } finally {
      await project.cleanup();
    }
  });
});

describe('a save made against the text the person loaded', () => {
  it('is refused with the live version, nothing changed or written, when an agent changed the text since', async () => {
    const project = await documentAnAgentRead();
    try {
      await project.agentAppends('The agent added this.\n');
      const agentText = `${FIRST}The agent added this.\n`;

      const outcome = await replaceDocumentContent(
        project.server.hocuspocus,
        { projectId: project.projectId.value, yjsStateId: project.yjsStateId.value, content: SAVED, saved: true, baseVersion: textVersion(FIRST) },
        project.persistence,
      );

      expect(outcome).toEqual({ kind: 'changed', version: textVersion(agentText) });
      expect(await project.read()).toBe(agentText);
      expect(await project.fileText('/intro.adoc')).toBe(agentText);
    } finally {
      await project.cleanup();
    }
  });

  it('lands, and goes into the file, when the live text is still the one loaded, whatever its line breaks', async () => {
    const project = await documentAnAgentRead();
    try {
      const outcome = await replaceDocumentContent(
        project.server.hocuspocus,
        { projectId: project.projectId.value, yjsStateId: project.yjsStateId.value, content: SAVED, saved: true, baseVersion: textVersion(FIRST.replaceAll('\n', '\r\n')) },
        project.persistence,
      );

      expect(outcome).toEqual({ kind: 'applied' });
      expect(await project.read()).toBe(SAVED);
      expect(await project.fileText('/intro.adoc')).toBe(SAVED);
    } finally {
      await project.cleanup();
    }
  });

  it('is confirmed when offered again after it landed, though the text it was loaded from is gone', async () => {
    const project = await documentAnAgentRead();
    try {
      const save = { projectId: project.projectId.value, yjsStateId: project.yjsStateId.value, content: SAVED, saved: true, baseVersion: textVersion(FIRST) };
      await replaceDocumentContent(project.server.hocuspocus, save, project.persistence);

      const again = await replaceDocumentContent(project.server.hocuspocus, save, project.persistence);

      expect(again).toEqual({ kind: 'applied' });
      expect(await project.read()).toBe(SAVED);
    } finally {
      await project.cleanup();
    }
  });
});
