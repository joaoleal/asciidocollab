import { Server, type Extension } from '@hocuspocus/server';
import pino from 'pino';
import * as Y from 'yjs';
import { AgentGrantId, ProjectId, RecordRevisionUseCase, UserId, YjsStateId, textBefore } from '@asciidocollab/domain';
import type { Clock, LiveDocumentKey } from '@asciidocollab/domain';
import { InMemoryRevisionJournalStore } from '@asciidocollab/infrastructure';
import { RevisionRecorderExtension, authorOf, editsFromDelta } from '../../src/extensions/revision-recorder';
import { YjsLiveDocumentGateway, roomNameOf } from '../../src/yjs-live-document-gateway';

const document: LiveDocumentKey = {
  projectId: ProjectId.create('770e8400-e29b-41d4-a716-446655440003'),
  yjsStateId: YjsStateId.create('11111111-e29b-41d4-a716-446655440111'),
};
const userId = UserId.create('550e8400-e29b-41d4-a716-446655440001');
const grantId = AgentGrantId.create('550e8400-e29b-41d4-a716-446655440002');

describe('editsFromDelta', () => {
  it('turns retains, deletes and inserts into edits on the text before the change, with what each removed', () => {
    expect(editsFromDelta([{ retain: 2 }, { delete: 3 }, { insert: 'xy' }, { retain: 4 }, { insert: 'z' }, { delete: 1 }], 'abcd')).toEqual([
      { from: 2, to: 5, insert: 'xy', removed: 'abc' },
      { from: 9, to: 10, insert: 'z', removed: 'd' },
    ]);
  });

  it('ignores embedded objects and empty operations', () => {
    expect(editsFromDelta([{ insert: { image: true } }, { delete: 0 }], '')).toEqual([]);
  });
});

describe('authorOf', () => {
  it('names the signed-in person of a connection', () => {
    expect(authorOf({ source: 'connection', connection: { context: { userId: userId.value } } })).toEqual({ kind: 'user', userId, grantId: null });
  });

  it('names an agent from a gateway write', () => {
    expect(authorOf({ source: 'local', context: { liveAttribution: { userId, grantId, agentName: 'Bot' } } })).toEqual({ kind: 'agent', userId, grantId });
  });

  it('names a person from a gateway write without a grant', () => {
    expect(authorOf({ source: 'local', context: { liveAttribution: { userId, grantId: null, agentName: null } } })).toEqual({
      kind: 'user',
      userId,
      grantId: null,
    });
  });

  it('names nobody for a server-side change, a connection without a person, or no origin', () => {
    expect(authorOf({ source: 'local', context: {} })).toBeNull();
    expect(authorOf({ source: 'connection', connection: { context: {} } })).toBeNull();
    expect(authorOf({ source: 'redis' })).toBeNull();
    expect(authorOf(null)).toBeNull();
  });
});

/** A server with the recorder, over a journal at a fixed time. */
function recorderWorld() {
  const now = new Date('2026-12-20T12:00:00.000Z');
  const clock: Clock = { now: () => new Date(now) };
  const journal = new InMemoryRevisionJournalStore();
  const recorder = new RevisionRecorderExtension({ recordRevision: new RecordRevisionUseCase(journal, clock), logger: pino({ level: 'silent' }) });
  const presence: Extension = { async onLoadDocument() {} };
  const server = new Server({ port: 0, extensions: [presence, recorder] });
  const gateway = new YjsLiveDocumentGateway(server.hocuspocus, { load: async () => null });
  return { server, journal, gateway, now };
}

describe('RevisionRecorderExtension', () => {
  it('journals an agent write as its own revision with its author', async () => {
    const world = recorderWorld();
    try {
      const base = await world.journal.current(document, world.now);
      await world.gateway.transact(document, { userId, grantId, agentName: 'Bot' }, (live) => live.replace({ from: 0, to: 0 }, 'hello'));
      const since = await world.journal.since(document, base.value, world.now);
      expect(since.kind === 'revisions' && since.revisions.map((revision) => [revision.author, revision.edits])).toEqual([
        [{ kind: 'agent', userId, grantId }, [{ from: 0, to: 0, insert: 'hello', removed: '' }]],
      ]);
    } finally {
      await world.server.destroy();
    }
  });

  it('journals enough to tell the text before any later change, whoever made it and however it was put together', async () => {
    const world = recorderWorld();
    const attribution = { userId, grantId: null, agentName: null };
    const editor = await world.server.hocuspocus.openDirectConnection(roomNameOf(document));
    try {
      await world.gateway.transact(document, attribution, (live) => live.replace({ from: 0, to: 0 }, 'one two three four'));
      const base = await world.journal.current(document, world.now);
      await world.gateway.transact(document, attribution, (live) => {
        live.replace({ from: 14, to: 18 }, '4');
        live.replace({ from: 2, to: 9 }, 'X');
        live.replace({ from: 1, to: 4 }, '');
      });
      const offline = new Y.Doc();
      const live = world.server.hocuspocus.documents.get(roomNameOf(document));
      const text = await world.gateway.transact(document, null, (now) => now.text());
      if (live === undefined) throw new Error('not loaded');
      Y.applyUpdate(offline, Y.encodeStateAsUpdate(live));
      offline.getText('codemirror').delete(0, 3);
      offline.getText('codemirror').insert(1, 'typed');
      offline.getText('codemirror').delete(2, 2);
      Y.applyUpdate(live, Y.encodeStateAsUpdate(offline), { source: 'connection', connection: { context: { userId: userId.value } } });
      expect(live.getText('codemirror').toString()).not.toBe(text);

      const since = await world.journal.since(document, base.value, world.now);
      if (since.kind !== 'revisions') throw new Error('no revisions');
      expect(textBefore(live.getText('codemirror').toString(), since.revisions.map((revision) => revision.edits))).toBe('one two three four');
    } finally {
      await editor.disconnect();
      await world.server.destroy();
    }
  });

  it('drops the journal on a change nobody can be named for', async () => {
    const world = recorderWorld();
    const connection = await world.server.hocuspocus.openDirectConnection(roomNameOf(document));
    try {
      const base = await world.journal.current(document, world.now);
      await connection.transact((live) => live.getText('codemirror').insert(0, 'rewritten'));
      const since = await world.journal.since(document, base.value, world.now);
      expect(since.kind).toBe('too_old');
    } finally {
      await connection.disconnect();
      await world.server.destroy();
    }
  });

  it('records nothing for presence rooms', async () => {
    const world = recorderWorld();
    const connection = await world.server.hocuspocus.openDirectConnection(`presence/${document.projectId.value}`);
    try {
      await connection.transact((live) => live.getText('codemirror').insert(0, 'x'));
      expect(await world.journal.journaled()).toEqual([]);
    } finally {
      await connection.disconnect();
      await world.server.destroy();
    }
  });

  it('logs a journal write that fails instead of throwing into the transaction', async () => {
    const failing = { execute: () => Promise.reject(new Error('journal down')) };
    const logger = pino({ level: 'silent' });
    const errors: unknown[] = [];
    logger.error = (...arguments_: unknown[]) => {
      errors.push(arguments_[0]);
    };
    const recorder = new RevisionRecorderExtension({ recordRevision: failing, logger });
    const server = new Server({ port: 0, extensions: [recorder] });
    const connection = await server.hocuspocus.openDirectConnection(roomNameOf(document));
    try {
      await connection.transact((live) => live.getText('codemirror').insert(0, 'x'));
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(errors).toHaveLength(1);
    } finally {
      await connection.disconnect();
      await server.destroy();
    }
  });
});
