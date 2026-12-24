import type { AddressInfo } from 'node:net';
import { Server, type Extension } from '@hocuspocus/server';
import * as Y from 'yjs';
import {
  AgentGrantId,
  ApplyAnchoredEditsUseCase,
  CollaborativeDocumentUnavailableError,
  DeadlineExceededError,
  ReadVersionedDocumentUseCase,
  RecordRevisionUseCase,
  RegionClaim,
} from '@asciidocollab/domain';
import type { ApplyAnchoredEditsRequest, ApplyAnchoredEditsResult, ProjectId, Result, YjsStateId } from '@asciidocollab/domain';
import { InMemoryRegionClaimStore, InMemoryRevisionJournalStore, Re2RegexEngine, SystemClock } from '@asciidocollab/infrastructure';
import pino from 'pino';
import { answerApplyAnchoredEdits, APPLY_ANCHORED_EDITS_PATH, parseApplyAnchoredEditsBody } from '../src/anchored-edit-endpoint';
import { AwarenessAgentPresencePublisher } from '../src/agent-presence';
import { parseDocument } from '../src/endpoint-body';
import { RevisionRecorderExtension } from '../src/extensions/revision-recorder';
import { READ_VERSIONED_PATH, startInternalEditServer } from '../src/internal-edit-server';
import { YjsLiveDocumentGateway } from '../src/yjs-live-document-gateway';

const PROJECT_ID = '770e8400-e29b-41d4-a716-446655440003';
const YJS_STATE_ID = '11111111-e29b-41d4-a716-446655440111';
const USER_ID = '550e8400-e29b-41d4-a716-446655440001';
const GRANT_ID = '550e8400-e29b-41d4-a716-446655440004';
const OTHER_GRANT_ID = '550e8400-e29b-41d4-a716-446655440005';
const ROOM = `${PROJECT_ID}/${YJS_STATE_ID}`;
const document = { projectId: PROJECT_ID, yjsStateId: YJS_STATE_ID };
const attribution = { userId: USER_ID, grantId: GRANT_ID, agentName: 'Claude' };

const unused = async () => {
  throw new Error('not used here');
};

/** A collab server with the internal endpoints over it, holding one saved document nobody has open. */
async function editWorld(text: string) {
  const logger = pino({ level: 'silent' });
  const states = new Map<string, Uint8Array>();
  const saved = new Y.Doc();
  saved.getText('codemirror').insert(0, text);
  states.set(ROOM, Y.encodeStateAsUpdate(saved));
  const clock = new SystemClock();
  const journal = new InMemoryRevisionJournalStore();
  const claims = new InMemoryRegionClaimStore();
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
  const live = { journal, gateway, clock, claims };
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
      anchorPlaces: { execute: unused },
      applySuggestions: { execute: unused },
      undoAcceptedChanges: { execute: unused },
      applyAnchoredEdits: new ApplyAnchoredEditsUseCase({ ...live, publisher: new AwarenessAgentPresencePublisher(() => collab.hocuspocus) }),
    },
    host: '127.0.0.1',
    port: 0,
    logger,
  });
  const address = internal.address() as AddressInfo;
  const key = parseDocument(document);
  if (key === null) throw new Error('bad fixture');
  return {
    async post(path: string, body: unknown) {
      const response = await fetch(`http://127.0.0.1:${address.port}${path}`, { method: 'POST', body: JSON.stringify(body) });
      return { status: response.status, body: await response.json() };
    },
    text: () => gateway.transact(key, null, (shared) => shared.text()),
    revisions: async (since: number) => {
      const found = await journal.since(key, since, clock.now());
      return found.kind === 'revisions' ? found.revisions : [];
    },
    async claim(from: number, to: number) {
      const anchor = await gateway.transact(key, null, (shared) => shared.anchorFor({ from, to }));
      const holder = { agentName: 'Codex', onBehalfOf: 'Bob' };
      const grantId = AgentGrantId.create(OTHER_GRANT_ID);
      await claims.tryClaim(
        key,
        RegionClaim.create({ id: 'c', sessionId: 's', grantId, holder, anchor, range: { from, to }, lastRequestAt: clock.now() }),
        clock.now(),
      );
    },
    now: () => clock.now().getTime(),
    async close() {
      await new Promise<void>((resolve) => internal.close(() => resolve()));
      await collab.destroy();
    },
  };
}

describe('the anchored edit endpoint', () => {
  it('applies a batch to a document nobody has open, journals it as the agent\'s, and reports conflicts and claims', async () => {
    const world = await editWorld('The old text.\nAnother line.\nLast line.\n');
    try {
      const read = await world.post(READ_VERSIONED_PATH, document);
      const batch = { ...document, baseVersion: read.body.version, mode: 'atomic', attribution, deadline: world.now() + 60_000 };
      const applied = await world.post(APPLY_ANCHORED_EDITS_PATH, {
        ...batch,
        edits: [{ anchor: { lines: [1, 1] }, expected: 'The old text.', replacement: 'The new text.' }],
      });
      expect(applied).toMatchObject({
        status: 200,
        body: { outcomes: [{ index: 0, status: 'applied', range: expect.stringMatching(/^[A-Za-z0-9+/=]+$/) }], removedChars: 3, documentChars: 39 },
      });
      expect(applied.body.version).toBeGreaterThan(read.body.version);
      expect(await world.text()).toBe('The new text.\nAnother line.\nLast line.\n');
      const [revision, ...later] = await world.revisions(read.body.version);
      expect([revision?.author.kind, revision?.author.userId.value, revision?.author.grantId?.value, later]).toEqual(['agent', USER_ID, GRANT_ID, []]);

      await world.claim(28, 38);
      const refused = await world.post(APPLY_ANCHORED_EDITS_PATH, {
        ...batch,
        edits: [
          { anchor: { occurrence: { text: 'old', n: 1 } }, expected: 'old', replacement: 'older' },
          { anchor: { lines: [3, 3] }, expected: 'Last line.', replacement: '' },
        ],
      });
      expect(refused).toMatchObject({
        status: 200,
        body: { outcomes: [{ index: 0, status: 'changed', current: 'new' }, { index: 1, status: 'claimed', heldBy: { agentName: 'Codex', onBehalfOf: 'Bob' } }] },
      });
      expect(await world.text()).toBe('The new text.\nAnother line.\nLast line.\n');

      const approved = await world.post(APPLY_ANCHORED_EDITS_PATH, {
        ...batch,
        approved: true,
        edits: [
          { anchor: { lines: [2, 2] }, expected: 'Another line.', replacement: 'Another line.' },
          { anchor: { lines: [3, 3] }, expected: 'Last line.', replacement: 'The end.' },
        ],
      });
      expect(approved.body.outcomes).toMatchObject([{ index: 0, status: 'applied', range: null }, { index: 1, status: 'applied', range: expect.any(String) }]);
      expect(await world.text()).toBe('The new text.\nAnother line.\nThe end.\n');
    } finally {
      await world.close();
    }
  });
});

const body = {
  ...document,
  baseVersion: 1,
  mode: 'atomic',
  attribution,
  deadline: 5,
  edits: [{ anchor: { lines: [1, 2] }, expected: 'a', replacement: 'b' }],
};

describe('parsing anchored edit requests', () => {
  it('reads valid requests', () => {
    const edits = [...body.edits, { anchor: { section: '_a' }, expected: '', replacement: '' }, { anchor: { occurrence: { text: 'x', n: 2 } }, expected: 'x', replacement: 'y' }];
    const deletionThreshold = { percent: 20, chars: 2000 };
    expect(parseApplyAnchoredEditsBody(JSON.stringify({ ...body, edits, deletionThreshold }))).toMatchObject({
      baseVersion: 1,
      mode: 'atomic',
      deletionThreshold,
      attribution: { agentName: 'Claude' },
      edits: [{ anchor: { kind: 'lines', from: 1, to: 2 } }, { anchor: { kind: 'section', id: '_a' } }, { anchor: { kind: 'occurrence', text: 'x', n: 2 } }],
      deadline: new Date(5),
    });
    expect(parseApplyAnchoredEditsBody(JSON.stringify(body))?.deletionThreshold).toBeNull();
    expect(parseApplyAnchoredEditsBody(JSON.stringify(body))?.hold).toBe(false);
    const held = { ...body, baseVersion: undefined, hold: true, edits: [{ ...body.edits[0], anchor: { relPos: 'AQID' } }] };
    expect(parseApplyAnchoredEditsBody(JSON.stringify(held))).toMatchObject({
      baseVersion: null,
      hold: true,
      edits: [{ anchor: { kind: 'followed', anchor: new Uint8Array([1, 2, 3]) } }],
    });
    expect(parseApplyAnchoredEditsBody(JSON.stringify({ ...body, attribution: { userId: USER_ID } }))?.attribution).toMatchObject({ grantId: null, agentName: null });
  });

  it.each([
    ['no JSON', '{'],
    ['another document id', JSON.stringify({ ...body, yjsStateId: 'y' })],
    ['no version', JSON.stringify({ ...body, baseVersion: undefined })],
    ['an approval that is no flag', JSON.stringify({ ...body, approved: 'yes' })],
    ['a hold that is no flag', JSON.stringify({ ...body, hold: 'yes' })],
    ['an anchor that is not base64', JSON.stringify({ ...body, edits: [{ ...body.edits[0], anchor: { relPos: '%' } }] })],
    ['another mode', JSON.stringify({ ...body, mode: 'force' })],
    ['no deadline', JSON.stringify({ ...body, deadline: undefined })],
    ['no attribution', JSON.stringify({ ...body, attribution: undefined })],
    ['another grant id', JSON.stringify({ ...body, attribution: { ...attribution, grantId: 'g' } })],
    ['another agent name', JSON.stringify({ ...body, attribution: { ...attribution, agentName: 3 } })],
    ['half a threshold', JSON.stringify({ ...body, deletionThreshold: { percent: 20 } })],
    ['edits that are no list', JSON.stringify({ ...body, edits: {} })],
    ['an edit that is no object', JSON.stringify({ ...body, edits: [1] })],
    ['an edit without its texts', JSON.stringify({ ...body, edits: [{ anchor: { lines: [1, 1] } }] })],
    ['an anchor of no known kind', JSON.stringify({ ...body, edits: [{ ...body.edits[0], anchor: { word: 1 } }] })],
    ['lines that are no pair', JSON.stringify({ ...body, edits: [{ ...body.edits[0], anchor: { lines: [1] } }] })],
    ['an occurrence without a number', JSON.stringify({ ...body, edits: [{ ...body.edits[0], anchor: { occurrence: { text: 'x' } } }] })],
  ])('refuses %s', (_case, raw) => {
    expect(parseApplyAnchoredEditsBody(raw)).toBeNull();
  });
});

describe('answering anchored edit requests', () => {
  const answering = (result: Result<ApplyAnchoredEditsResult, DeadlineExceededError | CollaborativeDocumentUnavailableError>) => ({
    applyAnchoredEdits: { execute: async (_request: ApplyAnchoredEditsRequest) => result },
  });
  const raw = JSON.stringify(body);

  it.each<[string, ApplyAnchoredEditsResult, Record<string, unknown>]>([
    ['too old', { kind: 'too_old', version: 7 }, { tooOld: true, version: 7 }],
    [
      'held',
      {
        kind: 'held',
        overThreshold: true,
        held: [{ index: 1, anchor: new Uint8Array([1, 2, 3]), line: 4 }],
        refused: [{ index: 0, status: 'changed', current: 'x' }],
        removedChars: 9,
        documentChars: 10,
      },
      {
        overThreshold: true,
        held: [{ index: 1, relPos: 'AQID', line: 4 }],
        refused: [{ index: 0, status: 'changed', current: 'x' }],
        removedChars: 9,
        documentChars: 10,
      },
    ],
    ['overlapping', { kind: 'overlapping', indexes: [0, 2] }, { overlapping: [0, 2] }],
  ])('writes "%s"', async (_case, value, wire) => {
    expect(await answerApplyAnchoredEdits(raw, answering({ success: true, value }))).toEqual({ status: 200, body: wire });
  });

  it('answers 400 for an invalid body, says when the deadline passed, and 503 when the document never rested', async () => {
    const late = answering({ success: false, error: new DeadlineExceededError() });
    expect(await answerApplyAnchoredEdits('{}', late)).toMatchObject({ status: 400 });
    expect(await answerApplyAnchoredEdits(raw, late)).toEqual({ status: 200, body: { deadlineExceeded: true } });
    expect(await answerApplyAnchoredEdits(raw, answering({ success: false, error: new CollaborativeDocumentUnavailableError() }))).toMatchObject({ status: 503 });
  });
});
