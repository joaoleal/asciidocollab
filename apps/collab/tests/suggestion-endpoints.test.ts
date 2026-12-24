import type { AddressInfo } from 'node:net';
import { Server, type Extension } from '@hocuspocus/server';
import * as Y from 'yjs';
import {
  AnchorPlacesUseCase,
  CollaborativeDocumentUnavailableError,
  DeadlineExceededError,
  MAX_PLACES_TO_FOLLOW,
  ApplySuggestionsUseCase,
  ReadVersionedDocumentUseCase,
  RecordRevisionUseCase,
  ProjectId,
  UndoAcceptedChangesUseCase,
  YjsStateId,
} from '@asciidocollab/domain';
import { DECIDED_SUGGESTIONS_MAX } from '@asciidocollab/shared';
import { InMemoryRevisionJournalStore, Re2RegexEngine, SystemClock } from '@asciidocollab/infrastructure';
import pino from 'pino';
import { RevisionRecorderExtension } from '../src/extensions/revision-recorder';
import { READ_VERSIONED_PATH, startInternalEditServer } from '../src/internal-edit-server';
import { ANCHOR_PLACES_PATH, APPLY_SUGGESTIONS_PATH, parseAnchorPlacesBody, parseApplySuggestionsBody, SUGGESTION_ENDPOINTS } from '../src/suggestion-endpoints';
import { YjsLiveDocumentGateway } from '../src/yjs-live-document-gateway';

const PROJECT_ID = '770e8400-e29b-41d4-a716-446655440003';
const YJS_STATE_ID = '11111111-e29b-41d4-a716-446655440111';
const USER_ID = '550e8400-e29b-41d4-a716-446655440001';
const SUGGESTION_ID = '550e8400-e29b-41d4-a716-446655440002';
const OTHER_SUGGESTION_ID = '550e8400-e29b-41d4-a716-446655440003';
const ROOM = `${PROJECT_ID}/${YJS_STATE_ID}`;
const document = { projectId: PROJECT_ID, yjsStateId: YJS_STATE_ID };

const unused = async () => {
  throw new Error('not used here');
};

/** A collab server with the internal endpoints over it, holding one saved document nobody has open. */
async function suggestionWorld(text: string) {
  const logger = pino({ level: 'silent' });
  const states = new Map<string, Uint8Array>();
  const saved = new Y.Doc();
  saved.getText('codemirror').insert(0, text);
  states.set(ROOM, Y.encodeStateAsUpdate(saved));
  const clock = new SystemClock();
  const journal = new InMemoryRevisionJournalStore();
  const store: Extension = {
    async onLoadDocument({ documentName, document: live }) {
      const state = states.get(documentName);
      if (state !== undefined) Y.applyUpdate(live, state);
    },
    async onStoreDocument({ documentName, document: live }) {
      states.set(documentName, Y.encodeStateAsUpdate(live));
    },
  };
  const collab = new Server({
    port: 0,
    extensions: [store, new RevisionRecorderExtension({ recordRevision: new RecordRevisionUseCase(journal, clock), logger })],
  });
  const yjsStateStore = {
    load: async (projectId: ProjectId, yjsStateId: YjsStateId) => {
      const state = states.get(`${projectId.value}/${yjsStateId.value}`);
      return state === undefined ? null : Buffer.from(state);
    },
    save: async () => undefined,
    delete: async () => undefined,
    deleteAllForProject: async () => undefined,
  };
  const gateway = new YjsLiveDocumentGateway(collab.hocuspocus, yjsStateStore);
  const live = { journal, gateway, clock };
  const internal = await startInternalEditServer({
    hocuspocus: collab.hocuspocus,
    yjsStateStore,
    fileTexts: { toFileText: unused, toSharedText: unused } as never,
    projectRooms: { closeProject: async () => 0 },
    regexEngine: new Re2RegexEngine(),
    live: {
      readVersioned: new ReadVersionedDocumentUseCase(live),
      recordAgentFileActivity: { execute: unused },
      updatePresence: { execute: unused },
      readChanges: { execute: unused },
      reportSessions: { execute: unused },
      readFilePresence: { execute: unused },
      listActiveAgents: { execute: unused },
      anchorPlaces: new AnchorPlacesUseCase(live),
      applySuggestions: new ApplySuggestionsUseCase(live),
      undoAcceptedChanges: new UndoAcceptedChangesUseCase(live),
      applyAnchoredEdits: { execute: unused },
    },
    host: '127.0.0.1',
    port: 0,
    logger,
  });
  const address = internal.address() as AddressInfo;
  return {
    async post(path: string, body: unknown) {
      const response = await fetch(`http://127.0.0.1:${address.port}${path}`, { method: 'POST', body: JSON.stringify(body) });
      return { status: response.status, body: await response.json() };
    },
    async text(): Promise<string> {
      const connection = await collab.hocuspocus.openDirectConnection(ROOM);
      let content = '';
      await connection.transact((shared) => {
        content = shared.getText('codemirror').toString();
      });
      await connection.disconnect();
      return content;
    },
    async type(edit: (shared: Y.Text) => void) {
      const connection = await collab.hocuspocus.openDirectConnection(ROOM);
      await connection.transact((shared) => edit(shared.getText('codemirror')));
      await connection.disconnect();
    },
    now: () => clock.now().getTime(),
    async close() {
      await new Promise<void>((resolve) => internal.close(() => resolve()));
      await collab.destroy();
    },
  };
}

describe('the suggestion endpoints', () => {
  it('anchors places, applies suggestions to a document nobody has open, and undoes them', async () => {
    const world = await suggestionWorld('The old text.\nAnother line.\n');
    try {
      const read = await world.post(READ_VERSIONED_PATH, document);
      const anchored = await world.post(ANCHOR_PLACES_PATH, {
        ...document,
        baseVersion: read.body.version,
        places: [{ from: 4, to: 7, expected: 'old' }, { from: 14, to: 21, expected: 'Another' }],
      });
      expect(anchored).toMatchObject({ status: 200, body: { places: [{ status: 'anchored' }, { status: 'anchored' }] } });
      const [first, second] = anchored.body.places;

      // Somebody types before both places and inside the second one.
      await world.type((shared) => {
        shared.insert(14, 'Yet ');
        shared.insert(20, 'xx');
        shared.insert(0, 'Hello. ');
      });
      const attribution = { userId: USER_ID };
      const applied = await world.post(APPLY_SUGGESTIONS_PATH, {
        ...document,
        attribution,
        deadline: world.now() + 60_000,
        items: [
          { id: SUGGESTION_ID, anchor: { relPos: first.relPos }, expected: 'old', replacement: 'new' },
          { id: OTHER_SUGGESTION_ID, anchor: { relPos: second.relPos }, expected: 'Another', replacement: 'One more' },
        ],
      });
      expect(applied).toMatchObject({
        status: 200,
        body: {
          outcomes: [
            { id: SUGGESTION_ID, status: 'applied', replaced: 'old' },
            { id: OTHER_SUGGESTION_ID, status: 'changed', current: 'Anxxother' },
          ],
        },
      });
      expect(await world.text()).toBe('Hello. The new text.\nYet Anxxother line.\n');

      const undo = { anchor: { relPos: applied.body.outcomes[0].range }, expected: 'new', replacement: 'old' };
      const undone = await world.post(APPLY_SUGGESTIONS_PATH, { ...document, attribution, deadline: world.now() + 60_000, items: [{ undo }] });
      expect(undone).toMatchObject({ status: 200, body: { outcomes: [{ status: 'applied', replaced: 'new' }] } });
      expect(undone.body.outcomes[0]).not.toHaveProperty('id');
      expect(await world.text()).toBe('Hello. The old text.\nYet Anxxother line.\n');
    } finally {
      await world.close();
    }
  });

  it('drops work whose deadline passed and says so', async () => {
    const world = await suggestionWorld('The old text.');
    try {
      const read = await world.post(READ_VERSIONED_PATH, document);
      const anchored = await world.post(ANCHOR_PLACES_PATH, { ...document, baseVersion: read.body.version, places: [{ from: 4, to: 7, expected: 'old' }] });
      const item = { id: SUGGESTION_ID, anchor: { relPos: anchored.body.places[0].relPos }, expected: 'old', replacement: 'new' };
      const answer = await world.post(APPLY_SUGGESTIONS_PATH, { ...document, attribution: { userId: USER_ID }, deadline: 1, items: [item] });
      expect(answer).toEqual({ status: 200, body: { deadlineExceeded: true } });
      expect(await world.text()).toBe('The old text.');
    } finally {
      await world.close();
    }
  });
});

const placesBody = (count: number) => JSON.stringify({ ...document, baseVersion: 1, places: Array.from({ length: count }, () => ({ from: 0, to: 3, expected: 'old' })) });

describe('parsing suggestion requests', () => {
  const place = { from: 0, to: 3, expected: 'old' };
  const change = { anchor: { relPos: 'AAEC' }, expected: 'old', replacement: 'new' };
  const apply = { ...document, attribution: { userId: USER_ID }, deadline: 5, items: [{ id: SUGGESTION_ID, ...change }] };

  it('reads valid requests', () => {
    expect(parseAnchorPlacesBody(JSON.stringify({ ...document, baseVersion: 1, places: [place] }))).toMatchObject({ baseVersion: 1, places: [place] });
    expect(parseApplySuggestionsBody(JSON.stringify(apply))).toMatchObject({ undo: false, request: { items: [{ id: SUGGESTION_ID, expected: 'old' }] } });
    expect(parseApplySuggestionsBody(JSON.stringify({ ...apply, items: [{ undo: change }] }))).toMatchObject({ undo: true, request: { items: [{ id: null }] } });
  });

  it('refuses more suggestions than one decision may name', () => {
    for (const item of [apply.items[0], { undo: change }]) {
      const most = Array.from({ length: DECIDED_SUGGESTIONS_MAX }, () => item);
      expect(parseApplySuggestionsBody(JSON.stringify({ ...apply, items: most }))?.request.items).toHaveLength(DECIDED_SUGGESTIONS_MAX);
      expect(parseApplySuggestionsBody(JSON.stringify({ ...apply, items: [...most, item] }))).toBeNull();
    }
  });

  it('refuses more places than one request may name', () => {
    expect(parseAnchorPlacesBody(placesBody(MAX_PLACES_TO_FOLLOW))?.places).toHaveLength(MAX_PLACES_TO_FOLLOW);
    expect(parseAnchorPlacesBody(placesBody(MAX_PLACES_TO_FOLLOW + 1))).toBeNull();
  });

  it.each([
    ['no JSON', '{'],
    ['a list', '[]'],
    ['another project id', JSON.stringify({ ...document, projectId: 'p', baseVersion: 1, places: [place] })],
    ['another document id', JSON.stringify({ ...document, yjsStateId: 'y', baseVersion: 1, places: [place] })],
    ['no version', JSON.stringify({ ...document, places: [place] })],
    ['a place that ends before it starts', JSON.stringify({ ...document, baseVersion: 1, places: [{ ...place, from: 4 }] })],
    ['places that are no list', JSON.stringify({ ...document, baseVersion: 1, places: place })],
    ['a place that is no object', JSON.stringify({ ...document, baseVersion: 1, places: [3] })],
  ])('refuses anchor-places with %s', (_case, raw) => {
    expect(parseAnchorPlacesBody(raw)).toBeNull();
  });

  it.each([
    ['no JSON', '{'],
    ['no deadline', JSON.stringify({ ...apply, deadline: undefined })],
    ['no attribution', JSON.stringify({ ...apply, attribution: undefined })],
    ['another user id', JSON.stringify({ ...apply, attribution: { userId: 'u' } })],
    ['accepts and undos together', JSON.stringify({ ...apply, items: [...apply.items, { undo: change }] })],
    ['an undo with an id', JSON.stringify({ ...apply, items: [{ id: SUGGESTION_ID, undo: change }] })],
    ['an item without an id', JSON.stringify({ ...apply, items: [change] })],
    ['an anchor that is not base64', JSON.stringify({ ...apply, items: [{ id: SUGGESTION_ID, ...change, anchor: { relPos: '%' } }] })],
    ['an item without its texts', JSON.stringify({ ...apply, items: [{ id: SUGGESTION_ID, anchor: change.anchor }] })],
    ['an item that is no object', JSON.stringify({ ...apply, items: [null] })],
  ])('refuses apply-suggestions with %s', (_case, raw) => {
    expect(parseApplySuggestionsBody(raw)).toBeNull();
  });
});

describe('answering suggestion requests', () => {
  const idle = {
    anchorPlaces: { execute: async () => ({ success: false as const, error: new CollaborativeDocumentUnavailableError() }) },
    applySuggestions: { execute: async () => ({ success: false as const, error: new DeadlineExceededError() }) },
    undoAcceptedChanges: { execute: async () => ({ success: false as const, error: new DeadlineExceededError() }) },
  };

  it('answers 400 for an invalid body and 503 while the document cannot be read', async () => {
    const anchor = SUGGESTION_ENDPOINTS.get(ANCHOR_PLACES_PATH);
    const apply = SUGGESTION_ENDPOINTS.get(APPLY_SUGGESTIONS_PATH);
    if (anchor === undefined || apply === undefined) throw new Error('missing endpoint');
    expect(await anchor('{}', idle)).toMatchObject({ status: 400 });
    expect(await apply('{}', idle)).toMatchObject({ status: 400 });
    expect(await anchor(JSON.stringify({ ...document, baseVersion: 1, places: [] }), idle)).toMatchObject({ status: 503 });
  });
});
