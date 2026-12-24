import { randomBytes } from 'node:crypto';
import path from 'node:path';
import type { PrismaClient } from '@prisma/client';
import pino from 'pino';
import {
  AgentActivityNews,
  AcceptSuggestionsUseCase,
  AddressReviewItem,
  AgentAuthorizer,
  AgentPolicyGitFallback,
  ApprovePendingAction,
  ApproveAgentClientUseCase,
  AuthenticateAgentRequestUseCase,
  AuthorizeStreamEventUseCase,
  ChangeOwnAgentGrantUseCase,
  DecideAgentRequest,
  DecideConsentUseCase,
  DisconnectAgentFromProjectUseCase,
  EndAgentGrant,
  ExchangeAuthorizationCodeUseCase,
  GetAgentPolicyUseCase,
  ListConnectableAgentsUseCase,
  ListConnectableAgentClientsUseCase,
  GetFileOutlineUseCase,
  GetGrantedProjectUseCase,
  GetInstanceAgentSettingsUseCase,
  InstanceAgentSettings,
  IssueAgentTokensUseCase,
  ListAgentClientsUseCase,
  ListConsentableProjectsUseCase,
  ListOwnAgentGrantsUseCase,
  ListOwnGrantProjectsUseCase,
  ListAgentActivityUseCase,
  ListAgentWaitingItemsUseCase,
  DeclineAllForAgentUseCase,
  ChangeAgentAccessUseCase,
  ListGrantableProjectsUseCase,
  SetEditorRequestsUseCase,
  ListProjectAgentsUseCase,
  ListActiveProjectAgentsUseCase,
  SummarizeProjectAgentsForMembersUseCase,
  SummarizeProjectAgentsUseCase,
  GetReviewQueueUseCase,
  ReadPendingActionImageUseCase,
  ReadSuggestionImageUseCase,
  CountReviewQueueUseCase,
  CloseEditSession,
  CreateHumanSuggestionUseCase,
  CreateProposalUseCase,
  ConsumeAgentQuotaUseCase,
  CreatePendingAction,
  EditAgentFile,
  CreateAgentFile,
  DeleteAgentFile,
  MoveAgentFile,
  AgentUploadAsset,
  StageAgentAsset,
  ReplaceAgentBinary,
  DeleteFileExecutor,
  MoveFileExecutor,
  BinaryReplaceExecutor,
  DirectWriteExecutor,
  CommitExecutor,
  CommitForAgent,
  ReadAgentGitDiff,
  ReadAgentGitLog,
  ReadAgentGitStatus,
  RequestPushForAgent,
  PushExecutor,
  CreateFileUseCase,
  DeleteFileUseCase,
  UploadAssetUseCase,
  UploadValidation,
  GetAgentPendingAction,
  HeldEditExecutor,
  ListAgentChangeMarkers,
  RejectPendingAction,
  SweepAgentChangeMarkersUseCase,
  SweepStagedAssetsUseCase,
  SweepAgentEditsUseCase,
  SweepPendingActionsUseCase,
  describeAddressees,
  describeSuggestions,
  ListAgentReviewItemsUseCase,
  ListSuggestionDecisionsUseCase,
  ListMentionCandidatesUseCase,
  ReplyAsAgentUseCase,
  GitWriteGuard,
  RejectSuggestionsUseCase,
  ReplaceSuggestionUseCase,
  SweepSuggestionsUseCase,
  UndoAcceptedChangesForUserUseCase,
  WithdrawSuggestionsUseCase,
  ListGrantedFilesUseCase,
  ListGrantedProjectsUseCase,
  ListNotificationsUseCase,
  MarkNotificationsReadUseCase,
  NotifyUsersUseCase,
  ListFilePresence,
  OpenAgentStreamUseCase,
  OpenEditSession,
  ReadFileChanges,
  ReportConcurrentChanges,
  StopAgentWork,
  SweepAgentEditSessionsUseCase,
  UpdateEditSession,
  ReadAgentFileUseCase,
  RecheckStreamUseCase,
  RefreshAgentTokenUseCase,
  RefreshClientMetadataUseCase,
  ReinstateAgentClientUseCase,
  RequestAgentClientUseCase,
  GetAgentRequestStatusUseCase,
  ReviewAgentClientUseCase,
  SeedPreconfiguredAgentClientsUseCase,
  ExchangeMcpTokenUseCase,
  RegisterAgentClientUseCase,
  RemoveAgentClientUseCase,
  RevokeAgentTokenUseCase,
  SearchGrantedProjectUseCase,
  SearchProjectContentUseCase,
  StartAuthorizationUseCase,
  SuspendAgentClientUseCase,
  SweepAgentCredentialsUseCase,
  SweepAgentGrantsUseCase,
  UpdateAgentPolicyUseCase,
  UpdateInstanceAgentSettingsUseCase,
} from '@asciidocollab/domain';
import type {
  AcceptSuggestionsDependencies,
  AgentEditDependencies,
  AgentFileDependencies,
  AgentGitDependencies,
  ProjectGitAccess,
  CollaborativeContentEditor,
  CollaborativeContentReader,
  GitOperation,
  ProjectRenderConfigRepository,
  UploadContentChecks,
  YjsStateStore,
  AgentGrantId,
  AgentReadDependencies,
  AgentReviewDependencies,
  FileSuggestionDependencies,
  AgentSessionDependencies,
  DescribedAddressees,
  DescribedSuggestion,
  GitOperationRepository,
  ProjectContentWrites,
  ProjectId,
  ReviewComment,
  ReviewCommentRepository,
  OwnAgentGrantsDependencies,
  AgentClientRepository,
  AssetRepository,
  DocumentRepository,
  FileNodeRepository,
  GitRepositoryRepository,
  ProjectFileStore,
  ProjectRepository,
  RegexEngine,
  AgentGrantRepository,
  AgentServerAddresses,
  AgentUsageRepository,
  AuditLogRepository,
  Clock,
  Logger,
  ProjectAgentPolicyRepository,
  ProjectEventPublisher,
  ProjectMemberRepository,
  StagedAssetRepository,
  StagedAssetStore,
  StreamRegistry,
  SystemSettingRepository,
  UserRepository,
} from '@asciidocollab/domain';
import {
  HttpsClientMetadataFetcher,
  HttpCollaborativeContentEditor,
  PrismaAgentAuthorizationCodeRepository,
  PrismaAgentChangeMarkerRepository,
  PrismaStagedAssetRepository,
  FilesystemStagedAssetStore,
  PrismaAgentEditIntentRepository,
  PrismaAgentClientRepository,
  PrismaAgentEditSessionRepository,
  PrismaAgentGrantRepository,
  PrismaAgentRequestRepository,
  PrismaAgentWaitingItemsRepository,
  PrismaAgentTokenRepository,
  PrismaAgentUsageRepository,
  PrismaAgentConsentDecisions,
  PrismaNotificationRepository,
  PrismaPendingActionRepository,
  PrismaProjectAgentPolicyRepository,
  PrismaProposalRepository,
  PrismaReviewMentionRepository,
  SignedAgentConsentRequests,
  SystemClock,
} from '@asciidocollab/infrastructure';
import { FailedAuthenticationLimiter } from '../plugins/agent-rate-limit';
import { collabClientConfig } from './stores';
import type { getConfig } from '../config';
import { agentPathChanges } from './agent-path-changes';

const pinoLogger = pino({ name: 'agent-container' });

/** The agent use cases' sink for failures after the fact (an audit write, a notice), on pino. */
const logger: Logger = {
  warn: (message, meta) => pinoLogger.warn(meta ?? {}, message),
};

/**
 * The authorization server and agent services of this API process, built once at startup: the stores
 * the agent routes read, the one path that ends grants, and every OAuth use case.
 */
export interface AgentContainer {
  /** The public addresses: issuer and the two resources, all from the configured URL. */
  readonly addresses: AgentServerAddresses;
  /** The time source every agent use case shares. */
  readonly clock: Clock;
  /** Registered agent clients. */
  readonly clients: AgentClientRepository;
  /** Grants. */
  readonly grants: AgentGrantRepository;
  /** Applied-write counters, for the `Agent-Quota` header. */
  readonly usage: AgentUsageRepository;
  /** Instance agent settings. */
  readonly settings: InstanceAgentSettings;
  /** The one path that revokes or pauses a grant. */
  readonly endAgentGrant: EndAgentGrant;
  /** Failed agent authentications per address, shared by every endpoint that checks one. */
  readonly failedAuthentication: FailedAuthenticationLimiter;
  /** Validates an authorization request and opens its consent request. */
  readonly startAuthorization: StartAuthorizationUseCase;
  /** Records the user's consent decision. */
  readonly decideConsent: DecideConsentUseCase;
  /** Exchanges an authorization code. */
  readonly exchangeCode: ExchangeAuthorizationCodeUseCase;
  /** Renews tokens. */
  readonly refresh: RefreshAgentTokenUseCase;
  /** Exchanges an MCP token for a short-lived agent-interface token. */
  readonly exchangeMcp: ExchangeMcpTokenUseCase;
  /** Revokes a token. */
  readonly revoke: RevokeAgentTokenUseCase;
  /** Authenticates an agent request. */
  readonly authenticate: AuthenticateAgentRequestUseCase;
  /** Registers a client. */
  readonly registerClient: RegisterAgentClientUseCase;
  /** Adds the preconfigured clients that have no row. */
  readonly seedClients: SeedPreconfiguredAgentClientsUseCase;
  /** Reads a client's ID page for an administrator and stores what it says. */
  readonly reviewClient: ReviewAgentClientUseCase;
  /** Approves a client as an administrator was shown it. */
  readonly approveClient: ApproveAgentClientUseCase;
  /** Lets a suspended client be used again. */
  readonly reinstateClient: ReinstateAgentClientUseCase;
  /** Suspends a client. */
  readonly suspendClient: SuspendAgentClientUseCase;
  /** Removes a client and revokes its grants. */
  readonly removeClient: RemoveAgentClientUseCase;
  /** Lists clients for administrators. */
  readonly listClients: ListAgentClientsUseCase;
  /** Lists the programs a person may connect now. */
  readonly listConnectableClients: ListConnectableAgentClientsUseCase;
  /** Tells a person where the program they want to connect stands. */
  readonly requestStatus: GetAgentRequestStatusUseCase;
  /** Records that a person asks an administrator for a program. */
  readonly requestClient: RequestAgentClientUseCase;
  /** Deletes expired credential rows. */
  readonly sweepCredentials: SweepAgentCredentialsUseCase;
  /** Expires, idles out and resumes grants. */
  readonly sweepGrants: SweepAgentGrantsUseCase;
  /** Decides every agent action afresh. */
  readonly authorizer: AgentAuthorizer;
  /** Lists the projects an agent can read now. */
  readonly listProjects: ListGrantedProjectsUseCase;
  /** Shows one granted project. */
  readonly getProject: GetGrantedProjectUseCase;
  /** Lists a project's files within the grant's paths. */
  readonly listFiles: ListGrantedFilesUseCase;
  /** Reads a file's live text or stored bytes. */
  readonly readFile: ReadAgentFileUseCase;
  /** Lists a text file's sections. */
  readonly outline: GetFileOutlineUseCase;
  /** Searches a project within the grant's paths. */
  readonly search: SearchGrantedProjectUseCase;
  /** Lists the projects the consent page may offer. */
  readonly listConsentableProjects: ListConsentableProjectsUseCase;
  /** Lists the signed-in user's grants. */
  readonly listOwnGrants: ListOwnAgentGrantsUseCase;
  /** Lists one of the user's grants' projects. */
  readonly listOwnGrantProjects: ListOwnGrantProjectsUseCase;
  /** Lists what one of the user's agents did and is doing now. */
  readonly listAgentActivity: ListAgentActivityUseCase;
  /** Gives one of the user's agents access, or takes some away, without ending it. */
  readonly changeAccess: ChangeAgentAccessUseCase;
  /** Lists what one of the user's agents may still be given. */
  readonly listGrantableProjects: ListGrantableProjectsUseCase;
  /** Allows or refuses requests from other editors to one of the user's agents. */
  readonly setEditorRequests: SetEditorRequestsUseCase;
  /** Lists everything one agent has waiting for a decision. */
  readonly listWaitingItems: ListAgentWaitingItemsUseCase;
  /** Declines everything one agent has waiting, against the list shown. */
  readonly declineAllForAgent: DeclineAllForAgentUseCase;
  /** Pauses, resumes and revokes the user's grants. */
  readonly changeOwnGrant: ChangeOwnAgentGrantUseCase;
  /** This process's open agent streams. */
  readonly streams: StreamRegistry;
  /** Authorizes and registers an agent event stream. */
  readonly openStream: OpenAgentStreamUseCase;
  /** Re-runs an open stream's authorization, closing it when refused. */
  readonly recheckStream: RecheckStreamUseCase;
  /** Decides which project events an agent stream carries. */
  readonly authorizeStreamEvent: AuthorizeStreamEventUseCase;
  /** The projects' agent policies, which a project copy carries over. */
  readonly policies: ProjectAgentPolicyRepository;
  /** Reads a project's agent policy for any member. */
  readonly getAgentPolicy: GetAgentPolicyUseCase;
  /** Lists the agents an owner may let into a project. */
  readonly listConnectableAgents: ListConnectableAgentsUseCase;
  /** Changes a project's agent policy for an owner. */
  readonly updateAgentPolicy: UpdateAgentPolicyUseCase;
  /** Lists the agents connected to a project. */
  readonly listProjectAgents: ListProjectAgentsUseCase;
  /** Lists the agents active in a project now, for the project header. */
  readonly listActiveProjectAgents: ListActiveProjectAgentsUseCase;
  /** Gives a project's agent policy and its active agents, for its card. */
  readonly summarizeProjectAgents: SummarizeProjectAgentsUseCase;
  /** The same with which of the listening people are in the project, for their event streams. */
  readonly summarizeForMembers: SummarizeProjectAgentsForMembersUseCase;
  /** Lists what waits for a person's decision in a project. */
  readonly getReviewQueue: GetReviewQueueUseCase;
  /** Serves the new image a waiting action would write, for the person deciding. */
  readonly readPendingActionImage: ReadPendingActionImageUseCase;
  /** Reads the new image a binary suggestion brings. */
  readonly readSuggestionImage: ReadSuggestionImageUseCase;
  /** Counts what waits for a person's decision in a project. */
  readonly countReviewQueue: CountReviewQueueUseCase;
  /** Stores an agent's proposal. */
  readonly createProposal: CreateProposalUseCase;
  /** Puts an agent's corrected change in place of its outdated suggestion. */
  readonly replaceSuggestion: ReplaceSuggestionUseCase;
  /** Takes back an agent's own suggestions. */
  readonly withdrawSuggestions: WithdrawSuggestionsUseCase;
  /** Lists a project's review items within the grant's paths. */
  readonly listReviewItems: ListAgentReviewItemsUseCase;
  /** Tells an agent what people decided about its suggestions. */
  readonly listSuggestionDecisions: ListSuggestionDecisionsUseCase;
  /** Stores an agent's reply in a thread. */
  readonly replyAsAgent: ReplyAsAgentUseCase;
  /** Keeps whom a comment names, notifies people and asks agents. */
  readonly addressees: AddressReviewItem;
  /**
   * Names the agents and people review items involve.
   *
   * @param items - Comments, tasks, replies and suggestions.
   * @returns The description of each, by item id.
   */
  readonly describeAddressees: (items: readonly ReviewComment[]) => Promise<Map<string, DescribedAddressees>>;
  /** Offers whom a comment can be addressed to. */
  readonly listMentionCandidates: ListMentionCandidatesUseCase;
  /** Stores a person's suggestion. */
  readonly createSuggestion: CreateHumanSuggestionUseCase;
  /** Applies suggestions a person accepts. */
  readonly acceptSuggestions: AcceptSuggestionsUseCase;
  /** Takes back changes a person just accepted. */
  readonly undoAcceptedChanges: UndoAcceptedChangesForUserUseCase;
  /** Rejects suggestions for a person. */
  readonly rejectSuggestions: RejectSuggestionsUseCase;
  /** Changes a text file for an agent, or keeps the change for a person's approval. */
  readonly editFile: EditAgentFile;
  /** Creates a text file for an agent. */
  readonly createFile: CreateAgentFile;
  /** Uploads a file for an agent. */
  readonly uploadFile: AgentUploadAsset;
  /** Keeps a binary file aside for an agent's suggestion. */
  readonly stageAsset: StageAgentAsset;
  /** Replaces a binary file's bytes for an agent. */
  readonly replaceBinary: ReplaceAgentBinary;
  /** Deletes a file for an agent. */
  readonly deleteFile: DeleteAgentFile;
  /** Moves or renames a file for an agent. */
  readonly moveFile: MoveAgentFile;
  /** Reads the uncommitted changes an agent may see. */
  readonly gitStatus: ReadAgentGitStatus;
  /** Reads the history an agent may see. */
  readonly gitLog: ReadAgentGitLog;
  /** Reads the differences an agent may see. */
  readonly gitDiff: ReadAgentGitDiff;
  /** Commits for an agent, or keeps the commit for approval. */
  readonly commitForAgent: CommitForAgent;
  /** Keeps an agent's push for a person's approval. */
  readonly requestPush: RequestPushForAgent;
  /** Tells an agent where its own request for approval stands. */
  readonly getPendingAction: GetAgentPendingAction;
  /** Approves and runs what an agent asked for. */
  readonly approvePendingAction: ApprovePendingAction;
  /** Turns down what an agent asked for. */
  readonly rejectPendingAction: RejectPendingAction;
  /** Expires requests nobody decided about in time. */
  readonly sweepPendingActions: SweepPendingActionsUseCase;
  /** Records direct edits whose process died while it made them. */
  readonly sweepEdits: SweepAgentEditsUseCase;
  /** Lists the text agents changed directly in a file. */
  readonly listAgentChanges: ListAgentChangeMarkers;
  /** Lets an agent say which files it works on. */
  readonly openEditSession: OpenEditSession;
  /** Changes an agent's claimed regions or what it does. */
  readonly updateEditSession: UpdateEditSession;
  /** Ends an edit session at its agent's request. */
  readonly closeEditSession: CloseEditSession;
  /** Tells an agent what others changed in the files it works on. */
  readonly reportChanges: ReportConcurrentChanges;
  /** Lists what others changed in one file. */
  readonly readFileChanges: ReadFileChanges;
  /** Lists who is in a file. */
  readonly listFilePresence: ListFilePresence;
  /** Deletes ended edit sessions. */
  readonly sweepEditSessions: SweepAgentEditSessionsUseCase;
  /** Deletes old marks on text agents changed. */
  readonly sweepChangeMarkers: SweepAgentChangeMarkersUseCase;
  /** Removes files agents staged once their day is over. */
  readonly sweepStagedAssets: SweepStagedAssetsUseCase;
  /** The records of files agents staged. */
  readonly stagedAssets: StagedAssetRepository;
  /** The bytes of files agents staged, outside every project directory. */
  readonly stagedStore: StagedAssetStore;
  /** Outdates unfinished accepts and old suggestions. */
  readonly sweepSuggestions: SweepSuggestionsUseCase;
  /**
   * Joins suggestions with their file, proposal and names.
   *
   * @param projectId - The project all of them are in.
   * @param suggestions - What reviewers are about to read.
   * @returns One description per suggestion, in the same order.
   */
  readonly describeSuggestions: (projectId: ProjectId, suggestions: readonly ReviewComment[]) => Promise<DescribedSuggestion[]>;
  /**
   * Counts a grant's open suggestions in a project, for the `Agent-Quota` header.
   *
   * @param projectId - Where they are.
   * @param grantId - The grant that made them.
   * @returns How many can still be accepted.
   */
  readonly countOpenSuggestions: (projectId: ProjectId, grantId: AgentGrantId) => Promise<number>;
  /** Takes one project out of an agent's grant. */
  readonly disconnectProjectAgent: DisconnectAgentFromProjectUseCase;
  /** Reads the instance agent settings for an administrator. */
  readonly getInstanceSettings: GetInstanceAgentSettingsUseCase;
  /** Changes the instance agent settings for an administrator. */
  readonly updateInstanceSettings: UpdateInstanceAgentSettingsUseCase;
  /** Turns review-free policy choices back to review when a project loses its git repository. */
  readonly policyGitFallback: AgentPolicyGitFallback;
  /** Pages the signed-in person's notification centre. */
  readonly listNotifications: ListNotificationsUseCase;
  /** Marks the signed-in person's notices read. */
  readonly markNotificationsRead: MarkNotificationsReadUseCase;
}

/** Directory, under the storage root and beside the project directories, of the files agents staged. */
export const STAGED_ASSETS_DIRECTORY = '.staged-assets';

/** What the agent container is built from. */
export interface CreateAgentContainerInput {
  /** The application configuration. */
  readonly config: ReturnType<typeof getConfig>;
  /** The database. */
  readonly prisma: PrismaClient;
  /** This process's open agent streams. */
  readonly streams: StreamRegistry;
  /** The audit log. */
  readonly auditLogs: AuditLogRepository;
  /** Project memberships, for consent. */
  readonly members: ProjectMemberRepository;
  /** Instance settings storage. */
  readonly systemSettings: SystemSettingRepository;
  /** Project names. */
  readonly projects: ProjectRepository;
  /** The file tree. */
  readonly fileNodes: FileNodeRepository;
  /** Text files' live documents. */
  readonly documents: DocumentRepository;
  /** Binary files' metadata. */
  readonly assets: AssetRepository;
  /** Git links, which decide some policy switches. */
  readonly gitRepositories: GitRepositoryRepository;
  /** Stored project bytes. */
  readonly fileStore: ProjectFileStore;
  /** Linear-time engine for agents' search patterns. */
  readonly regexEngine: RegexEngine;
  /** Tells the project's browsers and agents what changed. */
  readonly events: ProjectEventPublisher;
  /** Review items, suggestions among them. */
  readonly reviews: ReviewCommentRepository;
  /** Where writes to project files are announced for git to wait on. */
  readonly contentWrites: ProjectContentWrites;
  /** The projects' git operations. */
  readonly gitOperations: GitOperationRepository;
  /** Accounts: names in notices, the administrator flag. */
  readonly users: UserRepository;
  /** Live documents' stored state, removed with a deleted file. */
  readonly yjsStateStore: YjsStateStore;
  /** Rewrites references to a moved file in open documents. */
  readonly contentEditor: CollaborativeContentEditor & CollaborativeContentReader;
  /** The project-wide render options, for references to images. */
  readonly renderConfigs: ProjectRenderConfigRepository;
  /** The content checks every binary upload passes. */
  readonly uploadChecks: UploadContentChecks;
  /**
   * Told of every git operation an approved request queued, so the project's people hear when it ends.
   *
   * @param operation - The queued operation.
   */
  readonly onGitOperationQueued?: (operation: GitOperation) => void;
  /** The project's repository, through the process that runs git. */
  readonly projectGit: ProjectGitAccess;
}

/**
 * Derives the public addresses from the configured public base URL; request headers never play a part.
 *
 * @param frontendUrl - `ASCIIDOCOLLAB_API_FRONTEND_URL`.
 * @returns The issuer, and the agent interface and MCP resources.
 */
export function agentServerAddresses(frontendUrl: string): AgentServerAddresses {
  let issuer = frontendUrl;
  while (issuer.endsWith('/')) issuer = issuer.slice(0, -1);
  return {
    issuer,
    agentApiResource: `${issuer}/agent/v1`,
    mcpResource: `${issuer}/mcp`,
  };
}

/**
 * Reads the secret consent request ids are signed under: the service secret, or outside production a random one for
 * this process (configuration refuses to start production without it, since processes must share it).
 *
 * @param configured - `ASCIIDOCOLLAB_AGENT_INTERNAL_SECRET`, possibly empty.
 * @returns At least 32 bytes of secret.
 */
function consentSecret(configured: string): string | Buffer {
  if (configured !== '') return configured;
  pinoLogger.warn('ASCIIDOCOLLAB_AGENT_INTERNAL_SECRET is not set, so the MCP server cannot reach the agent interface and no assistant can connect');
  return randomBytes(32);
}

/**
 * Builds the agent container.
 *
 * @param input - Configuration, database, streams and the shared repositories.
 * @returns The container decorated as `app.agent`.
 */
export function createAgentContainer(input: CreateAgentContainerInput): AgentContainer {
  const { config, prisma, streams, auditLogs, members } = input;
  const clock = new SystemClock();
  const addresses = agentServerAddresses(config.api.frontendUrl);
  const lifetimes = config.agent.tokens;
  const clients = new PrismaAgentClientRepository(prisma);
  const grants = new PrismaAgentGrantRepository(prisma);
  const tokens = new PrismaAgentTokenRepository(prisma);
  const codes = new PrismaAgentAuthorizationCodeRepository(prisma);
  const policies = new PrismaProjectAgentPolicyRepository(prisma);
  const consentRequests = new SignedAgentConsentRequests(consentSecret(config.agent.internalSecret));
  const consentDecisions = new PrismaAgentConsentDecisions(prisma);
  const settings = new InstanceAgentSettings(input.systemSettings, config.agent.defaults);
  const notifications = new PrismaNotificationRepository(prisma);
  const notifyUsers = new NotifyUsersUseCase(notifications, clock);
  const collaboration = new HttpCollaborativeContentEditor(collabClientConfig(config));
  const sessions = new PrismaAgentEditSessionRepository(prisma);
  const work = new StopAgentWork({ streams, sessions, collaboration, clock, logger });
  const endAgentGrant = new EndAgentGrant({
    grants,
    clients,
    tokens,
    work,
    events: input.events,
    notifyUsers,
    auditLogs,
    clock,
    logger,
  });
  const issueTokens = new IssueAgentTokensUseCase(tokens, auditLogs, clock, lifetimes, addresses, logger);
  const pages = new HttpsClientMetadataFetcher();
  const startAuthorization = new StartAuthorizationUseCase({
    clients,
    settings,
    clock,
    addresses,
    consentRequests,
    refreshMetadata: new RefreshClientMetadataUseCase({ clients, pages, auditLogs, clock, logger }),
  });
  const manage = { users: input.users, clients, grants, endAgentGrant, work, events: input.events, auditLogs, clock, logger };
  const decideConsent = new DecideConsentUseCase({
    startAuthorization,
    consentRequests,
    consentDecisions,
    grants,
    policies,
    members,
    codes,
    settings,
    auditLogs,
    clock,
    addresses,
    lifetimes,
    logger,
  });
  const authorizer = new AgentAuthorizer({
    grants,
    clients,
    members,
    policies,
    gitRepositories: input.gitRepositories,
    settings,
    auditLog: auditLogs,
    clock,
    logger,
  });
  const reads: AgentReadDependencies = {
    authorizer,
    grants,
    projects: input.projects,
    fileNodes: input.fileNodes,
    documents: input.documents,
    assets: input.assets,
    fileStore: input.fileStore,
    collaboration,
    sessions,
    events: input.events,
    activityNews: new AgentActivityNews(),
    settings,
    auditLog: auditLogs,
    clock,
    logger,
  };
  const usage = new PrismaAgentUsageRepository(prisma);
  const own: OwnAgentGrantsDependencies = {
    grants,
    clients,
    projects: input.projects,
    policies,
    settings,
    usage,
    endAgentGrant,
    events: input.events,
    auditLogs,
    clock,
    logger,
  };
  const search = new SearchProjectContentUseCase(
    members,
    input.fileNodes,
    input.fileStore,
    input.regexEngine,
    input.documents,
    collaboration,
    logger,
  );
  const pendingActions = new PrismaPendingActionRepository(prisma);
  const policyDependencies = {
    projects: input.projects,
    members,
    policies,
    gitRepositories: input.gitRepositories,
    settings,
    pendingActions,
    work,
    events: input.events,
    notifyUsers,
    users: input.users,
    auditLogs,
    clock,
    logger,
  };
  const projectAgents = { projects: input.projects, members, grants, clients, users: input.users, work, events: input.events, endAgentGrant, notifyUsers, auditLogs, clock, logger };
  const markers = new PrismaAgentChangeMarkerRepository(prisma);
  const activeAgents = {
    projects: input.projects,
    members,
    grants,
    clients,
    users: input.users,
    policies,
    collaboration,
    streams,
    pendingActions,
    reviews: input.reviews,
    sessions,
    markers,
    clock,
    fileNodes: input.fileNodes,
    logger,
  };
  const proposals = new PrismaProposalRepository(prisma);
  const stagedAssets = new PrismaStagedAssetRepository(prisma);
  const described = { documents: input.documents, fileNodes: input.fileNodes, proposals, grants, clients, users: input.users, stagedAssets };
  // Beside the project directories, never in one: staged bytes must not show in a tree or a working tree.
  const stagedStore = new FilesystemStagedAssetStore(path.join(config.storage.path, STAGED_ASSETS_DIRECTORY));
  const reviewQueue = { ...described, projects: input.projects, members, pendingActions, reviews: input.reviews, stagedAssets };
  const waiting = new PrismaAgentWaitingItemsRepository(prisma);
  const waitingItems = { ...reviewQueue, waiting, events: input.events, auditLog: auditLogs, clock, logger };
  const listActiveProjectAgents = new ListActiveProjectAgentsUseCase(activeAgents);
  const requests = new PrismaAgentRequestRepository(prisma);
  const mentions = new PrismaReviewMentionRepository(prisma);
  const agentReview: AgentReviewDependencies = {
    ...reads,
    documents: input.documents,
    reviews: input.reviews,
    proposals,
    requests,
    clients,
    notifyUsers,
    endAgentGrant,
    stagedAssets,
  };
  const names = { grants, clients, users: input.users };
  const addressees = new AddressReviewItem({
    members,
    grants,
    users: input.users,
    projects: input.projects,
    mentions,
    requests,
    decideAgentRequest: new DecideAgentRequest({
      authorizer,
      grants,
      members,
      documents: input.documents,
      fileNodes: input.fileNodes,
      requests,
      events: input.events,
      auditLog: auditLogs,
      clock,
      logger,
    }),
    notifyUsers,
    logger,
  });
  const decisions: Omit<AcceptSuggestionsDependencies, keyof FileSuggestionDependencies> = {
    members,
    reviews: input.reviews,
    documents: input.documents,
    collaboration,
    gitWriteGuard: new GitWriteGuard(input.contentWrites, input.gitOperations),
    grants,
    clients,
    events: input.events,
    auditLog: auditLogs,
    clock,
    collabDeadlineMs: config.agent.collabCallDeadlineMs,
    logger,
  };
  const intents = new PrismaAgentEditIntentRepository(prisma);
  const quota = new ConsumeAgentQuotaUseCase(usage, endAgentGrant, clock, logger);
  const directEdits: AgentEditDependencies = {
    ...reads,
    clients,
    markers,
    intents,
    consumeQuota: quota,
    createPendingAction: new CreatePendingAction({ pendingActions, projects: input.projects, notifyUsers, events: input.events, auditLog: auditLogs, clock, logger }),
    gitWriteGuard: decisions.gitWriteGuard,
    collabDeadlineMs: decisions.collabDeadlineMs,
  };
  const heldEdits = new HeldEditExecutor(directEdits);
  const staged = { assets: stagedAssets, store: stagedStore };
  const approvals = { pendingActions, members, grants, events: input.events, auditLog: auditLogs, clock, logger, staged };
  const { fileStore } = input;
  const files: AgentFileDependencies = {
    ...directEdits,
    fileTree: {
      create: new CreateFileUseCase(members, input.fileNodes, input.documents, input.assets, fileStore, auditLogs, logger),
      delete: new DeleteFileUseCase(members, input.fileNodes, input.documents, auditLogs, fileStore, input.yjsStateStore, logger, input.projects),
      ...agentPathChanges({ ...input, logger }),
      uploads: new UploadAssetUseCase(
        members,
        input.fileNodes,
        input.assets,
        input.documents,
        fileStore,
        input.systemSettings,
        config.storage.maxUploadSizeBytes,
        auditLogs,
        input.uploadChecks,
        logger,
      ),
    },
    validation: new UploadValidation({ ...input.uploadChecks, settings: input.systemSettings, defaultMaxBytes: config.storage.maxUploadSizeBytes }),
    stagedAssets,
    stagedStore,
  };
  const git: AgentGitDependencies = { ...files, git: input.projectGit };
  const executors = {
    OVERSIZE_EDIT: heldEdits,
    DIRECT_WRITE: new DirectWriteExecutor(files, heldEdits, new CommitExecutor(git)),
    DELETE: new DeleteFileExecutor(files),
    MOVE: new MoveFileExecutor(files),
    BINARY_REPLACE: new BinaryReplaceExecutor(files),
    PUSH: new PushExecutor({ ...files, members, gitOperations: input.gitOperations, git: input.projectGit, ...(input.onGitOperationQueued === undefined ? {} : { onQueued: input.onGitOperationQueued }) }),
  };
  const editSessions: AgentSessionDependencies = {
    ...reads,
    documents: input.documents,
    sessions,
    clients,
    users: input.users,
    collabDeadlineMs: config.agent.collabCallDeadlineMs,
  };
  const instanceSettings = { settings, users: input.users, work, auditLogs, logger };
  return {
    addresses,
    clock,
    clients,
    grants,
    usage,
    settings,
    endAgentGrant,
    failedAuthentication: new FailedAuthenticationLimiter(config.agent.failedAuthentication, Date.now, config.agent.mcpServerAddresses),
    startAuthorization,
    decideConsent,
    exchangeCode: new ExchangeAuthorizationCodeUseCase({ clients, codes, grants, endAgentGrant, issueTokens, settings, clock }),
    refresh: new RefreshAgentTokenUseCase({ clients, tokens, grants, endAgentGrant, issueTokens, settings, auditLogs, clock, logger }),
    exchangeMcp: new ExchangeMcpTokenUseCase({
      tokens,
      grants,
      clients,
      settings,
      auditLogs,
      clock,
      addresses,
      lifetimes,
      logger,
    }),
    revoke: new RevokeAgentTokenUseCase({ clients, tokens, grants, endAgentGrant, streams, auditLogs, logger }),
    authenticate: new AuthenticateAgentRequestUseCase({ tokens, grants, clients, settings, clock }),
    registerClient: new RegisterAgentClientUseCase({ clients, users: input.users, settings, auditLogs, clock, logger }),
    seedClients: new SeedPreconfiguredAgentClientsUseCase({ clients, auditLogs, clock, logger }),
    reviewClient: new ReviewAgentClientUseCase({ ...manage, pages }),
    approveClient: new ApproveAgentClientUseCase(manage),
    reinstateClient: new ReinstateAgentClientUseCase(manage),
    suspendClient: new SuspendAgentClientUseCase(manage),
    removeClient: new RemoveAgentClientUseCase(manage),
    listClients: new ListAgentClientsUseCase({ clients, grants, users: input.users, auditLogs, logger }),
    listConnectableClients: new ListConnectableAgentClientsUseCase(clients, settings),
    requestStatus: new GetAgentRequestStatusUseCase({ clients, settings }),
    requestClient: new RequestAgentClientUseCase({ clients, settings, auditLogs, clock, logger }),
    sweepCredentials: new SweepAgentCredentialsUseCase({ codes, tokens, consentDecisions, clock }),
    sweepGrants: new SweepAgentGrantsUseCase({ grants, endAgentGrant, events: input.events, settings, auditLogs, clock, logger }),
    authorizer,
    listProjects: new ListGrantedProjectsUseCase(reads),
    getProject: new GetGrantedProjectUseCase(reads),
    listFiles: new ListGrantedFilesUseCase(reads),
    readFile: new ReadAgentFileUseCase(reads),
    outline: new GetFileOutlineUseCase(reads),
    search: new SearchGrantedProjectUseCase(reads, search, config.project.search.maxFileBytes),
    streams,
    openStream: new OpenAgentStreamUseCase({
      authorizer,
      streams,
      tokens,
      clock,
      limits: { perGrantCap: config.agent.streams.perGrantCap, maxAgeMs: config.agent.streams.maxAgeMs },
      activity: reads,
    }),
    recheckStream: new RecheckStreamUseCase({ authorizer, streams, tokens, clock }),
    authorizeStreamEvent: new AuthorizeStreamEventUseCase({ fileNodes: input.fileNodes, documents: input.documents }),
    listOwnGrants: new ListOwnAgentGrantsUseCase(own),
    listOwnGrantProjects: new ListOwnGrantProjectsUseCase(own),
    listAgentActivity: new ListAgentActivityUseCase({
      grants,
      projects: input.projects,
      members,
      documents: input.documents,
      fileNodes: input.fileNodes,
      auditLogs,
      streams,
      waiting,
      clock,
      activeAgents: listActiveProjectAgents,
    }),
    changeAccess: new ChangeAgentAccessUseCase({ grants, tokens, members, policies, settings, work, events: input.events, auditLogs, clock, logger }),
    listGrantableProjects: new ListGrantableProjectsUseCase({ grants, members, projects: input.projects, policies, settings, clock }),
    setEditorRequests: new SetEditorRequestsUseCase({ grants, events: input.events, auditLogs, clock, logger }),
    listWaitingItems: new ListAgentWaitingItemsUseCase(waitingItems),
    declineAllForAgent: new DeclineAllForAgentUseCase(waitingItems),
    changeOwnGrant: new ChangeOwnAgentGrantUseCase(own),
    policies,
    getAgentPolicy: new GetAgentPolicyUseCase(policyDependencies),
    listConnectableAgents: new ListConnectableAgentsUseCase({ projects: input.projects, members: input.members, clients }),
    updateAgentPolicy: new UpdateAgentPolicyUseCase(policyDependencies),
    listProjectAgents: new ListProjectAgentsUseCase(projectAgents),
    disconnectProjectAgent: new DisconnectAgentFromProjectUseCase(projectAgents),
    listActiveProjectAgents,
    summarizeProjectAgents: new SummarizeProjectAgentsUseCase(activeAgents),
    summarizeForMembers: new SummarizeProjectAgentsForMembersUseCase(activeAgents, members),
    getReviewQueue: new GetReviewQueueUseCase(reviewQueue),
    countReviewQueue: new CountReviewQueueUseCase(reviewQueue),
    readPendingActionImage: new ReadPendingActionImageUseCase({ ...reviewQueue, stagedStore }),
    readSuggestionImage: new ReadSuggestionImageUseCase({ ...reviewQueue, stagedStore }),
    createProposal: new CreateProposalUseCase(agentReview),
    replaceSuggestion: new ReplaceSuggestionUseCase(agentReview),
    withdrawSuggestions: new WithdrawSuggestionsUseCase(agentReview),
    listReviewItems: new ListAgentReviewItemsUseCase({ ...agentReview, users: input.users, members }),
    listSuggestionDecisions: new ListSuggestionDecisionsUseCase(agentReview),
    replyAsAgent: new ReplyAsAgentUseCase({ ...agentReview, grants, users: input.users, members, addressees }),
    addressees,
    describeAddressees: (items) => describeAddressees({ ...names, mentions, requests }, items),
    listMentionCandidates: new ListMentionCandidatesUseCase({ ...names, members }),
    createSuggestion: new CreateHumanSuggestionUseCase({
      reviews: input.reviews,
      members,
      fileNodes: input.fileNodes,
      documents: input.documents,
      events: input.events,
      auditLog: auditLogs,
      clock,
      logger,
    }),
    // A suggested file is written through the same creation and upload as an agent's own file write.
    acceptSuggestions: new AcceptSuggestionsUseCase({
      ...decisions,
      fileNodes: input.fileNodes,
      assets: input.assets,
      fileStore,
      fileTree: files.fileTree,
      stagedAssets,
      stagedStore,
    }),
    undoAcceptedChanges: new UndoAcceptedChangesForUserUseCase({ ...decisions, documents: input.documents, fileNodes: input.fileNodes }),
    rejectSuggestions: new RejectSuggestionsUseCase({ ...decisions, reviews: input.reviews }),
    sweepSuggestions: new SweepSuggestionsUseCase({ ...decisions, reviews: input.reviews }),
    editFile: new EditAgentFile(directEdits),
    createFile: new CreateAgentFile(files),
    uploadFile: new AgentUploadAsset(files),
    stageAsset: new StageAgentAsset(files),
    replaceBinary: new ReplaceAgentBinary(files),
    deleteFile: new DeleteAgentFile(files),
    moveFile: new MoveAgentFile(files),
    gitStatus: new ReadAgentGitStatus(git),
    gitLog: new ReadAgentGitLog(git),
    gitDiff: new ReadAgentGitDiff(git),
    commitForAgent: new CommitForAgent(git),
    requestPush: new RequestPushForAgent(git),
    getPendingAction: new GetAgentPendingAction({ ...reads, pendingActions }),
    approvePendingAction: new ApprovePendingAction({ ...approvals, gitWriteGuard: decisions.gitWriteGuard, executors, consumeQuota: quota }),
    rejectPendingAction: new RejectPendingAction(approvals),
    sweepEdits: new SweepAgentEditsUseCase({ intents, clock, collabDeadlineMs: decisions.collabDeadlineMs }),
    sweepPendingActions: new SweepPendingActionsUseCase({ ...approvals, collabDeadlineMs: decisions.collabDeadlineMs }),
    listAgentChanges: new ListAgentChangeMarkers({ projects: input.projects, members, fileNodes: input.fileNodes, documents: input.documents, markers, users: input.users }),
    openEditSession: new OpenEditSession(editSessions),
    updateEditSession: new UpdateEditSession(editSessions),
    closeEditSession: new CloseEditSession(editSessions),
    reportChanges: new ReportConcurrentChanges(editSessions),
    readFileChanges: new ReadFileChanges(editSessions),
    listFilePresence: new ListFilePresence(editSessions),
    sweepEditSessions: new SweepAgentEditSessionsUseCase({ sessions, clock }),
    sweepChangeMarkers: new SweepAgentChangeMarkersUseCase({ markers, days: input.config.cleanUp.agentChangeMarkerDays, clock }),
    sweepStagedAssets: new SweepStagedAssetsUseCase({ assets: stagedAssets, store: stagedStore, clock }),
    stagedAssets,
    stagedStore,
    describeSuggestions: (projectId, suggestions) => describeSuggestions(described, projectId, suggestions),
    countOpenSuggestions: (projectId, grantId) => input.reviews.countOpenSuggestions(projectId, grantId),
    getInstanceSettings: new GetInstanceAgentSettingsUseCase(instanceSettings),
    updateInstanceSettings: new UpdateInstanceAgentSettingsUseCase(instanceSettings),
    policyGitFallback: new AgentPolicyGitFallback({ policies, grants, projects: input.projects, events: input.events, notifyUsers, clock, logger }),
    listNotifications: new ListNotificationsUseCase(notifications),
    markNotificationsRead: new MarkNotificationsReadUseCase(notifications, clock),
    listConsentableProjects: new ListConsentableProjectsUseCase({
      consent: decideConsent,
      members,
      projects: input.projects,
      policies,
      settings,
    }),
  };
}
