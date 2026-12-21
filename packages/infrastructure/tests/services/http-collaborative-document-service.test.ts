import {
  AgentGrantId,
  ApplyOutcomeUnknownError,
  CollaborativeDocumentUnavailableError,
  DeadlineExceededError,
  FileNodeId,
  ProjectId,
  UserId,
  YjsStateId,
} from '@asciidocollab/domain';
import type { LiveDocumentKey } from '@asciidocollab/domain';
import {
  COLLAB_AGENT_ACTIVITY_PATH,
  COLLAB_AGENT_PRESENCE_PATH,
  COLLAB_APPLY_ANCHORED_EDITS_PATH,
  COLLAB_ANCHOR_PLACES_PATH,
  COLLAB_APPLY_SUGGESTIONS_PATH,
  COLLAB_CHANGES_SINCE_PATH,
  COLLAB_READ_VERSIONED_PATH,
  HttpCollaborativeContentEditor,
} from '../../src/services/http-collaborative-content-editor';

const document: LiveDocumentKey = {
  projectId: ProjectId.create('770e8400-e29b-41d4-a716-446655440003'),
  yjsStateId: YjsStateId.create('11111111-e29b-41d4-a716-446655440111'),
};
const userId = UserId.create('550e8400-e29b-41d4-a716-446655440001');
const grantId = AgentGrantId.create('550e8400-e29b-41d4-a716-446655440002');
const fileNodeId = FileNodeId.create('550e8400-e29b-41d4-a716-446655440003');
const range = new Uint8Array([1, 2, 3, 250]);
const rangeOnWire = Buffer.from(range).toString('base64');

/** One request the adapter made. */
interface Sent {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

/**
 * Builds the adapter over a fetch that answers with one scripted reply.
 *
 * @param reply - Produces the answer, or throws as fetch would.
 * @returns The adapter and the requests it made.
 */
function adapterAnswering(reply: () => Response) {
  const sent: Sent[] = [];
  const fetchStub: typeof globalThis.fetch = async (input, init) => {
    const headers: Record<string, string> = {};
    for (const [key, value] of new Headers(init?.headers)) headers[key] = value;
    sent.push({ url: String(input), headers, body: JSON.parse(typeof init?.body === 'string' ? init.body : 'null') });
    return reply();
  };
  return { adapter: new HttpCollaborativeContentEditor({ baseUrl: 'http://collab:4003/', secret: 's3cret', fetch: fetchStub }), sent };
}

/** A fetch failure whose cause carries a connection error code. */
function connectionError(code: string): Error {
  return new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) });
}

const deadline = (): Date => new Date(Date.now() + 5000);

/** An agent batch with one change of each anchor kind. */
const request = () => ({
  document,
  baseVersion: 41,
  mode: 'atomic' as const,
  deletionThreshold: { percent: 20, chars: 2000 },
  hold: false,
  attribution: { userId, grantId, agentName: 'Helper' },
  edits: [
    { anchor: { kind: 'lines' as const, from: 2, to: 3 }, expected: 'a', replacement: 'b' },
    { anchor: { kind: 'section' as const, id: '_intro' }, expected: 'c', replacement: 'd' },
    { anchor: { kind: 'occurrence' as const, text: 'e', n: 2 }, expected: 'e', replacement: 'f' },
  ],
  deadline: deadline(),
});

describe('HttpCollaborativeContentEditor as the collaborative document service', () => {
  describe('readVersioned', () => {
    it('posts the document to the versioned-read endpoint with the secret and returns text and version', async () => {
      const { adapter, sent } = adapterAnswering(() => Response.json({ content: 'text', version: 1_797_768_000_000 }));
      expect(await adapter.readVersioned(document)).toEqual({ success: true, value: { content: 'text', version: 1_797_768_000_000 } });
      expect(sent).toEqual([
        {
          url: `http://collab:4003${COLLAB_READ_VERSIONED_PATH}`,
          headers: { 'content-type': 'application/json', 'x-collab-internal-secret': 's3cret' },
          body: { projectId: document.projectId.value, yjsStateId: document.yjsStateId.value },
        },
      ]);
    });

    it.each([
      ['a 503', () => new Response(null, { status: 503 })],
      ['a 500', () => new Response(null, { status: 500 })],
      ['a malformed answer', () => Response.json({ content: 3, version: 'x' })],
      ['an answer that is not JSON', () => new Response('not json', { status: 200 })],
      [
        'no connection',
        () => {
          throw connectionError('ECONNREFUSED');
        },
      ],
      [
        'a timeout',
        () => {
          throw new DOMException('timed out', 'TimeoutError');
        },
      ],
    ])('answers unavailable for %s', async (_name, reply) => {
      const { adapter } = adapterAnswering(reply);
      expect(await adapter.readVersioned(document)).toEqual({ success: false, error: new CollaborativeDocumentUnavailableError() });
    });
  });

  describe('changesSince', () => {
    it('sends the version and the grant to leave out, and reads the revisions with their authors', async () => {
      const at = Date.parse('2026-12-20T12:00:00.000Z');
      const { adapter, sent } = adapterAnswering(() =>
        Response.json({
          version: 9,
          revisions: [
            { seq: 1, by: { kind: 'user', userId: userId.value }, at, edits: [{ from: 0, to: 1, insert: 'x' }] },
            { seq: 2, by: { kind: 'agent', userId: userId.value, grantId: grantId.value }, at, edits: [] },
          ],
        }),
      );
      const result = await adapter.changesSince(document, 7, grantId);
      expect(sent[0]?.url).toBe(`http://collab:4003${COLLAB_CHANGES_SINCE_PATH}`);
      expect(sent[0]?.body).toEqual({ projectId: document.projectId.value, yjsStateId: document.yjsStateId.value, since: 7, excludeGrantId: grantId.value });
      expect(result).toEqual({
        success: true,
        value: {
          kind: 'revisions',
          version: 9,
          revisions: [
            { seq: 1, by: { kind: 'user', userId, grantId: null }, at: new Date(at), edits: [{ from: 0, to: 1, insert: 'x' }] },
            { seq: 2, by: { kind: 'agent', userId, grantId }, at: new Date(at), edits: [] },
          ],
        },
      });
    });

    it('reads a too-old answer and leaves out no grant when none is given', async () => {
      const { adapter, sent } = adapterAnswering(() => Response.json({ tooOld: true, version: 12 }));
      expect(await adapter.changesSince(document, 1, null)).toEqual({ success: true, value: { kind: 'too_old', version: 12 } });
      expect(sent[0]?.body).toEqual({ projectId: document.projectId.value, yjsStateId: document.yjsStateId.value, since: 1 });
    });

    it.each([
      ['an agent revision without a grant', { version: 1, revisions: [{ seq: 1, by: { kind: 'agent', userId: userId.value }, at: 1, edits: [] }] }],
      ['an unknown author kind', { version: 1, revisions: [{ seq: 1, by: { kind: 'bot', userId: userId.value }, at: 1, edits: [] }] }],
      ['a malformed edit', { version: 1, revisions: [{ seq: 1, by: { kind: 'user', userId: userId.value }, at: 1, edits: [{ from: -1 }] }] }],
      ['no revisions list', { version: 1 }],
    ])('answers unavailable for %s', async (_name, body) => {
      const { adapter } = adapterAnswering(() => Response.json(body));
      expect(await adapter.changesSince(document, 1, null)).toEqual({ success: false, error: new CollaborativeDocumentUnavailableError() });
    });
  });

  describe('applyAnchoredEdits', () => {
    it('sends the batch with its attribution and deadline, and reads each outcome', async () => {
      const { adapter, sent } = adapterAnswering(() =>
        Response.json({
          version: 42,
          outcomes: [
            { index: 0, status: 'applied', range: rangeOnWire },
            { index: 1, status: 'changed', current: 'C' },
            { index: 2, status: 'claimed', heldBy: { agentName: 'Other', onBehalfOf: 'Bob' } },
          ],
          removedChars: 3,
          documentChars: 100,
        }),
      );
      const sentRequest = request();
      const result = await adapter.applyAnchoredEdits(sentRequest);
      expect(sent[0]?.url).toBe(`http://collab:4003${COLLAB_APPLY_ANCHORED_EDITS_PATH}`);
      expect(sent[0]?.body).toEqual({
        projectId: document.projectId.value,
        yjsStateId: document.yjsStateId.value,
        baseVersion: 41,
        mode: 'atomic',
        deletionThreshold: { percent: 20, chars: 2000 },
        attribution: { userId: userId.value, grantId: grantId.value, agentName: 'Helper' },
        edits: [
          { anchor: { lines: [2, 3] }, expected: 'a', replacement: 'b' },
          { anchor: { section: '_intro' }, expected: 'c', replacement: 'd' },
          { anchor: { occurrence: { text: 'e', n: 2 } }, expected: 'e', replacement: 'f' },
        ],
        deadline: sentRequest.deadline.getTime(),
      });
      expect(result).toEqual({
        success: true,
        value: {
          kind: 'evaluated',
          version: 42,
          outcomes: [
            { index: 0, status: 'applied', range },
            { index: 1, status: 'changed', current: 'C' },
            { index: 2, status: 'claimed', heldBy: { agentName: 'Other', onBehalfOf: 'Bob' } },
          ],
          removedChars: 3,
          documentChars: 100,
        },
      });
    });

    it('sends a person-attributed batch without a threshold', async () => {
      const { adapter, sent } = adapterAnswering(() => Response.json({ tooOld: true, version: 50 }));
      const result = await adapter.applyAnchoredEdits({ ...request(), deletionThreshold: null, attribution: { userId, grantId: null, agentName: null } });
      expect(result).toEqual({ success: true, value: { kind: 'too_old', version: 50 } });
      expect(sent[0]?.body).toMatchObject({ attribution: { userId: userId.value } });
      expect(sent[0]?.body).not.toHaveProperty('deletionThreshold');
    });

    it('reads which changes of a batch overlap', async () => {
      const { adapter } = adapterAnswering(() => Response.json({ overlapping: [0, 2] }));
      expect(await adapter.applyAnchoredEdits(request())).toEqual({ success: true, value: { kind: 'overlapping', indexes: [0, 2] } });
      const { adapter: broken } = adapterAnswering(() => Response.json({ overlapping: [0] }));
      expect(await broken.applyAnchoredEdits(request())).toEqual({ success: false, error: new ApplyOutcomeUnknownError() });
    });

    it('asks for a batch to be held and reads where its changes are', async () => {
      const { adapter, sent } = adapterAnswering(() =>
        Response.json({
          held: [{ index: 1, relPos: rangeOnWire, line: 7 }],
          refused: [{ index: 0, status: 'changed', current: null }],
          overThreshold: true,
          removedChars: 900,
          documentChars: 1000,
        }),
      );
      expect(await adapter.applyAnchoredEdits({ ...request(), hold: true })).toEqual({
        success: true,
        value: {
          kind: 'held',
          overThreshold: true,
          held: [{ index: 1, anchor: range, line: 7 }],
          refused: [{ index: 0, status: 'changed', current: null }],
          removedChars: 900,
          documentChars: 1000,
        },
      });
      expect(sent[0]?.body).toMatchObject({ hold: true });
    });

    it('sends the anchors changes were held with, without a version', async () => {
      const { adapter, sent } = adapterAnswering(() => Response.json({ held: 'x' }));
      const edits = [{ anchor: { kind: 'followed' as const, anchor: range }, expected: 'a', replacement: 'b' }];
      expect(await adapter.applyAnchoredEdits({ ...request(), baseVersion: null, edits })).toEqual({ success: false, error: new ApplyOutcomeUnknownError() });
      expect(sent[0]?.body).toMatchObject({ edits: [{ anchor: { relPos: rangeOnWire } }] });
      expect(sent[0]?.body).not.toHaveProperty('baseVersion');
    });

    it.each([
      ['the deadline passed', () => Response.json({ deadlineExceeded: true }), new DeadlineExceededError()],
      [
        'the request never left',
        () => {
          throw connectionError('ECONNREFUSED');
        },
        new CollaborativeDocumentUnavailableError(),
      ],
      ['collab refused the body', () => new Response(null, { status: 400 }), new CollaborativeDocumentUnavailableError()],
      [
        'the answer timed out',
        () => {
          throw new DOMException('timed out', 'TimeoutError');
        },
        new ApplyOutcomeUnknownError(),
      ],
      [
        'the connection broke',
        () => {
          throw connectionError('ECONNRESET');
        },
        new ApplyOutcomeUnknownError(),
      ],
      ['collab failed while working', () => new Response(null, { status: 500 }), new ApplyOutcomeUnknownError()],
      ['the answer is unreadable', () => Response.json({ outcomes: 'x' }), new ApplyOutcomeUnknownError()],
      ['an outcome is unreadable', () => Response.json({ version: 1, outcomes: [{ index: 0, status: 'odd' }], removedChars: 0, documentChars: 0 }), new ApplyOutcomeUnknownError()],
    ])('answers the right error when %s', async (_name, reply, error) => {
      const { adapter } = adapterAnswering(reply);
      expect(await adapter.applyAnchoredEdits(request())).toEqual({ success: false, error });
    });
  });

  describe('anchorPlaces', () => {
    const places = [{ from: 0, to: 3, expected: 'old' }, { from: 5, to: 5, expected: '' }];

    it('sends the places with the version they were read at and reads the anchors', async () => {
      const { adapter, sent } = adapterAnswering(() =>
        Response.json({ places: [{ status: 'anchored', relPos: rangeOnWire }, { status: 'changed', current: 'now' }] }),
      );
      const result = await adapter.anchorPlaces({ document, baseVersion: 40, places });
      expect(sent[0]?.url).toBe(`http://collab:4003${COLLAB_ANCHOR_PLACES_PATH}`);
      expect(sent[0]?.body).toEqual({ projectId: document.projectId.value, yjsStateId: document.yjsStateId.value, baseVersion: 40, places });
      expect(result).toEqual({
        success: true,
        value: { kind: 'evaluated', places: [{ status: 'anchored', anchor: range }, { status: 'changed', current: 'now' }] },
      });
    });

    it('says the version is too old', async () => {
      const { adapter } = adapterAnswering(() => Response.json({ tooOld: true, version: 60 }));
      expect(await adapter.anchorPlaces({ document, baseVersion: 40, places })).toEqual({ success: true, value: { kind: 'too_old', version: 60 } });
    });

    it.each([
      ['a place without its anchor', { places: [{ status: 'anchored' }, { status: 'changed' }] }],
      ['fewer places than asked for', { places: [{ status: 'changed', current: null }] }],
      ['no places', {}],
      ['a too-old note without a version', { tooOld: true }],
    ])('answers unavailable for %s', async (_case, body) => {
      const { adapter } = adapterAnswering(() => Response.json(body));
      const result = await adapter.anchorPlaces({ document, baseVersion: 40, places });
      expect(result).toEqual({ success: false, error: new CollaborativeDocumentUnavailableError() });
    });
  });

  describe('applySuggestions', () => {
    it('sends accepted items and undo items, and reads their outcomes', async () => {
      const { adapter, sent } = adapterAnswering(() =>
        Response.json({
          version: 60,
          outcomes: [
            { id: 's1', status: 'applied', range: rangeOnWire, replaced: 'old' },
            { status: 'changed', current: 'now' },
          ],
        }),
      );
      const sentDeadline = deadline();
      const result = await adapter.applySuggestions({
        document,
        attribution: { userId, grantId: null, agentName: null },
        items: [
          { id: 's1', anchor: range, expected: 'old', replacement: 'new' },
          { id: null, anchor: range, expected: 'new', replacement: 'old' },
        ],
        deadline: sentDeadline,
      });
      expect(sent[0]?.url).toBe(`http://collab:4003${COLLAB_APPLY_SUGGESTIONS_PATH}`);
      expect(sent[0]?.body).toEqual({
        projectId: document.projectId.value,
        yjsStateId: document.yjsStateId.value,
        attribution: { userId: userId.value },
        items: [
          { id: 's1', anchor: { relPos: rangeOnWire }, expected: 'old', replacement: 'new' },
          { undo: { anchor: { relPos: rangeOnWire }, expected: 'new', replacement: 'old' } },
        ],
        deadline: sentDeadline.getTime(),
      });
      expect(result).toEqual({
        success: true,
        value: {
          version: 60,
          outcomes: [
            { id: 's1', status: 'applied', range, replaced: 'old' },
            { id: null, status: 'changed', current: 'now' },
          ],
        },
      });
    });

    it('answers outcome unknown for an applied item without the text it replaced', async () => {
      const { adapter } = adapterAnswering(() => Response.json({ version: 1, outcomes: [{ id: 's1', status: 'applied', range: rangeOnWire }] }));
      const result = await adapter.applySuggestions({ document, attribution: { userId, grantId: null, agentName: null }, items: [], deadline: deadline() });
      expect(result).toEqual({ success: false, error: new ApplyOutcomeUnknownError() });
    });
  });

  describe('updateAgentPresence', () => {
    it('reports a plain read as a session-less touch', async () => {
      const { adapter, sent } = adapterAnswering(() => Response.json({ ok: true, refused: [] }));
      const sentDeadline = deadline();
      const result = await adapter.updateAgentPresence({
        projectId: document.projectId,
        sessionId: null,
        touch: { grantId, fileNodeId },
        upsert: null,
        remove: false,
        deadline: sentDeadline,
      });
      expect(result).toEqual({ success: true, value: { refused: [] } });
      expect(sent[0]?.url).toBe(`http://collab:4003${COLLAB_AGENT_PRESENCE_PATH}`);
      expect(sent[0]?.body).toEqual({
        projectId: document.projectId.value,
        touch: { grantId: grantId.value, fileNodeId: fileNodeId.value },
        deadline: sentDeadline.getTime(),
      });
    });

    it('reports a request about the project as a whole without a file', async () => {
      const { adapter, sent } = adapterAnswering(() => Response.json({ ok: true, refused: [] }));
      await adapter.updateAgentPresence({
        projectId: document.projectId,
        sessionId: null,
        touch: { grantId, fileNodeId: null },
        upsert: null,
        remove: false,
        deadline: deadline(),
      });
      expect(sent[0]?.body).toMatchObject({ touch: { grantId: grantId.value } });
      expect(JSON.stringify(sent[0]?.body)).not.toContain('fileNodeId');
    });

    it('sends an edit session upsert and reads the claims refused', async () => {
      const { adapter, sent } = adapterAnswering(() =>
        Response.json({
          ok: true,
          refused: [{ yjsStateId: document.yjsStateId.value, from: 1, to: 4, heldBy: { agentName: 'Other', onBehalfOf: 'Bob' } }],
        }),
      );
      const result = await adapter.updateAgentPresence({
        projectId: document.projectId,
        sessionId: 'session-1',
        touch: null,
        upsert: {
          grantId,
          yjsStateId: document.yjsStateId,
          fileNodeId,
          agentName: 'Helper',
          onBehalfOf: 'Alice',
          activity: 'EDITING',
          claims: [{ yjsStateId: document.yjsStateId, from: 1, to: 4 }],
        },
        remove: true,
        deadline: deadline(),
      });
      expect(sent[0]?.body).toMatchObject({
        sessionId: 'session-1',
        upsert: { grantId: grantId.value, yjsStateId: document.yjsStateId.value, fileNodeId: fileNodeId.value, claims: [{ from: 1, to: 4 }] },
        remove: true,
      });
      expect(result).toEqual({
        success: true,
        value: { refused: [{ yjsStateId: document.yjsStateId, from: 1, to: 4, heldBy: { agentName: 'Other', onBehalfOf: 'Bob' } }] },
      });
    });

    it('answers deadline exceeded when collab dropped the report', async () => {
      const { adapter } = adapterAnswering(() => Response.json({ deadlineExceeded: true }));
      const result = await adapter.updateAgentPresence({
        projectId: document.projectId,
        sessionId: null,
        touch: { grantId, fileNodeId },
        upsert: null,
        remove: false,
        deadline: deadline(),
      });
      expect(result).toEqual({ success: false, error: new DeadlineExceededError() });
    });
  });

  describe('activeAgents', () => {
    it("posts the project to the agent-activity endpoint and reads each agent's grant, files and last request", async () => {
      const { adapter, sent } = adapterAnswering(() =>
        Response.json({ agents: [{ grantId: grantId.value, fileNodeIds: [fileNodeId.value], lastActivityAt: '2026-12-20T12:00:00.000Z' }] }),
      );
      const result = await adapter.activeAgents(document.projectId);
      expect(result).toEqual({
        success: true,
        value: [{ grantId, fileNodeIds: [fileNodeId], lastActivityAt: new Date('2026-12-20T12:00:00.000Z') }],
      });
      expect(sent).toEqual([
        {
          url: `http://collab:4003${COLLAB_AGENT_ACTIVITY_PATH}`,
          headers: { 'content-type': 'application/json', 'x-collab-internal-secret': 's3cret' },
          body: { projectId: document.projectId.value },
        },
      ]);
    });

    it.each([
      ['a 500', () => new Response(null, { status: 500 })],
      ['no agents list', () => Response.json({})],
      ['a bad grant id', () => Response.json({ agents: [{ grantId: 'x', fileNodeIds: [], lastActivityAt: '2026-12-20T12:00:00.000Z' }] })],
      ['a bad file id', () => Response.json({ agents: [{ grantId: grantId.value, fileNodeIds: [3], lastActivityAt: '2026-12-20T12:00:00.000Z' }] })],
      ['a bad time', () => Response.json({ agents: [{ grantId: grantId.value, fileNodeIds: [], lastActivityAt: 'soon' }] })],
      [
        'no connection',
        () => {
          throw connectionError('ECONNREFUSED');
        },
      ],
    ])('answers unavailable for %s', async (_name, reply) => {
      const { adapter } = adapterAnswering(reply);
      expect(await adapter.activeAgents(document.projectId)).toEqual({ success: false, error: new CollaborativeDocumentUnavailableError() });
    });
  });
});
