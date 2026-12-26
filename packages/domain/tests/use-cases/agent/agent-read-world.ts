import {
  AgentActivityNews,
  AgentAuthorizer,
  AgentClient,
  AgentClientId,
  AgentGrant,
  AgentGrantId,
  Asset,
  ContentId,
  Document,
  DocumentId,
  FileNode,
  FileNodeId,
  FileNodeType,
  FilePath,
  GitProvider,
  GitRepository,
  GitRepositoryId,
  InstanceAgentSettings,
  MimeType,
  Project,
  ProjectAgentPolicy,
  ProjectId,
  ProjectMember,
  ProjectName,
  Role,
  Timestamps,
  UserId,
  YjsStateId,
} from '../../../src';
import type { AgentGrantData, AgentInstanceDefaults, AgentReadDependencies, ProjectAgentPolicyChange } from '../../../src';
import { InMemoryAgentClientRepository } from '../../ports/agent/in-memory-agent-client.repository';
import { InMemoryAgentEditSessionRepository } from '../../ports/agent/in-memory-agent-edit-session.repository';
import { InMemoryAgentGrantRepository } from '../../ports/agent/in-memory-agent-grant.repository';
import { InMemoryProjectAgentPolicyRepository } from '../../ports/agent/in-memory-project-agent-policy.repository';
import { InMemoryAuditLogRepository } from '../../ports/admin/in-memory-audit-log.repository';
import { InMemorySystemSettingRepository } from '../../ports/admin/in-memory-system-setting.repository';
import { InMemoryAssetRepository } from '../../ports/file-tree/in-memory-asset.repository';
import { InMemoryDocumentRepository } from '../../ports/file-tree/in-memory-document.repository';
import { InMemoryFileNodeRepository } from '../../ports/file-tree/in-memory-file-node.repository';
import { InMemoryGitRepositoryRepository } from '../../ports/project/in-memory-git-repository.repository';
import { InMemoryProjectMemberRepository } from '../../ports/project/in-memory-project-member.repository';
import { InMemoryProjectRepository } from '../../ports/project/in-memory-project.repository';
import { InMemoryProjectEventPublisher } from '../../ports/events/in-memory-project-event-publisher';
import { InMemoryCollaborativeDocumentService } from '../../ports/storage/in-memory-collaborative-document-service';
import { InMemoryProjectFileStore } from '../../ports/storage/in-memory-project-file-store';
import { InMemoryClock } from '../../ports/time/in-memory-clock';

export const NOW = new Date('2026-12-10T10:00:00Z');
export const USER = UserId.create('550e8400-e29b-41d4-a716-446655440001');
export const PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440011');
export const OTHER_PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440012');
export const UNGRANTED_PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440013');
export const CLIENT = AgentClientId.create('550e8400-e29b-41d4-a716-446655440021');
export const GRANT = AgentGrantId.create('550e8400-e29b-41d4-a716-446655440031');

const ROOTS: Record<string, string> = {
  [PROJECT.value]: '550e8400-e29b-41d4-a716-446655440101',
  [OTHER_PROJECT.value]: '550e8400-e29b-41d4-a716-446655440102',
  [UNGRANTED_PROJECT.value]: '550e8400-e29b-41d4-a716-446655440103',
};

export const DEFAULTS: AgentInstanceDefaults = {
  readMaxBytes: 1_048_576,
  batchMaxChanges: 100,
  batchMaxBytes: 262_144,
  searchMaxResults: 200,
  editsPerDay: 2000,
  openSuggestionsPerProject: 500,
  suggestionsPerProposal: 200,
  maxGrantLifetimeDays: 90,
  idleRevokeDays: 30,
  deletionThresholdPercent: 20,
  deletionThresholdChars: 2000,
};

/** Every in-memory store an agent read touches, plus helpers to seed files. */
export interface ReadWorld {
  readonly dependencies: AgentReadDependencies;
  readonly sessions: InMemoryAgentEditSessionRepository;
  readonly grants: InMemoryAgentGrantRepository;
  readonly clients: InMemoryAgentClientRepository;
  readonly members: InMemoryProjectMemberRepository;
  readonly policies: InMemoryProjectAgentPolicyRepository;
  readonly settings: InstanceAgentSettings;
  readonly fileNodes: InMemoryFileNodeRepository;
  readonly documents: InMemoryDocumentRepository;
  readonly assets: InMemoryAssetRepository;
  readonly fileStore: InMemoryProjectFileStore;
  readonly collaboration: InMemoryCollaborativeDocumentService;
  readonly events: InMemoryProjectEventPublisher;
  readonly audit: InMemoryAuditLogRepository;
  readonly clock: InMemoryClock;
  readonly gitRepositories: InMemoryGitRepositoryRepository;
  readonly projects: InMemoryProjectRepository;
  /**
   * Adds a text file whose live content collab serves.
   *
   * @param projectId - The project the file goes in.
   * @param path - Project-relative path, without a leading slash.
   * @param content - The live text.
   * @param seq - Seeds the file's ids; the next three numbers are used too.
   * @returns The new file's id.
   */
  textFile(projectId: ProjectId, path: string, content: string, seq: number): Promise<FileNodeId>;
  /**
   * Adds a binary file with stored bytes and asset metadata.
   *
   * @param projectId - The project the file goes in.
   * @param path - Project-relative path; `.svg` makes it an SVG.
   * @param bytes - The stored bytes.
   * @param seq - Seeds the file's id.
   * @param sha256 - The stored digest, or null for none yet.
   * @returns The new file's id.
   */
  binaryFile(projectId: ProjectId, path: string, bytes: Buffer, seq: number, sha256?: string | null): Promise<FileNodeId>;
}

/** Changes to the default world: every scope, owner of two granted projects, a permissive policy. */
export interface ReadWorldSetup {
  readonly grant?: Partial<AgentGrantData>;
  readonly role?: string;
  readonly policy?: ProjectAgentPolicyChange;
  /** Whether every project has a git repository connected; none has by default. */
  readonly gitConnected?: boolean;
}

const ALLOW: ProjectAgentPolicyChange = {
  mode: 'ALLOWED',
  allowDirectEdits: false,
  allowNewFiles: true,
  allowGitCommits: false,
  allowPushRequests: false,
  deleteMove: 'NEVER',
};

/**
 * Builds a uuid in the test range from a small number.
 *
 * @param seq - Distinguishes the id.
 * @returns A valid v4 uuid.
 */
export function uuid(seq: number): string {
  return `550e8400-e29b-41d4-a716-${String(446_655_440_000 + seq).padStart(12, '0')}`;
}

/**
 * Builds the world with one grant over two projects and a third project it does not cover.
 *
 * @param setup - Overrides for the grant, the role and the policy.
 * @returns The stores and the dependencies to build read use cases from.
 */
export async function readWorld(setup: ReadWorldSetup = {}): Promise<ReadWorld> {
  const clock = new InMemoryClock(NOW);
  const grants = new InMemoryAgentGrantRepository();
  const clients = new InMemoryAgentClientRepository();
  const members = new InMemoryProjectMemberRepository();
  const policies = new InMemoryProjectAgentPolicyRepository();
  const gitRepositories = new InMemoryGitRepositoryRepository();
  const settings = new InstanceAgentSettings(new InMemorySystemSettingRepository(), DEFAULTS);
  await settings.setMode('on');
  const audit = new InMemoryAuditLogRepository();
  const projects = new InMemoryProjectRepository();
  const fileNodes = new InMemoryFileNodeRepository();
  const documents = new InMemoryDocumentRepository(fileNodes);
  const assets = new InMemoryAssetRepository(fileNodes);
  const fileStore = new InMemoryProjectFileStore();
  const collaboration = new InMemoryCollaborativeDocumentService(clock);
  const events = new InMemoryProjectEventPublisher();

  await grants.save(
    AgentGrant.create(
      {
        id: GRANT,
        userId: USER,
        agentClientId: CLIENT,
        scopes: ['projects:read', 'files:read', 'review:write', 'files:write'],
        pathPatterns: [],
        allowRequestsFromEditors: false,
        expiresAt: new Date('2027-01-01T00:00:00Z'),
        lastUsedAt: NOW,
        state: 'ACTIVE',
        pauseReason: null,
        pausedAt: null,
        revokedReason: null,
        quotas: { editsPerDay: 10, openSuggestionsPerProject: 10, suggestionsPerProposal: 10 },
        projects: [
          { projectId: PROJECT, removedAt: null, removedReason: null },
          { projectId: OTHER_PROJECT, removedAt: null, removedReason: null },
        ],
        ...setup.grant,
      },
      new Timestamps(NOW, NOW),
    ),
  );
  await clients.save(
    AgentClient.create(
      {
        id: CLIENT,
        clientId: 'writer-agent',
        name: 'Writer',
        ownerUserId: null,
        redirectUris: ['https://agent.example.com/cb'],
        grantTypes: ['authorization_code'],
        secretHash: null,
        state: 'APPROVED',
        createdVia: 'ADMIN',
      },
      new Timestamps(NOW, NOW),
    ),
  );
  const names: Record<string, string> = {
    [PROJECT.value]: 'Book',
    [OTHER_PROJECT.value]: 'Articles',
    [UNGRANTED_PROJECT.value]: 'Private',
  };
  const { gitConnected = false } = setup;
  for (const [index, projectId] of [PROJECT, OTHER_PROJECT, UNGRANTED_PROJECT].entries()) {
    const rootId = FileNodeId.create(ROOTS[projectId.value]);
    await projects.save(new Project(projectId, ProjectName.create(names[projectId.value]), null, [], rootId));
    await fileNodes.save(new FileNode(rootId, projectId, null, 'root', FileNodeType.create('folder'), FilePath.create('/')));
    await members.addMember(new ProjectMember(projectId, USER, Role.create(setup.role ?? 'owner')));
    if (gitConnected) {
      await gitRepositories.save(
        new GitRepository(GitRepositoryId.create(uuid(900 + index)), projectId, GitProvider.create('github'), 'https://github.com/test/repo', 'cred'),
      );
    }
    await policies.save(
      ProjectAgentPolicy.defaultFor(projectId, DEFAULTS).change(setup.policy ?? ALLOW, { gitConnected, by: USER, at: NOW }),
    );
  }
  const authorizer = new AgentAuthorizer({ grants, clients, members, policies, gitRepositories, settings, auditLog: audit, clock });
  const sessions = new InMemoryAgentEditSessionRepository(grants);
  const dependencies: AgentReadDependencies = {
    authorizer,
    grants,
    projects,
    fileNodes,
    documents,
    assets,
    fileStore,
    collaboration,
    sessions,
    events,
    activityNews: new AgentActivityNews(),
    settings,
    auditLog: audit,
    clock,
  };

  async function node(projectId: ProjectId, path: string, seq: number): Promise<FileNode> {
    const name = path.split('/').at(-1) ?? path;
    const file = new FileNode(
      FileNodeId.create(uuid(seq)),
      projectId,
      FileNodeId.create(ROOTS[projectId.value]),
      name,
      FileNodeType.create('file'),
      FilePath.create(`/${path}`),
    );
    await fileNodes.save(file);
    return file;
  }

  return {
    dependencies,
    sessions,
    grants,
    clients,
    members,
    policies,
    settings,
    fileNodes,
    documents,
    assets,
    fileStore,
    collaboration,
    events,
    audit,
    clock,
    gitRepositories,
    projects,
    async textFile(projectId, path, content, seq) {
      const file = await node(projectId, path, seq);
      const yjsStateId = YjsStateId.create(uuid(seq + 1));
      await documents.save(
        new Document(DocumentId.create(uuid(seq + 2)), file.id, ContentId.create(uuid(seq + 3)), yjsStateId, MimeType.create('text/asciidoc')),
      );
      collaboration.seed({ projectId, yjsStateId }, content);
      return file.id;
    },
    async binaryFile(projectId, path, bytes, seq, sha256 = null) {
      const file = await node(projectId, path, seq);
      await fileStore.write(projectId, file.path, bytes);
      const mediaType = path.endsWith('.svg') ? 'image/svg+xml' : 'image/png';
      await assets.save(new Asset(file.id, MimeType.create(mediaType), BigInt(bytes.length), NOW, null, sha256));
      return file.id;
    },
  };
}
