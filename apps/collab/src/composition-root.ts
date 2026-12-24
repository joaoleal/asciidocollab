import { readFileSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  PrismaCollaborationSessionRepository,
  FilesystemYjsStateStore,
  FilesystemProjectFileStore,
  PrismaSystemSettingRepository,
  PrismaDocumentRepository,
  PrismaFileNodeRepository,
  PrismaReviewCommentRepository,
  PrismaGitContentChangeMonitor,
  PrismaProjectContentWrites,
  Re2RegexEngine,
  verifyDatabaseCredentials,
  InMemoryAgentFileActivityStore,
  DEFAULT_MAX_REVISIONS_PER_DOCUMENT,
  InMemoryRegionClaimStore,
  InMemoryRevisionJournalStore,
  SystemClock,
} from '@asciidocollab/infrastructure';
import {
  OpenCollaborationSessionUseCase,
  CloseCollaborationSessionUseCase,
  AnchorPlacesUseCase,
  ApplyAnchoredEditsUseCase,
  ApplySuggestionsUseCase,
  ReadVersionedDocumentUseCase,
  UndoAcceptedChangesUseCase,
  RecordAgentFileActivityUseCase,
  ListActiveAgentsUseCase,
  ReadChangesSinceUseCase,
  ReadFilePresenceUseCase,
  RecordRevisionUseCase,
  ReleaseIdleJournalsUseCase,
  ReportAgentSessionsUseCase,
  TakeRegionClaimsUseCase,
  UpdateAgentPresenceUseCase,
} from '@asciidocollab/domain';
import { AgentPresenceExtension, AwarenessAgentPresencePublisher } from './agent-presence.js';
import { PersistenceExtension } from './extensions/persistence.js';
import { resolveAllowedOrigins } from './extensions/allowed-origins.js';
import { AuthHookExtension } from './extensions/auth-hook.js';
import { DeletedProjectsExtension } from './extensions/deleted-projects.js';
import { ConnectionLimitExtension } from './extensions/connection-limit.js';
import { ChangeNotifierExtension } from './extensions/change-notifier.js';
import { ReviewAnchorHintExtension } from './extensions/review-anchor-hints.js';
import { createMtlsFetch } from './extensions/mtls-fetch.js';
import { RevisionRecorderExtension } from './extensions/revision-recorder.js';
import { YjsLiveDocumentGateway } from './yjs-live-document-gateway.js';
import { createCollabServer } from './server.js';
import { createCollabConfig } from './config/collab-config.js';
import pino from 'pino';
import { COLLAB_LOG_REDACT_PATHS } from './log-redaction.js';

/** Wires up all dependencies and returns the configured server and its supporting objects. */
export async function compositionRoot() {
  const config = createCollabConfig();
  config.validate({ allowed: 'strict' });

  const prisma = new PrismaClient({ adapter: new PrismaPg(config.get('databaseUrl')) });
  // Refuse to start when the database asks for a password the URL does not give: every query would
  // fail, and the driver keeps the refused socket open, so the process would not stop on SIGTERM.
  await verifyDatabaseCredentials(prisma);

  const storagePath = config.get('storagePath');

  const collaborationSessionRepo = new PrismaCollaborationSessionRepository(prisma);
  const yjsStateStore = new FilesystemYjsStateStore(storagePath);
  const projectFileStore = new FilesystemProjectFileStore(storagePath);
  const systemSettingRepo = new PrismaSystemSettingRepository(prisma);
  const documentRepository = new PrismaDocumentRepository(prisma);
  const fileNodeRepository = new PrismaFileNodeRepository(prisma);
  const reviewCommentRepository = new PrismaReviewCommentRepository(prisma);

  const openCollaborationSessionUseCase = new OpenCollaborationSessionUseCase();
  const closeCollaborationSessionUseCase = new CloseCollaborationSessionUseCase();

  // Linear-time (RE2) engine shared by the structured find/replace apply so it
  // re-matches live content with exactly the same semantics as the API search.
  const regexEngine = new Re2RegexEngine();

  const logger = pino({ redact: [...COLLAB_LOG_REDACT_PATHS] });

  const tlsCert = config.get('apiInternalTls.cert');
  const tlsKey = config.get('apiInternalTls.key');
  const tlsCa = config.get('apiInternalTls.ca');
  const mtlsFetch = tlsCert && tlsKey && tlsCa
    ? createMtlsFetch(readFileSync(tlsCert), readFileSync(tlsKey), readFileSync(tlsCa))
    : undefined;

  const allowedOrigins = resolveAllowedOrigins(config.get('allowedOrigins'), config.get('siteUrl'));
  if (allowedOrigins.length === 0) {
    logger.warn('The Origin check is off, so a page on any website can try to join documents: set ASCIIDOCOLLAB_API_FRONTEND_URL to the address of the app');
  }

  const authHookExtension = new AuthHookExtension({
    apiInternalUrl: config.get('apiInternalUrl'),
    authTimeoutMs: config.get('authTimeoutMs'),
    logger,
    allowedOrigins,
    ...(mtlsFetch && { fetch: mtlsFetch }),
  });

  // Runs after the auth hook (which sets context.userId) and before persistence.
  const connectionLimitExtension = new ConnectionLimitExtension({
    maxConnectionsPerUser: config.get('maxConnectionsPerUser'),
    maxRoomsPerUser: config.get('maxRoomsPerUser'),
    connectRatePerMin: config.get('connectRatePerMin'),
    logger,
  });

  const persistenceExtension = new PersistenceExtension(
    yjsStateStore,
    projectFileStore,
    documentRepository,
    fileNodeRepository,
    new PrismaGitContentChangeMonitor(prisma),
    new PrismaProjectContentWrites(prisma),
  );

  // Re-measures each review anchor's stored line hint on write-back, so the cross-file comments &
  // tasks panel (which has no loaded Y.Doc for the files it lists) orders by where anchors ARE rather
  // than where they were when the comment was written. Best-effort and registered AFTER persistence
  // so the authoritative content writes always land first.
  const reviewAnchorHintExtension = new ReviewAnchorHintExtension({
    reviewCommentRepo: reviewCommentRepository,
    documentRepo: documentRepository,
    logger,
  });

  // Notifies the API of live edits so open dependent documents recompute. Best-effort, off the
  // Yjs hot path; reuses the same mTLS transport as the auth hook when configured.
  const changeNotifierExtension = new ChangeNotifierExtension({
    apiInternalUrl: config.get('apiInternalUrl'),
    notifyPath: config.get('contentChangedNotifyPath'),
    debounceMs: config.get('contentChangedDebounceMs'),
    logger,
    ...(mtlsFetch && { fetch: mtlsFetch }),
  });

  // The live side: the revision journal, agent activity and region claims in this process's memory, fed by the
  // recorder from every change of a loaded room, behind the domain's ports.
  const clock = new SystemClock();
  const revisionJournal = new InMemoryRevisionJournalStore(DEFAULT_MAX_REVISIONS_PER_DOCUMENT, config.get('journalMaxBytesPerDocument'));
  const agentFileActivity = new InMemoryAgentFileActivityStore();
  const regionClaims = new InMemoryRegionClaimStore();
  const agentPresence = new AwarenessAgentPresencePublisher(() => server.hocuspocus);
  const deletedProjects = new DeletedProjectsExtension(() => server.hocuspocus, agentPresence, fileNodeRepository);
  const revisionRecorder = new RevisionRecorderExtension({ recordRevision: new RecordRevisionUseCase(revisionJournal, clock), logger });

  const server = await createCollabServer(
    { port: config.get('port'), maxPayloadBytes: config.get('maxPayloadBytes'), logger },
    [
      authHookExtension,
      connectionLimitExtension,
      persistenceExtension,
      reviewAnchorHintExtension,
      changeNotifierExtension,
      revisionRecorder,
      new AgentPresenceExtension(agentPresence),
      deletedProjects,
    ],
    systemSettingRepo,
    {
      onRoomOpen: (projectId, documentId) =>
        openCollaborationSessionUseCase.execute(projectId, documentId, collaborationSessionRepo),
      onRoomClose: (projectId, documentId) =>
        closeCollaborationSessionUseCase.execute(projectId, documentId, collaborationSessionRepo),
      onConnectionRejected: (socketId) => connectionLimitExtension.release(socketId),
    },
    documentRepository,
  );

  const liveGateway = new YjsLiveDocumentGateway(server.hocuspocus, yjsStateStore, persistenceExtension);
  const liveSide = {
    journal: revisionJournal,
    gateway: liveGateway,
    claims: regionClaims,
    publisher: agentPresence,
    activity: agentFileActivity,
    documents: documentRepository,
    clock,
  };
  const updatePresence = new UpdateAgentPresenceUseCase({ ...liveSide, takeRegionClaims: new TakeRegionClaimsUseCase(liveSide) });
  const readChanges = new ReadChangesSinceUseCase(liveSide);
  const live = {
    readVersioned: new ReadVersionedDocumentUseCase(liveSide),
    recordAgentFileActivity: new RecordAgentFileActivityUseCase(liveSide),
    anchorPlaces: new AnchorPlacesUseCase(liveSide),
    applySuggestions: new ApplySuggestionsUseCase(liveSide),
    undoAcceptedChanges: new UndoAcceptedChangesUseCase(liveSide),
    applyAnchoredEdits: new ApplyAnchoredEditsUseCase(liveSide),
    listActiveAgents: new ListActiveAgentsUseCase(liveSide),
    updatePresence,
    readChanges,
    reportSessions: new ReportAgentSessionsUseCase({ updatePresence, readChanges, clock }),
    readFilePresence: new ReadFilePresenceUseCase(liveSide),
    releaseIdleJournals: new ReleaseIdleJournalsUseCase(liveSide),
  };

  return {
    server,
    // Exposed so the internal endpoints and the release timer call the live use cases.
    live,
    // Exposed so shutdown stops the clients that repeat agents' presence.
    agentPresence,
    prisma,
    collaborationSessionRepo,
    documentRepository,
    // Exposed so the internal edit server's read endpoint can decode a dormant room's persisted state.
    yjsStateStore,
    // Exposed so landing a git result also writes the file that waited for git.
    persistenceExtension,
    // Exposed so the internal endpoint can disconnect people from a deleted project.
    deletedProjects,
    // Exposed so the internal structured-apply endpoint re-matches with the same engine as search.
    regexEngine,
    openCollaborationSessionUseCase,
    closeCollaborationSessionUseCase,
    config,
    // Exposed so startup can verify shared storage with the API over the same (optionally mTLS) channel.
    mtlsFetch,
  };
}
