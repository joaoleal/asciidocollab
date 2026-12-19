import { readFileSync } from 'node:fs';
import pino from 'pino';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  GetGitStatusUseCase,
  GetBehindAheadUseCase,
  StageChangesUseCase,
  CommitChangesUseCase,
  GetBranchesUseCase,
  CreateBranchUseCase,
  CompleteMergeUseCase,
  UndoPullUseCase,
  ListConflictsUseCase,
  GetConflictStagesUseCase,
  ResolveConflictsUseCase,
  GitChangeReconciler,
  GetHistoryUseCase,
  GetDiffUseCase,
  GetBlameUseCase,
  ListChangedFilesUseCase,
  GetFileDiffUseCase,
  DiscardChangesUseCase,
  PreviewDiscardUseCase,
  AmendCommitUseCase,
  EnsureRepositoryWebhookUseCase,
  DeregisterRepositoryWebhookUseCase,
  SweepPendingWebhookDeregistrationsUseCase,
  GitOperationId,
  ProjectId,
  UserId,
  type Logger,
  type GitOperationRepository,
  type GitProvider,
  type RepositoryWebhookId,
  type GetGitStatusResult,
  type GitBehindAhead,
  type GitDiffResult,
  type StageChangesResult,
  type CommitChangesResult,
  type GetBranchesResult,
  type CreateBranchResult,
  type GetConflictStagesResult,
  type ResolveConflictsResult,
  type ConflictResolution,
  type DiscardChangesResult,
  type DiscardPlan,
  type FileDiff,
  type AmendCommitResult,
  type DomainError,
  type Result,
} from '@asciidocollab/domain';
import {
  PrismaGitOperationRepository,
  PrismaProjectContentWrites,
  BackgroundFetchYieldingGitOperationRepository,
  PrismaGitCredentialStore,
  PrismaGitCredentialRenewals,
  HttpGitCredentialRenewer,
  PrismaRepositoryWebhookRepository,
  PrismaPendingWebhookDeregistrationRepository,
  PrismaAuditLogRepository,
  PrismaProjectRepository,
  PrismaFileNodeRepository,
  PrismaDocumentRepository,
  PrismaAssetRepository,
  PrismaGitRepositoryRepository,
  PrismaProjectMemberRepository,
  PrismaCollaborationSessionRepository,
  PrismaUserRepository,
  PrismaEditorPreferencesRepository,
  FilesystemProjectFileStore,
  HttpCollaborativeContentEditor,
  SessionEncryption,
  verifyDatabaseCredentials,
  PrismaGitWorkerPresence,
} from '@asciidocollab/infrastructure';
import type {
  CompleteMergeWireResult,
  UndoPullWireResult,
  ListConflictsWireResult,
  GetHistoryWireResult,
  GetBlameWireResult,
  ChangedFilesWireResult,
  HistoryRequest,
} from './internal-git-server.js';
import {
  assertCredentialEncryptionKey,
  assertInternalHostsAllowlisted,
  assertLoopbackExemptionOutsideProduction,
  assertReadableCaBundle,
  createGitWorkerConfig,
  webhookCallbackUrlBuilder,
} from './config/git-worker-config.js';
import { RealGitCommandRunner } from './git/git-command-runner.js';
import { configureGitCaBundle } from './git/run-git-command.js';
import { FilesystemConflictStageStore } from './git/filesystem-conflict-stage-store.js';
import { recoverInterruptedGitState, resolveWorkingTreePath } from './git/working-tree.js';
import { createGitWorkerLoop, type GitWorkerLoop } from './worker-loop.js';
import { OperationsHeldHere } from './operations-held-here.js';
import { holdWorkerIdentity, type HeldWorkerIdentity, type WorkerPresence } from './worker-identity.js';
import { createRemoteRefreshScheduler, type RemoteRefreshScheduler } from './remote-refresh-scheduler.js';
import { createProjectActivityTracker } from './project-activity-tracker.js';
import { createUndoReferenceSweeper } from './undo-reference-sweeper.js';
import { createProviderApiClient } from './webhooks/provider-api-client.js';
import { parseCidrBlock, type CidrBlock } from './git/egress-allowlist.js';
import { createBitbucketServerProbe } from './git/bitbucket-server-probe.js';
import {
  createPinnedHttpsTransport,
  loadTrustedCertificates,
  trustCaBundleForProviderCalls,
} from './git/pinned-https.js';
import {
  RemoteEgressGuard,
  type InternalHostPolicy,
  type UserDataCenterServerPolicy,
} from './git/remote-egress-guard.js';
import { createWebhookRegistrarRegistry } from './webhooks/webhook-registrar-registry.js';
import { createWebhookReconciler } from './webhooks/webhook-reconciler.js';
import { bitbucketCloudRepositoryLocator, createRepositoryLookup } from './git/repository-lookup.js';
import { createWebhookCleanup } from './webhooks/webhook-cleanup.js';
import { createDeregisterWebhookOpFunction, withWebhookRearmedOnRotation } from './webhooks/webhook-op-functions.js';
import {
  createSettleWebhook,
  withWebhookSettled,
  withWebhookSettledAfterOperation,
} from './webhooks/webhook-on-connection.js';
import { createImportHandler } from './dispatch/import-handler.js';
import { createInitializeHandler } from './dispatch/initialize-handler.js';
import { createPushHandler } from './dispatch/push-handler.js';
import type { DecryptedCredential } from './dispatch/decrypted-credential.js';
import { afterContentWrites, flushingAfterContentWrites } from './awaited-content-writes.js';
import {
  createRenewingCredentialSource,
  orNoCredential,
  withCredentialRefusalAsResult,
} from './credentials/renewing-credential-source.js';
import { createPullHandler } from './dispatch/pull-handler.js';
import { createResumedActionHandler } from './dispatch/resumed-action-handler.js';
import { createSwitchBranchHandler } from './dispatch/switch-branch-handler.js';
import { createFetchHandler } from './dispatch/fetch-handler.js';
import { Claim, runUnderClaim, underClaim } from './claim.js';
import { HeartbeatingGitOperationRepository } from './heartbeating-git-operation-repository.js';
import type { GitOperationHandlerRegistry } from './dispatch/git-operation-dispatcher.js';
import {
  mapBlameLinesToWire,
  mapChangedFilesToWire,
  mapHistoryCommitsToWire,
  mapOperationId,
} from './git-wire-mappers.js';
import {
  createConnectOpFunction,
  createListRemoteBranchesOpFunction,
  createRotateCredentialOpFunction,
  createReattachOpFunction,
  createPreviewPullOpFunction,
  createPreviewPushOpFunction,
} from './internal-git-op-functions.js';

// Re-exported so `composition-root.test.ts` (and any future caller) can keep resolving these op-fn
// adapters and their deps shapes from this module, even though the factories themselves now live in
// the co-located `internal-git-op-functions.ts` alongside the other op-fn adapters.
export {
  createConnectOpFunction,
  createListRemoteBranchesOpFunction,
  createRotateCredentialOpFunction,
  createReattachOpFunction,
  createPreviewPullOpFunction,
  createPreviewPushOpFunction,
} from './internal-git-op-functions.js';
export type {
  ConnectOpDeps,
  ListRemoteBranchesOpDeps,
  RotateCredentialOpDeps,
  ReattachOpDeps,
  PreviewPullCredentialSource,
  PreviewPullOpDeps,
  PreviewPushOpDeps,
} from './internal-git-op-functions.js';

/**
 * The wired git-worker application. `src/index.ts` drives its lifecycle: construct via
 * {@link compositionRoot}, `start()` it, then `shutdown()` it on SIGTERM/SIGINT. The pure
 * domain-to-wire mappers this root's op fns serialize with live in `git-wire-mappers.ts`; the
 * connect/preview-pull/preview-push op-fn adapters compositionRoot() below builds from live in
 * `internal-git-op-functions.ts`.
 */

/** The running git-worker process: its start/stop lifecycle. */
export interface GitWorkerApp {
  /**
   * Starts the git-worker application: begins the poll/claim/dispatch run loop.
   *
   * @returns Resolves once startup completes.
   */
  start(): Promise<void>;
  /**
   * Shuts down the git-worker application: stops the run loop, waiting for its current
   * iteration — including an in-flight claimed job — to finish, then closes the database
   * connection.
   *
   * @returns Resolves once shutdown completes.
   */
  shutdown(): Promise<void>;
  /**
   * Reports whether the application is currently started.
   *
   * @returns True once `start()` has resolved and until `shutdown()` resolves.
   */
  isRunning(): boolean;
}

/** What a caller of {@link compositionRoot} may put in place of the adapter it would build. */
export interface CompositionRootOptions {
  /** Where the worker identity is held; the `GitWorker` table unless given. */
  readonly workerPresence?: WorkerPresence;
}

/** For how long a guarded action trusts that it still holds the project's lease; well below the lease's lifetime. */
const GUARD_LEASE_CONFIRMED_FOR_MS = 10_000;

/**
 * Wires up the git-worker application: constructs the real adapters (`GitOperationRepository`,
 * `GitCredentialStore`, `GitCommandRunner`, `AuditLogRepository`, and the persistence stack each
 * registered use-case handler needs) from config, and the run loop that polls/claims
 * `GitOperation` work, dispatches it, and records its outcome.
 *
 * `IMPORT`, `INITIALIZE`, `PUSH`, `PULL`, `BRANCH_SWITCH` and `FETCH` (the background remote refresh) are
 * queued. `DISCARD` and `UNDO_PULL` are claimed only when the direct run did not bring them to an end. An
 * operation of any other kind dispatches to the `UNHANDLED_GIT_OPERATION_KIND` failure path (see
 * `dispatch/git-operation-dispatcher.ts`), so it always reaches a terminal state — and releases
 * the single-flight lock it holds — rather than hanging forever. `gitCredentialStore` and
 * `gitCommandRunner` are already constructed here, ready for those future handlers to close over
 * too.
 *
 * @param options - Replacements for the adapters a test can not reach otherwise.
 * @returns The composed application, ready to start. Structurally satisfies `GitWorkerApp` plus a
 *   few extra fields (below) exposed for tests and future use-case wiring — no explicit
 *   `Promise<GitWorkerApp>` return type is declared so those extras aren't excess-property-checked
 *   away.
 */
export async function compositionRoot(options: CompositionRootOptions = {}) {
  const logger = pino();
  const config = createGitWorkerConfig();
  config.validate({ allowed: 'strict' });
  assertCredentialEncryptionKey(config.get('credentialEncryptionKey'));
  assertInternalHostsAllowlisted(config.get('internalHosts'), config.get('egressAllowedHosts'));
  assertLoopbackExemptionOutsideProduction(config.get('devLoopbackRemoteHosts'), process.env.NODE_ENV);
  if (config.get('devLoopbackRemoteHosts').length > 0) {
    logger.warn(
      { hosts: config.get('devLoopbackRemoteHosts') },
      'Development loopback git remotes are enabled — never use this setting in production.',
    );
  }

  await assertReadableCaBundle(config.get('caBundlePath'));
  configureGitCaBundle(config.get('caBundlePath'));

  // A Bitbucket Data Center connection names its own server; with the switch on, that one server is
  // reached without an allowlist entry, under the narrow checks `RemoteEgressGuard` documents. The
  // probe and REST calls use a pinned HTTPS transport trusting the same CA bundle git does.
  const trustedCertificates = await loadTrustedCertificates(config.get('caBundlePath'));
  // Provider API calls to a public host go through Node's `fetch`, which verifies against the
  // process's default CAs: they get the operator's bundle too, as git and the pinned calls do.
  await trustCaBundleForProviderCalls(config.get('caBundlePath'));
  const pinnedTransport = createPinnedHttpsTransport(trustedCertificates);
  const userDataCenterServers: UserDataCenterServerPolicy = {
    enabled: config.get('userDataCenterServers') === 'enabled',
    denyCidrs: config
      .get('userDataCenterDenyCidrs')
      .map(parseCidrBlock)
      .filter((block): block is CidrBlock => block !== null),
    probe: createBitbucketServerProbe({ transport: pinnedTransport }),
    trustedCertificates,
  };
  logger.info(
    { userDataCenterServers: config.get('userDataCenterServers') },
    'User-named Bitbucket Data Center servers',
  );
  // Allowlisted hosts the administrator lets resolve to private networks (a self-managed GitLab or
  // GitHub Enterprise Server); reached only through the same address pinning as a Data Center server.
  const internalHosts: InternalHostPolicy = { hosts: config.get('internalHosts'), trustedCertificates };
  if (internalHosts.hosts.length > 0) {
    logger.info({ internalHosts: internalHosts.hosts }, 'Internal git servers that may resolve to private networks');
  }

  const prisma = new PrismaClient({ adapter: new PrismaPg(config.get('databaseUrl')) });
  // Refuse to start when the database asks for a password the URL does not give: every query would
  // fail, and the driver keeps the refused socket open, so the process would not stop on SIGTERM.
  await verifyDatabaseCredentials(prisma);

  // A member's commit/discard/amend/undo/… (every synchronous guarded action served over RPC) waits
  // out a background remote refresh holding the project's single operation slot instead of being
  // refused by it; the scheduler's own FETCH enqueues are never made to wait.
  const gitOperationRepository = new BackgroundFetchYieldingGitOperationRepository(
    new PrismaGitOperationRepository(prisma, {
      // A running operation is resumed only by the identity that claimed it: another worker that finds
      // it stale can not tell a crashed worker from a suspended one, which would go on writing.
      workerId: config.get('workerId'),
      runGuarded: (isStillHeld, work) =>
        runUnderClaim(new Claim(isStillHeld, { confirmedForMs: GUARD_LEASE_CONFIRMED_FOR_MS }), work),
    }),
  );
  // Everything a claimed operation or a guarded action changes goes through these adapters or through
  // git. Each asks first whether the work is still this worker's (see `claim.ts`), so a worker that
  // was suspended for too long can not go on writing a project another one has taken over.
  const auditLogRepository = underClaim(new PrismaAuditLogRepository(prisma));
  const credentialEncryption = new SessionEncryption({ encryptionKey: config.get('credentialEncryptionKey') });
  // gitCredentialStore.loadDecrypted() is the IMPORT handler's execution-time credential source
  // (below); gitCommandRunner is likewise reused there, and both stay constructed here for future
  // handlers to close over too.
  const gitCredentialStore = underClaim(new PrismaGitCredentialStore(prisma, credentialEncryption));
  const storageRoot = config.get('storageRoot');
  // Off-working-tree store for captured conflict stages and pre-operation undo snapshots — rooted
  // outside every project's working tree (never under storageRoot): a pull or switch stages ALL
  // project content before pinning it, and an import replaces a project's working tree wholesale, so
  // a store nested inside one would be committed or deleted while a conflict awaits resolution.
  const conflictStageStore = underClaim(new FilesystemConflictStageStore(config.get('conflictStoreRoot')));
  const projectRepository = underClaim(new PrismaProjectRepository(prisma));
  // Provider REST calls (webhooks, and telling a missing repository from a rejected token) run here,
  // the only process allowed to reach a provider, under the same egress rules as git itself.
  const providerApiClient = createProviderApiClient({
    allowedHosts: config.get('egressAllowedHosts'),
    loopbackExemptHosts: config.get('devLoopbackRemoteHosts'),
    timeoutMs: config.get('webhookProviderTimeoutMs'),
    egressGuard: new RemoteEgressGuard({
      allowedHosts: config.get('egressAllowedHosts'),
      loopbackExemptHosts: config.get('devLoopbackRemoteHosts'),
      userDataCenterServers,
      internalHosts,
    }),
    pinnedTransport,
  });
  // Bitbucket Cloud answers git with 401 for a repository that does not exist, even to a valid
  // token; its REST API answers 404, which is what the user needs to hear.
  const repositoryLookup = createRepositoryLookup(
    [bitbucketCloudRepositoryLocator(config.get('webhookBitbucketCloudApiUrl'))],
    providerApiClient,
  );
  const gitCommandRunner = new RealGitCommandRunner(
    storageRoot,
    config.get('egressAllowedHosts'),
    undefined,
    conflictStageStore,
    config.get('maxRepoSizeMB'),
    config.get('lfsThresholdBytes'),
    config.get('devLoopbackRemoteHosts'),
    userDataCenterServers,
    internalHosts,
    repositoryLookup,
  );

  // Adapts this app's structured pino logger to the domain's minimal `Logger` port (best-effort
  // `warn`-only sink), the same shape apps/api's `requestLogger` adapter presents.
  const useCaseLogger: Logger = {
    warn: (message, meta) => logger.warn(meta ?? {}, message),
  };

  // Hoisted so both the IMPORT handler (below) and the short-op use cases (status/stage/commit)
  // share one instance each, rather than each constructing its own redundant Prisma wrapper.
  // `assetRepository` and `fileStore` are also shared with the PULL handler's `GitChangeReconciler`
  // below, for the same reason.
  const fileNodeRepository = underClaim(new PrismaFileNodeRepository(prisma));
  const documentRepository = underClaim(new PrismaDocumentRepository(prisma));
  const assetRepository = underClaim(new PrismaAssetRepository(prisma));
  // The CONTENT-BYTES projection path — deliberately `contentStorageRoot`, NOT `storageRoot`
  // (that root is this worker's own git working-tree directory). See
  // `config/git-worker-config.ts`'s docs on why the two must never be conflated.
  const fileStore = underClaim(new FilesystemProjectFileStore(config.get('contentStorageRoot')));
  const gitRepositoryRepository = underClaim(new PrismaGitRepositoryRepository(prisma));
  // A guided connection's token runs out after a few hours. Whatever contacts the remote takes the
  // credential from here, where it is renewed first. An import or first publish runs with a token typed
  // in a moment ago, so it reads the store directly.
  const apiTls = config.get('apiInternalTls');
  const renewingCredentials = createRenewingCredentialSource({
    store: gitCredentialStore,
    renewals: new PrismaGitCredentialRenewals(prisma, credentialEncryption),
    renewer: new HttpGitCredentialRenewer({
      baseUrl: config.get('apiInternalUrl'),
      ...(apiTls.cert && apiTls.key && apiTls.ca
        ? { tls: { cert: readFileSync(apiTls.cert), key: readFileSync(apiTls.key), ca: readFileSync(apiTls.ca) } }
        : {}),
    }),
    gitRepositoryRepository,
    logger,
  });
  const projectMemberRepository = underClaim(new PrismaProjectMemberRepository(prisma));
  // Every commit a member causes — a commit, an amend, an initial publish, a merge — is authored by
  // them, under the address their preferences choose (see `resolveCommitAuthor` in the domain package).
  const userRepository = new PrismaUserRepository(prisma);
  const editorPreferencesRepository = new PrismaEditorPreferencesRepository(prisma);

  // Hoisted above the handlers map (moved up from beside the short-op use cases below) so the
  // PULL handler's `PullChangesUseCase`/`GitChangeReconciler` can share these same instances too.
  // `CommitChangesUseCase` (below) needs a live read of each staged open document's current
  // collaborative text before it commits; `HttpCollaborativeContentEditor` (the same adapter
  // apps/api's DI container builds — `apps/api/src/di/stores.ts`) implements both the editor and
  // reader ports, so it is constructed here and passed as the reader everywhere one is needed.
  const collaborationSessionRepository = new PrismaCollaborationSessionRepository(prisma);
  const collabEditTls = config.get('collab.editTls');
  const useCollabEditMtls = Boolean(collabEditTls.cert && collabEditTls.key && collabEditTls.ca);
  const collaborativeContentReader = underClaim(new HttpCollaborativeContentEditor({
    baseUrl: config.get('collab.editUrl'),
    ...(config.get('collab.editSecret') ? { secret: config.get('collab.editSecret') } : {}),
    ...(useCollabEditMtls
      ? {
          tls: {
            cert: readFileSync(collabEditTls.cert),
            key: readFileSync(collabEditTls.key),
            ca: readFileSync(collabEditTls.ca),
          },
        }
      : {}),
  }));

  // Lands a clean PULL merge's change-set into the project — reuses the exact per-file
  // construction the IMPORT flow uses (id minting, path normalization, AsciiDoc/theme-versus-asset
  // classification), so a file that arrives through a pull is indistinguishable from one that
  // arrived through the original import. `HttpCollaborativeContentEditor` implements the writer
  // port too, so the same `collaborativeContentReader` instance is passed as writer and reader.
  const gitChangeReconciler = new GitChangeReconciler(
    fileNodeRepository,
    documentRepository,
    assetRepository,
    fileStore,
    collaborationSessionRepository,
    collaborativeContentReader,
    collaborativeContentReader,
    useCaseLogger,
  );

  // Push webhooks: the provider calls the API on every push, so a repository whose webhook is active
  // is fetched when it changed rather than every few seconds. Registration and deletion are provider
  // REST calls, so they run here — the only process allowed to reach a provider — under the same
  // egress allowlist and SSRF guard as git itself. The secret is encrypted with the credential key.
  const repositoryWebhookRepository = new PrismaRepositoryWebhookRepository(prisma.gitRepositoryWebhook, credentialEncryption);
  const webhookRegistrars = createWebhookRegistrarRegistry(
    providerApiClient,
    { github: config.get('webhookGithubApiUrl'), bitbucketCloud: config.get('webhookBitbucketCloudApiUrl') },
  );
  const buildCallbackUrl = webhookCallbackUrlBuilder(config.get('webhookPublicBaseUrl'));
  const callbackUrlFor = buildCallbackUrl === null
    ? null
    : (provider: GitProvider, id: RepositoryWebhookId) => buildCallbackUrl(provider.value, id.value);
  const webhookReconciler = createWebhookReconciler({
    ensure: new EnsureRepositoryWebhookUseCase(repositoryWebhookRepository, webhookRegistrars, {
      // A delivery is acted on by the background refresh, so without it a webhook would do nothing.
      callbackUrlFor: config.get('backgroundRefreshEnabled') ? callbackUrlFor : null,
      retryIntervalMs: config.get('webhookRegistrationRetryIntervalMs'),
      verifyIntervalMs: config.get('webhookVerifyIntervalMs'),
    }),
    credentialSource: orNoCredential(renewingCredentials),
    logger,
  });
  // The scheduler's sweep keeps webhooks registered; a new connection settles its own at once, so the
  // settings page never claims to be setting up updates this server does not offer.
  const settleWebhook = createSettleWebhook({ gitRepositoryRepository, reconciler: webhookReconciler, logger });

  // Undo, discard and completion look at what the project holds before they change it, so whatever other
  // processes are writing has to be in place by then. Queued operations wait in their handlers below.
  const contentWrites = new PrismaProjectContentWrites(prisma);
  const settledContentFlusher = flushingAfterContentWrites(contentWrites, collaborativeContentReader);
  const buildUndoPullUseCase = (operations: GitOperationRepository): UndoPullUseCase =>
    new UndoPullUseCase(
      projectMemberRepository,
      auditLogRepository,
      gitRepositoryRepository,
      operations,
      gitCommandRunner,
      conflictStageStore,
      gitChangeReconciler,
      settledContentFlusher,
      useCaseLogger,
    );
  // Discard reuses the SAME `gitChangeReconciler` the PULL handler below lands with.
  const buildDiscardChangesUseCase = (operations: GitOperationRepository): DiscardChangesUseCase =>
    new DiscardChangesUseCase(
      projectMemberRepository,
      auditLogRepository,
      gitRepositoryRepository,
      operations,
      gitCommandRunner,
      conflictStageStore,
      gitChangeReconciler,
      settledContentFlusher,
      useCaseLogger,
    );

  const handlers: GitOperationHandlerRegistry = {
    IMPORT: withWebhookSettledAfterOperation(createImportHandler({
      projectRepository,
      fileNodeRepository,
      documentRepository,
      assetRepository,
      fileStore,
      gitRepositoryRepository,
      commandRunner: gitCommandRunner,
      projectMemberRepository,
      auditLogRepository,
      credentialSource: gitCredentialStore,
      logger: useCaseLogger,
    }), settleWebhook),
    INITIALIZE: withWebhookSettledAfterOperation(createInitializeHandler({
      gitRepositoryRepository,
      commandRunner: gitCommandRunner,
      gitOperationRepository,
      projectMemberRepository,
      auditLogRepository,
      userRepository,
      editorPreferencesRepository,
      credentialSource: gitCredentialStore,
      logger: useCaseLogger,
    }), settleWebhook),
    PUSH: createPushHandler({
      projectMemberRepository,
      auditLogRepository,
      gitRepositoryRepository,
      commandRunner: gitCommandRunner,
      credentialSource: renewingCredentials,
      logger: useCaseLogger,
    }),
    PULL: afterContentWrites(contentWrites, createPullHandler({
      projectMemberRepository,
      auditLogRepository,
      gitRepositoryRepository,
      gitOperationRepository,
      commandRunner: gitCommandRunner,
      fileNodeRepository,
      documentRepository,
      collaborativeContentReader,
      collaborationSessionRepository,
      reconciler: gitChangeReconciler,
      userRepository,
      editorPreferencesRepository,
      credentialSource: renewingCredentials,
      logger: useCaseLogger,
    })),
    BRANCH_SWITCH: afterContentWrites(contentWrites, createSwitchBranchHandler({
      projectMemberRepository,
      auditLogRepository,
      gitRepositoryRepository,
      gitOperationRepository,
      commandRunner: gitCommandRunner,
      fileNodeRepository,
      documentRepository,
      collaborativeContentReader,
      collaborationSessionRepository,
      reconciler: gitChangeReconciler,
      credentialSource: renewingCredentials,
      largeFiles: gitCommandRunner,
      logger: useCaseLogger,
    })),
    // A discard and an undo run directly, below. They get here only when that run was cut short, or could
    // not bring its changes into the whole project, and are then finished.
    DISCARD: afterContentWrites(
      contentWrites,
      createResumedActionHandler(buildDiscardChangesUseCase(gitOperationRepository), useCaseLogger),
    ),
    UNDO_PULL: afterContentWrites(
      contentWrites,
      createResumedActionHandler(buildUndoPullUseCase(gitOperationRepository), useCaseLogger),
    ),
    // The background remote-refresh scheduler (below) enqueues a FETCH per connected repo; this
    // handler runs the refs-only refresh when the run loop claims it, so the fetch is serialized
    // against user pull/push/switch through the same single-flight queue rather than racing them.
    FETCH: createFetchHandler({
      gitRepositoryRepository,
      commandRunner: gitCommandRunner,
      credentialSource: renewingCredentials,
      logger: useCaseLogger,
      webhookRepository: repositoryWebhookRepository,
    }),
  };

  // The short git ops (status/behind-ahead/stage/unstage/commit) run synchronously, worker-side, through the
  // internal RPC server `src/index.ts` starts once this composition root resolves — see that
  // file for the `startInternalGitServer` call.
  // Status flushes the project's pending collaborative write-backs first (best-effort, short
  // timeout) so an edit typed seconds ago is in the working tree it reads, not still debounced in
  // the collab server. The same HTTP adapter implements the flusher port.
  const getGitStatusUseCase = new GetGitStatusUseCase(
    gitRepositoryRepository,
    gitCommandRunner,
    useCaseLogger,
    collaborativeContentReader,
  );
  const getBehindAheadUseCase = new GetBehindAheadUseCase(gitRepositoryRepository, gitCommandRunner, useCaseLogger);
  const stageChangesUseCase = new StageChangesUseCase(
    projectMemberRepository,
    auditLogRepository,
    gitRepositoryRepository,
    gitOperationRepository,
    gitCommandRunner,
    useCaseLogger,
  );
  const commitChangesUseCase = new CommitChangesUseCase(
    projectMemberRepository,
    auditLogRepository,
    gitRepositoryRepository,
    gitOperationRepository,
    gitCommandRunner,
    fileNodeRepository,
    documentRepository,
    collaborativeContentReader,
    collaborationSessionRepository,
    userRepository,
    editorPreferencesRepository,
    useCaseLogger,
  );
  // Connect (attaching an existing project to an already-existing remote — no clone, no push) runs
  // SYNC over this same internal RPC seam: it must run here rather than being enqueued because it
  // calls `checkRemoteAccess` (`git ls-remote`) against the real `GitCommandRunner`, exactly like
  // status/commit above.
  const connect = withWebhookSettled(createConnectOpFunction({
    gitRepositoryRepository,
    gitCredentialStore,
    gitCommandRunner,
    gitOperationRepository,
    projectMemberRepository,
    auditLogRepository,
    logger: useCaseLogger,
  }), settleWebhook);
  // The connect/import/initialize forms' branch lookup and the verified credential rotation both
  // run an authenticated `ls-remote`, so they too run SYNC over this seam against the real runner —
  // under the same egress allowlist and SSRF guard as every other remote contact.
  const listRemoteBranches = createListRemoteBranchesOpFunction({ gitCommandRunner });
  // Hooks a deleted project left on its provider: the API records them (it may not call providers)
  // before the deletion cascades; this process deletes them, retrying with a back-off.
  const webhookCleanup = createWebhookCleanup({
    sweep: new SweepPendingWebhookDeregistrationsUseCase(
      new PrismaPendingWebhookDeregistrationRepository(prisma, credentialEncryption),
      projectRepository,
      webhookRegistrars,
      {
        callbackUrlFor,
        retryIntervalMs: config.get('webhookRegistrationRetryIntervalMs'),
        maxRetryIntervalMs: 24 * 60 * 60 * 1000,
        maxAttempts: 10,
        batchSize: 20,
      },
    ),
  });
  const deregisterWebhook = createDeregisterWebhookOpFunction({
    gitRepositoryRepository,
    credentialSource: orNoCredential(renewingCredentials),
    deregister: new DeregisterRepositoryWebhookUseCase(repositoryWebhookRepository, webhookRegistrars),
  });
  // A rotated token may be allowed to manage webhooks where the old one was not: retry at once.
  const rotateCredential = withWebhookSettled(withWebhookRearmedOnRotation(
    createRotateCredentialOpFunction({
      gitRepositoryRepository,
      gitCredentialStore,
      gitCommandRunner,
      projectMemberRepository,
      auditLogRepository,
      logger: useCaseLogger,
    }),
    repositoryWebhookRepository,
  ), settleWebhook);
  // A connection that predates attaching (or whose worker storage was lost) has a repository row but
  // no working tree; this restores one with the stored credential, decrypted here at call time.
  const reattach = withCredentialRefusalAsResult(createReattachOpFunction({
    gitRepositoryRepository,
    gitCredentialStore: renewingCredentials,
    gitCommandRunner,
    gitOperationRepository,
    projectMemberRepository,
    auditLogRepository,
    logger: useCaseLogger,
  }));
  const getBranchesUseCase = new GetBranchesUseCase(gitRepositoryRepository, gitCommandRunner, useCaseLogger);
  const createBranchUseCase = new CreateBranchUseCase(
    projectMemberRepository,
    auditLogRepository,
    gitRepositoryRepository,
    gitCommandRunner,
    useCaseLogger,
    gitCommandRunner,
  );
  // A new branch asks the remote whether the name is taken; without a usable credential it falls back
  // to what the last fetch saw, so a credential problem never stops a local branch from being created.
  const branchCreationCredentials = orNoCredential(renewingCredentials);
  const loadBranchCreationCredential = async (projectId: ProjectId): Promise<DecryptedCredential | null> => {
    try {
      return await branchCreationCredentials.loadDecrypted(projectId);
    } catch (error) {
      logger.warn({ err: error instanceof Error ? error.name : 'unknown' }, 'Could not load the credential to check a new branch name on the remote');
      return null;
    }
  };
  // Complete, undo and discard run SYNC over this same internal RPC seam rather than through the queue.
  // Each has an operation in RUNNING while it does the git work in-line, outside the run loop that
  // heartbeats queued jobs; each call therefore gets its own heartbeating view of the repository, or a
  // resolve slower than the stale threshold would be reclaimed (and its merge aborted) mid-flight.
  const operationsHeldHere = new OperationsHeldHere();
  const withOperationHeartbeat = async <T>(run: (operations: HeartbeatingGitOperationRepository) => Promise<T>): Promise<T> => {
    const operations = new HeartbeatingGitOperationRepository(gitOperationRepository, {
      heartbeatIntervalMs: config.get('heartbeatIntervalMs'),
      confirmedForMs: config.get('staleHeartbeatAfterMs') / 2,
      onHeartbeatError: (error, operationId) =>
        logger.warn({ err: error, operationId: operationId.value }, 'git-worker heartbeat refresh failed'),
      heldHere: operationsHeldHere,
    });
    return operations.run(() => run(operations));
  };
  const buildCompleteMergeUseCase = (operations: HeartbeatingGitOperationRepository): CompleteMergeUseCase =>
    new CompleteMergeUseCase(
      projectMemberRepository,
      auditLogRepository,
      gitRepositoryRepository,
      operations,
      gitCommandRunner,
      gitChangeReconciler,
      userRepository,
      editorPreferencesRepository,
      settledContentFlusher,
      useCaseLogger,
    );
  // The three conflict read/resolve ops likewise run SYNC over this same internal RPC seam,
  // reading/editing the project's EXISTING awaiting operation's `GitConflict` rows rather than
  // enqueuing new work.
  const listConflictsUseCase = new ListConflictsUseCase(gitOperationRepository);
  const getConflictStagesUseCase = new GetConflictStagesUseCase(gitOperationRepository, conflictStageStore);
  const resolveConflictsUseCase = new ResolveConflictsUseCase(
    projectMemberRepository,
    auditLogRepository,
    gitOperationRepository,
    conflictStageStore,
    useCaseLogger,
  );

  // The three read-only history/diff/blame ops likewise run SYNC over this same internal RPC seam
  // (a local git-log/diff/blame read, not a mutating action) — no single-flight guard, and no
  // domain-level role check: the calling route's own VIEWER-tier membership gate is the check.
  const getHistoryUseCase = new GetHistoryUseCase(gitRepositoryRepository, gitCommandRunner, userRepository, useCaseLogger);
  const getDiffUseCase = new GetDiffUseCase(
    gitRepositoryRepository,
    gitCommandRunner,
    fileNodeRepository,
    documentRepository,
    collaborationSessionRepository,
    collaborativeContentReader,
    useCaseLogger,
  );
  const getBlameUseCase = new GetBlameUseCase(gitRepositoryRepository, gitCommandRunner, userRepository, useCaseLogger);
  // The whole-change diff viewer's two reads: the changed-file list (which, for the working tree,
  // flushes pending live edits first, exactly as status does) and one file's two full sides.
  const listChangedFilesUseCase = new ListChangedFilesUseCase(
    gitRepositoryRepository,
    gitCommandRunner,
    useCaseLogger,
    collaborativeContentReader,
  );
  const getFileDiffUseCase = new GetFileDiffUseCase(
    gitRepositoryRepository,
    gitCommandRunner,
    fileNodeRepository,
    documentRepository,
    collaborationSessionRepository,
    collaborativeContentReader,
    useCaseLogger,
  );

  // Unlike history/diff/blame, the pull/push previews DO self-gate role (EDITOR) inside their own
  // use case, the same tier PullChangesUseCase/PushChangesUseCase require — a pull preview's live
  // fetch authenticates with the project's stored credential exactly like a real pull, so this is
  // not a plain read-only check every project member may run. previewPull additionally decrypts the
  // stored credential here (mirroring the PULL/PUSH dispatch handlers' own `credentialSource`), since
  // a sync RPC op fn has no separate dispatch-handler layer to do that ahead of time.
  const previewPull = withCredentialRefusalAsResult(createPreviewPullOpFunction({
    projectMemberRepository,
    auditLogRepository,
    gitRepositoryRepository,
    gitCommandRunner,
    userRepository,
    gitCredentialStore: renewingCredentials,
    logger: useCaseLogger,
  }));
  const previewPush = createPreviewPushOpFunction({
    projectMemberRepository,
    auditLogRepository,
    gitRepositoryRepository,
    gitCommandRunner,
    userRepository,
    logger: useCaseLogger,
  });

  // What the user reviews before a discard: the same reading the discard itself repeats under its
  // guard and compares against, so both go through the one flusher and runner.
  const previewDiscardUseCase = new PreviewDiscardUseCase(
    projectMemberRepository,
    auditLogRepository,
    gitRepositoryRepository,
    gitCommandRunner,
    collaborativeContentReader,
    useCaseLogger,
  );
  // Amend likewise runs SYNC over this same internal RPC seam: a whole-project mutating git action
  // (EDITOR-tier), so it self-gates role and takes the project's single-flight guard just like commit.
  const amendCommitUseCase = new AmendCommitUseCase(
    projectMemberRepository,
    auditLogRepository,
    gitRepositoryRepository,
    gitOperationRepository,
    gitCommandRunner,
    fileNodeRepository,
    documentRepository,
    collaborativeContentReader,
    collaborationSessionRepository,
    userRepository,
    editorPreferencesRepository,
    useCaseLogger,
  );

  // Bound as the internal RPC server's op fns (`src/index.ts`): each converts the raw UUID
  // strings the transport validated into the domain's own `ProjectId`/`UserId` value objects at
  // this boundary, then hands the request straight to the use case's own `execute`.
  // An open project tab re-reads its status and ahead/behind counts every few seconds; those reads
  // are what tell the background refresh which repositories somebody is looking at right now.
  const projectActivityTracker = createProjectActivityTracker({
    activeWindowMs: config.get('backgroundRefreshActiveWindowMs'),
  });
  const getStatus = (input: {
    projectId: string;
    actorId: string;
    includeIgnored?: boolean;
  }): Promise<Result<GetGitStatusResult, DomainError>> => {
    projectActivityTracker.recordActivity(input.projectId);
    return getGitStatusUseCase.execute({
      projectId: ProjectId.create(input.projectId),
      ...(input.includeIgnored === true ? { includeIgnored: true } : {}),
    });
  };
  const getBehindAhead = (input: { projectId: string; actorId: string }): Promise<Result<GitBehindAhead, DomainError>> => {
    projectActivityTracker.recordActivity(input.projectId);
    return getBehindAheadUseCase.execute({ projectId: ProjectId.create(input.projectId) });
  };
  const stage = (input: { projectId: string; actorId: string; paths: readonly string[] }): Promise<Result<StageChangesResult, DomainError>> =>
    stageChangesUseCase.execute({
      projectId: ProjectId.create(input.projectId),
      actorId: UserId.create(input.actorId),
      paths: input.paths,
      action: 'stage',
    });
  const unstage = (input: { projectId: string; actorId: string; paths: readonly string[] }): Promise<Result<StageChangesResult, DomainError>> =>
    stageChangesUseCase.execute({
      projectId: ProjectId.create(input.projectId),
      actorId: UserId.create(input.actorId),
      paths: input.paths,
      action: 'unstage',
    });
  const commit = (input: {
    projectId: string;
    actorId: string;
    message: string;
    paths?: readonly string[];
  }): Promise<Result<CommitChangesResult, DomainError>> =>
    commitChangesUseCase.execute({
      projectId: ProjectId.create(input.projectId),
      actorId: UserId.create(input.actorId),
      message: input.message,
      ...(input.paths === undefined ? {} : { paths: input.paths }),
    });
  const getBranches = (input: { projectId: string; actorId: string }): Promise<Result<GetBranchesResult, DomainError>> =>
    getBranchesUseCase.execute({ projectId: ProjectId.create(input.projectId) });
  const createBranch = async (input: { projectId: string; actorId: string; name: string }): Promise<Result<CreateBranchResult, DomainError>> => {
    const projectId = ProjectId.create(input.projectId);
    const credential = await loadBranchCreationCredential(projectId);
    return createBranchUseCase.execute({
      projectId,
      actorId: UserId.create(input.actorId),
      name: input.name,
      ...(credential === null
        ? {}
        : { remoteCredential: { token: credential.token, accountUsername: credential.accountUsername, serverUrl: credential.serverUrl } }),
    });
  };
  const completePull = async (
    input: { projectId: string; actorId: string },
  ): Promise<Result<CompleteMergeWireResult, DomainError>> => {
    const result = await withOperationHeartbeat((operations) =>
      buildCompleteMergeUseCase(operations).execute({
        projectId: ProjectId.create(input.projectId),
        actorId: UserId.create(input.actorId),
      }),
    );
    return result.success ? { success: true, value: mapOperationId(result.value) } : result;
  };
  const undoPull = async (
    input: { projectId: string; actorId: string; operationId?: string },
  ): Promise<Result<UndoPullWireResult, DomainError>> => {
    const result = await withOperationHeartbeat((operations) =>
      buildUndoPullUseCase(operations).execute({
        projectId: ProjectId.create(input.projectId),
        actorId: UserId.create(input.actorId),
        ...(input.operationId === undefined ? {} : { operationId: GitOperationId.create(input.operationId) }),
      }),
    );
    return result.success ? { success: true, value: mapOperationId(result.value) } : result;
  };
  const listConflicts = async (
    input: { projectId: string; actorId: string },
  ): Promise<Result<ListConflictsWireResult, DomainError>> => {
    const result = await listConflictsUseCase.execute({ projectId: ProjectId.create(input.projectId) });
    return result.success ? { success: true, value: mapOperationId(result.value) } : result;
  };
  const getConflictStages = (
    input: { projectId: string; actorId: string; path: string },
  ): Promise<Result<GetConflictStagesResult, DomainError>> =>
    getConflictStagesUseCase.execute({ projectId: ProjectId.create(input.projectId), path: input.path });
  const resolveConflict = (
    input: {
      projectId: string;
      actorId: string;
      path: string;
      resolution: ConflictResolution;
      mergedContent?: string;
      stagesVersion?: string;
    },
  ): Promise<Result<ResolveConflictsResult, DomainError>> =>
    resolveConflictsUseCase.execute({
      projectId: ProjectId.create(input.projectId),
      actorId: UserId.create(input.actorId),
      path: input.path,
      resolution: input.resolution,
      ...(input.mergedContent === undefined ? {} : { mergedContent: input.mergedContent }),
      ...(input.stagesVersion === undefined ? {} : { stagesVersion: input.stagesVersion }),
    });
  const getHistory = async (
    input: HistoryRequest,
  ): Promise<Result<GetHistoryWireResult, DomainError>> => {
    const result = await getHistoryUseCase.execute({
      projectId: ProjectId.create(input.projectId),
      ...(input.path === undefined ? {} : { path: input.path }),
      ...(input.limit === undefined ? {} : { limit: input.limit }),
      ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
      ...(input.messageFilter === undefined ? {} : { messageFilter: input.messageFilter }),
      ...(input.authorFilter === undefined ? {} : { authorFilter: input.authorFilter }),
    });
    if (!result.success) return result;
    return {
      success: true,
      value: { commits: mapHistoryCommitsToWire(result.value.commits), nextCursor: result.value.nextCursor },
    };
  };
  const getDiff = (
    input: { projectId: string; actorId: string; path?: string; from?: string; to?: string },
  ): Promise<Result<GitDiffResult, DomainError>> =>
    getDiffUseCase.execute({
      projectId: ProjectId.create(input.projectId),
      ...(input.path === undefined ? {} : { path: input.path }),
      ...(input.from === undefined ? {} : { from: input.from }),
      ...(input.to === undefined ? {} : { to: input.to }),
    });
  const getBlame = async (
    input: { projectId: string; actorId: string; path: string; ref?: string },
  ): Promise<Result<GetBlameWireResult, DomainError>> => {
    const result = await getBlameUseCase.execute({
      projectId: ProjectId.create(input.projectId),
      path: input.path,
      ...(input.ref === undefined ? {} : { ref: input.ref }),
    });
    if (!result.success) return result;
    return { success: true, value: { lines: mapBlameLinesToWire(result.value.lines) } };
  };
  const listChangedFiles = async (
    input: { projectId: string; actorId: string; commit?: string },
  ): Promise<Result<ChangedFilesWireResult, DomainError>> => {
    const result = await listChangedFilesUseCase.execute({
      projectId: ProjectId.create(input.projectId),
      ...(input.commit === undefined ? {} : { commit: input.commit }),
    });
    if (!result.success) return result;
    return { success: true, value: { files: mapChangedFilesToWire(result.value.files) } };
  };
  const getFileDiff = (
    input: { projectId: string; actorId: string; path: string; oldPath?: string; commit?: string },
  ): Promise<Result<FileDiff, DomainError>> =>
    getFileDiffUseCase.execute({
      projectId: ProjectId.create(input.projectId),
      path: input.path,
      ...(input.oldPath === undefined ? {} : { oldPath: input.oldPath }),
      ...(input.commit === undefined ? {} : { commit: input.commit }),
    });
  const previewDiscard = (
    input: { projectId: string; actorId: string; restore?: { path: string; fromCommit: string } },
  ): Promise<Result<DiscardPlan, DomainError>> =>
    previewDiscardUseCase.execute({
      projectId: ProjectId.create(input.projectId),
      actorId: UserId.create(input.actorId),
      ...(input.restore === undefined ? {} : { restore: input.restore }),
    });
  const discard = (
    input: { projectId: string; actorId: string; paths: readonly string[]; fingerprint: string; fromCommit?: string },
  ): Promise<Result<DiscardChangesResult, DomainError>> =>
    withOperationHeartbeat((operations) =>
      buildDiscardChangesUseCase(operations).execute({
        projectId: ProjectId.create(input.projectId),
        actorId: UserId.create(input.actorId),
        paths: input.paths,
        fingerprint: input.fingerprint,
        ...(input.fromCommit === undefined ? {} : { fromCommit: input.fromCommit }),
      }),
    );
  const amend = (
    input: { projectId: string; actorId: string; message?: string },
  ): Promise<Result<AmendCommitResult, DomainError>> =>
    amendCommitUseCase.execute({
      projectId: ProjectId.create(input.projectId),
      actorId: UserId.create(input.actorId),
      ...(input.message === undefined ? {} : { message: input.message }),
    });

  const loop: GitWorkerLoop = createGitWorkerLoop({
    gitOperationRepository,
    auditLogRepository,
    handlers,
    recoverWorkingTree: (operation) =>
      recoverInterruptedGitState(resolveWorkingTreePath(storageRoot, operation.projectId)),
    logger,
    pollIntervalMs: config.get('pollIntervalMs'),
    heartbeatIntervalMs: config.get('heartbeatIntervalMs'),
    staleHeartbeatAfterMs: config.get('staleHeartbeatAfterMs'),
    maxConcurrentOperations: config.get('maxConcurrentOperations'),
    heldHere: operationsHeldHere,
  });

  // Periodically enqueues a FETCH GitOperation for every connected repository so a "behind by N —
  // pull available" prompt surfaces on its own. The scheduler only enqueues; the FETCH dispatch
  // handler above runs the actual refs-only refresh when the run loop claims the operation, which is
  // what serializes the background fetch against user pull/push/switch through the same single-flight
  // queue (no separate lock). Egress stays enforced by the use case's own fetch path.
  // Belt-and-braces backstop to the inline prune each content op runs: sweeps any orphaned
  // `refs/adc/undo/*` a crash left behind, keeping exactly one retained undo point per project. Runs
  // per connected repo alongside the FETCH enqueue below (skipping any repo with an active op).
  const undoReferenceSweeper = createUndoReferenceSweeper({
    storageRoot,
    gitOperationRepository,
    conflictStageStore,
    logger,
  });

  const remoteRefreshScheduler: RemoteRefreshScheduler = createRemoteRefreshScheduler({
    gitRepositoryRepository,
    gitOperationRepository,
    logger,
    intervalMs: config.get('backgroundRefreshIntervalMs'),
    idleIntervalMs: config.get('backgroundRefreshIdleIntervalMs'),
    activityTracker: projectActivityTracker,
    enabled: config.get('backgroundRefreshEnabled'),
    maxConcurrency: config.get('backgroundRefreshMaxConcurrency'),
    undoRefSweeper: undoReferenceSweeper,
    webhookRepository: repositoryWebhookRepository,
    webhookSafetyNetIntervalMs: config.get('webhookSafetyNetIntervalMs'),
    webhookReconciler,
    webhookCleanup,
  });

  let running = false;
  let identity: HeldWorkerIdentity | null = null;

  return {
    async start() {
      logger.info('git-worker starting');
      // Before anything is claimed: this identity's stale operations are resumed by this process alone.
      identity = await holdWorkerIdentity({
        workerId: config.get('workerId'),
        presence: options.workerPresence ?? new PrismaGitWorkerPresence(prisma),
        aliveWindowMs: config.get('staleHeartbeatAfterMs'),
        beatIntervalMs: config.get('heartbeatIntervalMs'),
        logger,
        // Another process resumes this one's operations now; anything this one still did would land
        // over its work.
        onLost: () => process.exit(1),
      });
      loop.start();
      remoteRefreshScheduler.start();
      running = true;
    },
    async shutdown() {
      logger.info('git-worker shutting down');
      await loop.stop();
      await remoteRefreshScheduler.stop();
      await identity?.leave();
      await prisma.$disconnect();
      running = false;
    },
    isRunning() {
      return running;
    },
    // Exposed beyond the GitWorkerApp contract so tests and a future story task's wiring can
    // reach the constructed adapters without re-deriving them.
    gitOperationRepository,
    gitCredentialStore,
    gitCommandRunner,
    conflictStageStore,
    auditLogRepository,
    config,
    // The internal RPC server's op fns — `src/index.ts` passes these straight to
    // `startInternalGitServer` once this composition root resolves.
    getStatus,
    getBehindAhead,
    stage,
    unstage,
    commit,
    connect,
    listRemoteBranches,
    rotateCredential,
    reattach,
    getBranches,
    createBranch,
    completePull,
    undoPull,
    listConflicts,
    getConflictStages,
    resolveConflict,
    getHistory,
    getDiff,
    getBlame,
    listChangedFiles,
    getFileDiff,
    previewDiscard,
    discard,
    amend,
    previewPull,
    previewPush,
    deregisterWebhook,
  };
}
