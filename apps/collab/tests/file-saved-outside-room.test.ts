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

const { FilePath, UserId, AgentGrantId } = await import('@asciidocollab/domain');
const { persistedDocumentFixture } = await import('./helpers/persisted-document');
const { YjsLiveDocumentGateway } = await import('../src/yjs-live-document-gateway');
const { readDocumentContent } = await import('../src/apply-edits');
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
  it('is never overwritten by the room\'s write-back, which warns and keeps the file', async () => {
    const project = await documentAnAgentRead();
    const editor = await project.server.hocuspocus.openDirectConnection(project.roomName);
    try {
      await project.personSaves(SAVED);
      await editor.transact((document) => document.getText('codemirror').insert(0, 'Typed. '));
      await editor.disconnect();

      expect(await project.fileText('/intro.adoc')).toBe(SAVED);
      expect(warnings()).toEqual([
        expect.objectContaining({ documentName: project.roomName, msg: expect.stringContaining('changed since') }),
      ]);
      // The next load takes the file: it is what everyone then works on.
      expect(await project.read()).toBe(SAVED);
    } finally {
      await editor.disconnect();
      await project.cleanup();
    }
  });
});
