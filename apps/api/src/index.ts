import Fastify from 'fastify';
import path from 'path';
import { PrismaClient } from '@prisma/client';
import type {
  SessionEncryption,
  PrismaSessionStore,
  GitWorkerClient,
} from '@asciidocollab/infrastructure';
import { GitWorkerProjectGitAccess } from '@asciidocollab/infrastructure';
import type {
  UserRepository,
  ProjectRepository,
  FileNodeRepository,
  DocumentRepository,
  ProjectMemberRepository,
  GitRepositoryRepository,
  GitOperationRepository,
  ProjectContentWrites,
  GitCredentialStore,
  RepositoryWebhookRepository,
  PendingWebhookDeregistrationRepository,
  WebhookProviderAdapterRegistry,
  TemplateRepository,
  AssetRepository,
  AuditLogRepository,
  AuthAttemptTelemetryRepository,
  ExpiredRecords,
  PasswordResetTokenRepository,
  EmailChangeTokenRepository,
  UserInvitationRepository,
  EmailVerificationTokenRepository,
  SystemSettingRepository,
  SessionRepository,
  KeyBindingRepository,
  EditorPreferencesRepository,
  CollaborationSessionRepository,
  ProjectRenderConfigRepository,
  ProjectDictionaryRepository,
  ProjectAgentPolicyRepository,
  IgnoredLintRepository,
  ReviewCommentRepository,
  ReviewReactionRepository,
  ProjectFileStore,
  YjsStateStore,
  CollaborativeContentEditor,
  CollaborativeContentReader,
  CollaborativeContentWriter,
  CollaborativeContentSaver,
  CollaborativeRoomCloser,
  StructuredCollaborativeEditor,
  RegexEngine,
  PdfExtensionSourcePort,
  PasswordHasher,
  BreachChecker,
  CommonPasswordChecker,
  EmailSender,
  TokenGenerator,
  PasswordResetNotifier,
  EmailChangeNotifier,
  RegistrationInvitationNotifier,
  EmailVerificationNotifier,
  ActiveCloneRegistry,
  UploadContentChecks,
} from '@asciidocollab/domain';
import { loadConfig, getConfig } from './config';
import { createRepositories } from './di/repositories';
import { createStores } from './di/stores';
import { createServices } from './di/services';
import { registerPlugins } from './di/plugins';
import { registerRoutes } from './di/routes';
import { createAgentContainer } from './di/agent';
import type { AgentContainer } from './di/agent';
import { agentSweepsPlugin } from './plugins/agent-sweeps';
import { createInternalServer } from './internal-server';
import type { GitCredentialRenewal } from './lib/git-credential-renewal';
import { settleDeletedFiles } from './plugins/deleted-files-clean-up';
import { createShutdown } from './lib/graceful-shutdown';
import { provisionDemoProject } from './bootstrap/demo-project';
import { addPreconfiguredAgentClients } from './bootstrap/preconfigured-agent-clients';
import { openDatabase } from './bootstrap/database';
import { API_LOG_REDACT_PATHS, API_LOG_SERIALIZERS } from './lib/log-redaction';

/** Dependency container passed to `buildServer` to wire repositories and services. */
export interface AppContainer {
  /** Prisma client instance used to construct repositories. */
  prisma: PrismaClient;
  /** Collection of domain repository implementations. */
  repos: {
    /** Repository for user persistence. */
    user: UserRepository;
    /** Repository for project persistence. */
    project: ProjectRepository;
    /** Repository for file-node persistence. */
    fileNode: FileNodeRepository;
    /** Repository for document persistence. */
    document: DocumentRepository;
    /** Repository for project-member persistence. */
    projectMember: ProjectMemberRepository;
    /** Repository for git-repository persistence. */
    gitRepository: GitRepositoryRepository;
    /** Repository for whole-project git operations: the durable work-list, single-flight guard, and write-lock check. */
    gitOperation: GitOperationRepository;
    /** Announces writes to project files, for git to wait for. */
    contentWrites: ProjectContentWrites;
    /** Repository for template persistence. */
    template: TemplateRepository;
    /** Repository for asset persistence. */
    asset: AssetRepository;
    /** Repository for audit-log persistence. */
    auditLog: AuditLogRepository;
    /** Repository for failed sign-in telemetry persistence. */
    authAttemptTelemetry: AuthAttemptTelemetryRepository;
    expiredRecords: ExpiredRecords;
    /** Repository for password-reset-token persistence. */
    passwordResetToken: PasswordResetTokenRepository;
    /** Repository for email-change-token persistence. */
    emailChangeToken: EmailChangeTokenRepository;
    /** Repository for user-invitation persistence. */
    userInvitation: UserInvitationRepository;
    /** Repository for email-verification-token persistence. */
    emailVerificationToken: EmailVerificationTokenRepository;
    /** Repository for system-setting persistence. */
    systemSetting: SystemSettingRepository;
    /** Repository for session persistence. */
    session: SessionRepository;
    /** Repository for user key bindings. */
    keyBinding: KeyBindingRepository;
    /** Repository for editor preferences. */
    editorPreferences: EditorPreferencesRepository;
    /** Repository for active collaboration sessions. */
    collaborationSession: CollaborationSessionRepository;
    /** Repository for project render-config persistence. */
    projectRenderConfig: ProjectRenderConfigRepository;
    /** Repository for the project's shared grammar dictionary. */
    projectDictionary: ProjectDictionaryRepository;
    /** Repository for the project's agent policy. */
    projectAgentPolicy: ProjectAgentPolicyRepository;
    /** Repository for per-user, per-document ignored grammar lints. */
    ignoredLint: IgnoredLintRepository;
    /** Repository for review comments/tasks persistence. */
    reviewComment: ReviewCommentRepository;
    /** Repository for review reactions persistence. */
    reviewReaction: ReviewReactionRepository;
  };
  /** Storage adapters for file and Yjs state persistence. */
  stores?: {
    /** Filesystem-backed store for user-visible project files. */
    fileStore: ProjectFileStore;
    /** Filesystem-backed store for Yjs collaborative state. */
    yjsStateStore: YjsStateStore;
    /** Applies content edits to, reads live content from and lands saves in collaborative documents (Yjs source of truth). */
    collaborativeContentEditor: CollaborativeContentEditor & CollaborativeContentReader & CollaborativeContentWriter & CollaborativeContentSaver & CollaborativeRoomCloser;
    /** Applies selection-/regex-aware structured replacements to collaborative documents. */
    structuredCollaborativeEditor: StructuredCollaborativeEditor;
    /** Linear-time (RE2) engine for compiling and matching untrusted user regexes. */
    regexEngine: RegexEngine;
    /** Reads administrator-provided PDF converter extensions; the only route to that folder. */
    pdfExtensionSource: PdfExtensionSourcePort;
    /** Transport-only client for the git-worker's synchronous internal RPC endpoints (status, stage, unstage, commit). */
    gitWorkerClient: GitWorkerClient;
  };
  /** Collection of domain service implementations. */
  services: {
    /** Service for hashing and verifying passwords. */
    passwordHasher: PasswordHasher;
    /** Service for checking passwords against breach databases. */
    breachChecker: BreachChecker;
    /** Service for checking passwords against a common-password list. */
    commonPasswordChecker: CommonPasswordChecker;
    /** Service for sending transactional emails. */
    emailSender: EmailSender;
    /** Service for generating cryptographic tokens. */
    tokenGenerator: TokenGenerator;
    /** Service for encrypting and decrypting session data. */
    sessionEncryption: SessionEncryption;
    /** Prisma-backed session store for use with the auth plugin. Undefined if SESSION_SECRET is not set. */
    prismaSessionStore: PrismaSessionStore | undefined;
    /** Notifier for password-reset emails. */
    passwordResetNotifier: PasswordResetNotifier;
    /** Notifier for email-change confirmation emails. */
    emailChangeNotifier: EmailChangeNotifier;
    /** Notifier for registration-invitation emails. */
    registrationInvitationNotifier: RegistrationInvitationNotifier;
    /** Notifier for email-verification emails. */
    emailVerificationNotifier: EmailVerificationNotifier;
    /** Bounds each user to one clone in flight; shared by every request this server serves. */
    activeCloneRegistry: ActiveCloneRegistry;
    /** The content checks every binary upload passes: the media-type sniffer and the SVG validator. */
    uploadChecks: UploadContentChecks;
    /**
     * Store for the encrypted per-project git credential, keyed with the dedicated
     * `git.credentialEncryptionKey` (never the session encryption key). Undefined when no
     * Prisma client is configured.
     */
    gitCredentialStore: GitCredentialStore | undefined;
    /**
     * Renews the access tokens of guided connections, for the git worker to use. Undefined when no
     * Prisma client is configured.
     */
    gitCredentialRenewal: GitCredentialRenewal | undefined;
    /**
     * Encrypts/decrypts the OAuth guided-connect flow's stateless `state` parameter, keyed with the
     * dedicated `git.oauth.stateEncryptionKey` (never the session or credential encryption key).
     */
    gitOAuthStateEncryption: SessionEncryption;
    /**
     * Each connected repository's provider-webhook record and its encrypted signing secret. Read by
     * the public delivery endpoint to verify a signature; written only by the git-worker. Undefined
     * when no Prisma client is configured.
     */
    repositoryWebhookRepository: RepositoryWebhookRepository | undefined;
    /**
     * Records a deleted project's provider webhook for the git-worker to delete, before the deletion
     * cascades away the rows that deletion needs. Undefined when no Prisma client is configured.
     */
    pendingWebhookDeregistrations: PendingWebhookDeregistrationRepository | undefined;
    /** Per-provider signature verification and payload parsing for inbound webhook deliveries. */
    webhookProviderAdapters: WebhookProviderAdapterRegistry;
  };
  /** The authorization server and agent services; built from the database when not supplied. */
  agent?: AgentContainer;
}

/**
 * Builds and configures the Fastify server instance.
 *
 * @param overrides - Optional dependency overrides for testing.
 * @returns A configured Fastify instance ready to listen.
 */
export async function buildServer(overrides?: Partial<AppContainer>) {
  const appConfig = getConfig();

  const app = Fastify({
    // Behind a TLS-terminating reverse proxy this MUST be on, and it must be set
    // here rather than only read by individual plugins: Fastify derives
    // `request.protocol` and `request.ip` from X-Forwarded-* only when it is.
    //
    // Two things break silently without it:
    //   * @fastify/session refuses to issue a cookie marked `secure` unless
    //     `request.protocol === 'https'`, so login returns 200 with no
    //     Set-Cookie and the user can never authenticate;
    //   * every request appears to come from the proxy's address, so per-IP rate
    //     limits collapse into one shared bucket for all users.
    trustProxy: appConfig.api.trustProxy,
    logger: {
      level: 'info',
      redact: [...API_LOG_REDACT_PATHS],
      serializers: API_LOG_SERIALIZERS,
    },
  });

  app.decorate('config', appConfig);

  if (overrides?.prisma) {
    app.decorate('prisma', overrides.prisma);
  }

  if (overrides?.repos) {
    app.decorate('repos', overrides.repos);
  } else if (app.prisma) {
    app.decorate('repos', createRepositories(app.prisma));
  }

  if (overrides?.stores) {
    app.decorate('stores', overrides.stores);
  } else {
    app.decorate('stores', createStores(appConfig));
  }

  if (overrides?.services) {
    app.decorate('services', overrides.services);
  } else {
    app.decorate(
      'services',
      createServices({
        appConfig,
        prisma: app.prisma,
        commonPasswordsPath: path.join(__dirname, '..', 'data', 'common-passwords.txt'),
      }),
    );
  }

  await registerPlugins(app);

  // After the plugins: the container closes this process's agent streams, which a plugin decorates.
  if (overrides?.agent) {
    app.decorate('agent', overrides.agent);
  } else if (app.prisma) {
    app.decorate(
      'agent',
      createAgentContainer({
        config: appConfig,
        prisma: app.prisma,
        streams: app.agentStreams,
        auditLogs: app.repos.auditLog,
        members: app.repos.projectMember,
        systemSettings: app.repos.systemSetting,
        projects: app.repos.project,
        fileNodes: app.repos.fileNode,
        documents: app.repos.document,
        assets: app.repos.asset,
        gitRepositories: app.repos.gitRepository,
        fileStore: app.stores.fileStore,
        regexEngine: app.stores.regexEngine,
        events: app.projectEvents,
        users: app.repos.user,
        reviews: app.repos.reviewComment,
        contentWrites: app.repos.contentWrites,
        gitOperations: app.repos.gitOperation,
        yjsStateStore: app.stores.yjsStateStore,
        contentEditor: app.stores.collaborativeContentEditor,
        renderConfigs: app.repos.projectRenderConfig,
        uploadChecks: app.services.uploadChecks,
        onGitOperationQueued: (operation) => app.gitOperationWatcher.watch(operation),
        projectGit: new GitWorkerProjectGitAccess(app.stores.gitWorkerClient),
      }),
    );
    await app.register(agentSweepsPlugin);
  }

  return app;
}

/**
 * Registers all application routes on a fully-built server instance.
 * Called from `start()` in production; separate to allow tests to register
 * routes individually without conflicts.
 */
export async function registerAllRoutes(app: Awaited<ReturnType<typeof buildServer>>): Promise<void> {
  await registerRoutes(app);
}

async function start() {
  const configDirectory = path.join(__dirname, '..', 'config');
  loadConfig(configDirectory);

  const appConfig = getConfig();
  const databaseUrl = process.env.ASCIIDOCOLLAB_DATABASE_URL ?? 'postgresql://localhost:5432/dev';
  const prisma = await openDatabase(databaseUrl);
  const app = await buildServer({ prisma });
  await registerAllRoutes(app);

  // What the last process left of a deletion it did not finish.
  await settleDeletedFiles(app);

  // Seed (once) and reconcile the bundled read-only demo project, and grant read
  // access to existing users. Runs before we start listening so the tour is in
  // place the first time anyone loads the dashboard after an upgrade. It never
  // throws — a demo must not be able to block the API from booting.
  if (app.stores) {
    await provisionDemoProject({
      repos: {
        project: app.repos.project,
        projectMember: app.repos.projectMember,
        fileNode: app.repos.fileNode,
        document: app.repos.document,
        asset: app.repos.asset,
        projectRenderConfig: app.repos.projectRenderConfig,
        projectDictionary: app.repos.projectDictionary,
        systemSetting: app.repos.systemSetting,
      },
      fileStore: app.stores.fileStore,
      prisma,
      dataDir: path.join(__dirname, '..', 'data', 'demo-project'),
      logger: app.log,
    });
  }

  // Before listening, so that no assistant's first attempt to connect is taken for an unknown program.
  const stopAddingClients = await addPreconfiguredAgentClients({ seed: app.agent.seedClients, logger: app.log });

  await app.listen({ port: appConfig.api.port, host: appConfig.api.host });

  const internalServer = await createInternalServer({
    prisma,
    repos: app.repos,
    services: app.services,
    config: appConfig,
    fileTreeEventBus: app.fileTreeEventBus,
  });

  await internalServer.listen({
    port: appConfig.collab.internalPort,
    host: appConfig.collab.internalHost,
  });

  const shutdown = createShutdown({
    servers: [app, internalServer],
    disconnect: () => {
      stopAddingClients();
      return prisma.$disconnect();
    },
    logger: app.log,
    exit: (code) => process.exit(code),
  });

  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

if (require.main === module) {
  start().catch((error) => {
    process.stderr.write(`Fatal: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}

declare module 'fastify' {
  interface FastifyInstance {
    config: ReturnType<typeof getConfig>;
    prisma: PrismaClient;
    agent: AgentContainer;
    repos: {
      user: UserRepository;
      project: ProjectRepository;
      fileNode: FileNodeRepository;
      document: DocumentRepository;
      projectMember: ProjectMemberRepository;
      gitRepository: GitRepositoryRepository;
      gitOperation: GitOperationRepository;
      contentWrites: ProjectContentWrites;
      template: TemplateRepository;
      asset: AssetRepository;
      auditLog: AuditLogRepository;
      authAttemptTelemetry: AuthAttemptTelemetryRepository;
      expiredRecords: ExpiredRecords;
      passwordResetToken: PasswordResetTokenRepository;
      emailChangeToken: EmailChangeTokenRepository;
      userInvitation: UserInvitationRepository;
      emailVerificationToken: EmailVerificationTokenRepository;
      systemSetting: SystemSettingRepository;
      session: SessionRepository;
      keyBinding: KeyBindingRepository;
      editorPreferences: EditorPreferencesRepository;
      collaborationSession: CollaborationSessionRepository;
      reviewComment: ReviewCommentRepository;
      reviewReaction: ReviewReactionRepository;
      projectRenderConfig: ProjectRenderConfigRepository;
      projectDictionary: ProjectDictionaryRepository;
      projectAgentPolicy: ProjectAgentPolicyRepository;
      ignoredLint: IgnoredLintRepository;
    };
    stores: {
      fileStore: ProjectFileStore;
      yjsStateStore: YjsStateStore;
      collaborativeContentEditor: CollaborativeContentEditor & CollaborativeContentReader & CollaborativeContentWriter & CollaborativeContentSaver & CollaborativeRoomCloser;
      structuredCollaborativeEditor: StructuredCollaborativeEditor;
      regexEngine: RegexEngine;
    /** Reads administrator-provided PDF converter extensions; the only route to that folder. */
    pdfExtensionSource: PdfExtensionSourcePort;
    /** Transport-only client for the git-worker's synchronous internal RPC endpoints (status, stage, unstage, commit). */
    gitWorkerClient: GitWorkerClient;
    };
    services: {
      passwordHasher: PasswordHasher;
      breachChecker: BreachChecker;
      commonPasswordChecker: CommonPasswordChecker;
      emailSender: EmailSender;
      tokenGenerator: TokenGenerator;
      sessionEncryption: SessionEncryption;
      prismaSessionStore: PrismaSessionStore | undefined;
      passwordResetNotifier: PasswordResetNotifier;
      emailChangeNotifier: EmailChangeNotifier;
      registrationInvitationNotifier: RegistrationInvitationNotifier;
      emailVerificationNotifier: EmailVerificationNotifier;
      activeCloneRegistry: ActiveCloneRegistry;
      uploadChecks: UploadContentChecks;
      gitCredentialStore: GitCredentialStore | undefined;
      gitCredentialRenewal: GitCredentialRenewal | undefined;
      gitOAuthStateEncryption: SessionEncryption;
      repositoryWebhookRepository: RepositoryWebhookRepository | undefined;
      pendingWebhookDeregistrations: PendingWebhookDeregistrationRepository | undefined;
      webhookProviderAdapters: WebhookProviderAdapterRegistry;
    };
  }
}
