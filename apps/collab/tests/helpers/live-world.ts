import { HocuspocusProvider } from '@hocuspocus/provider';
import { Server, type Extension } from '@hocuspocus/server';
import * as Y from 'yjs';
import {
  ApplyAnchoredEditsUseCase,
  ContentId,
  Document,
  DocumentId,
  FileNodeId,
  MimeType,
  ProjectId,
  ReadChangesSinceUseCase,
  ReadFilePresenceUseCase,
  ReadVersionedDocumentUseCase,
  RecordAgentFileActivityUseCase,
  RecordRevisionUseCase,
  ReportAgentSessionsUseCase,
  TakeRegionClaimsUseCase,
  UpdateAgentPresenceUseCase,
  YjsStateId,
} from '@asciidocollab/domain';
import { InMemoryAgentFileActivityStore, InMemoryRegionClaimStore, InMemoryRevisionJournalStore, Re2RegexEngine } from '@asciidocollab/infrastructure';
import pino from 'pino';
import { AgentPresenceExtension, AwarenessAgentPresencePublisher } from '../../src/agent-presence';
import { RevisionRecorderExtension } from '../../src/extensions/revision-recorder';
import { startInternalEditServer } from '../../src/internal-edit-server';
import { YjsLiveDocumentGateway } from '../../src/yjs-live-document-gateway';
import { until } from './until';

/** Ids of the one document of the world. */
export const IDS = {
  projectId: '770e8400-e29b-41d4-a716-446655440003',
  yjsStateId: '11111111-e29b-41d4-a716-446655440111',
  fileNodeId: '22222222-e29b-41d4-a716-446655440222',
  userId: '550e8400-e29b-41d4-a716-446655440001',
  otherUserId: '550e8400-e29b-41d4-a716-446655440002',
  grantId: '550e8400-e29b-41d4-a716-446655440004',
  otherGrantId: '550e8400-e29b-41d4-a716-446655440005',
};

const unused = async () => {
  throw new Error('not used here');
};

/**
 * Runs a collab server with the live side and its internal endpoints wired as at startup, holding one saved
 * document. Browsers join it over WebSockets as the person their token names.
 *
 * @param text - What the document says.
 * @returns The server's endpoints, its clock, and browsers to open the document with.
 */
export async function liveServer(text: string) {
  const logger = pino({ level: 'silent' });
  const room = `${IDS.projectId}/${IDS.yjsStateId}`;
  const saved = new Y.Doc();
  saved.getText('codemirror').insert(0, text);
  const states = new Map([[room, Y.encodeStateAsUpdate(saved)]]);
  let ahead = 0;
  const clock = { now: () => new Date(Date.now() + ahead) };
  const journal = new InMemoryRevisionJournalStore();
  const claims = new InMemoryRegionClaimStore();
  const activity = new InMemoryAgentFileActivityStore();
  const store: Extension = {
    async onAuthenticate({ token }) {
      return { userId: token };
    },
    async onLoadDocument({ documentName, document }) {
      const state = states.get(documentName);
      if (state !== undefined) Y.applyUpdate(document, state);
    },
    async onStoreDocument({ documentName, document }) {
      states.set(documentName, Y.encodeStateAsUpdate(document));
    },
  };
  const publisher: AwarenessAgentPresencePublisher = new AwarenessAgentPresencePublisher(() => collab.hocuspocus);
  const recorder = new RevisionRecorderExtension({ recordRevision: new RecordRevisionUseCase(journal, clock), logger });
  const collab: Server = new Server({ port: 0, quiet: true, stopOnSignals: false, extensions: [store, recorder, new AgentPresenceExtension(publisher)] });
  await collab.listen();
  const yjsStateStore = {
    load: async (projectId: ProjectId, yjsStateId: YjsStateId) => {
      const state = states.get(`${projectId.value}/${yjsStateId.value}`);
      return state === undefined ? null : Buffer.from(state);
    },
    save: async () => undefined,
    delete: async () => undefined,
    deleteAllForProject: async () => undefined,
  };
  const document = new Document(
    DocumentId.create('33333333-e29b-41d4-a716-446655440333'),
    FileNodeId.create(IDS.fileNodeId),
    ContentId.create('44444444-e29b-41d4-a716-446655440444'),
    YjsStateId.create(IDS.yjsStateId),
    MimeType.create('text/asciidoc'),
  );
  const documents = { findByFileNodeId: async (id: FileNodeId) => (id.equals(document.fileNodeId) ? document : null) };
  const gateway = new YjsLiveDocumentGateway(collab.hocuspocus, yjsStateStore);
  const deps = { journal, gateway, clock, claims, publisher, activity, documents };
  const updatePresence = new UpdateAgentPresenceUseCase({ ...deps, takeRegionClaims: new TakeRegionClaimsUseCase(deps) });
  const readChanges = new ReadChangesSinceUseCase(deps);
  const internal = await startInternalEditServer({
    hocuspocus: collab.hocuspocus,
    yjsStateStore,
    fileTexts: { fileText: async (_room, live) => live.getText('codemirror').toString(), matchesFile: async () => true },
    projectRooms: { closeProject: async () => 0 },
    regexEngine: new Re2RegexEngine(),
    live: {
      readVersioned: new ReadVersionedDocumentUseCase(deps),
      recordAgentFileActivity: new RecordAgentFileActivityUseCase(deps),
      listActiveAgents: { execute: unused },
      anchorPlaces: { execute: unused },
      applySuggestions: { execute: unused },
      undoAcceptedChanges: { execute: unused },
      applyAnchoredEdits: new ApplyAnchoredEditsUseCase(deps),
      updatePresence,
      readChanges,
      reportSessions: new ReportAgentSessionsUseCase({ updatePresence, readChanges, clock }),
      readFilePresence: new ReadFilePresenceUseCase(deps),
    },
    host: '127.0.0.1',
    port: 0,
    logger,
  });
  const address = internal.address();
  if (address === null || typeof address === 'string') throw new Error('not listening');
  const { port } = address;
  const browsers: HocuspocusProvider[] = [];

  return {
    activity,
    publisher,
    updatePresence,
    /** Posts to an internal endpoint; the raw text of the answer tells what left the server. */
    async post(path: string, body: unknown) {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) });
      const raw = await response.text();
      return { status: response.status, raw, body: JSON.parse(raw) };
    },
    /** Opens the document as a browser of a person does. */
    async browse(userId: string = IDS.userId) {
      const browser = new HocuspocusProvider({ url: `ws://127.0.0.1:${collab.address.port}`, name: room, token: userId, document: new Y.Doc() });
      browsers.push(browser);
      await until(() => browser.synced);
      return browser;
    },
    /** The document as the server has it now. */
    loaded: () => collab.hocuspocus.documents.get(room),
    now: () => clock.now().getTime(),
    /** Moves the live side's clock on; awareness keeps to the real one. */
    advance(milliseconds: number) {
      ahead += milliseconds;
    },
    async close() {
      for (const browser of browsers) browser.destroy();
      await publisher.close();
      await new Promise<void>((resolve) => { internal.close(() => resolve()); });
      await collab.destroy();
    },
  };
}
