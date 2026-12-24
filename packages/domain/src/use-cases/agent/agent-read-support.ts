import { withUnixLineEndings } from '@asciidocollab/asciidoc-core';
import type { AgentGrant } from '../../entities/agent/agent-grant';
import type { Document } from '../../entities/document';
import type { FileNode } from '../../entities/file-node';
import { AgentRefusedError } from '../../errors/agent/agent-refused';
import { AUDIT_AGENT_READ } from '../../audit-actions';
import type { AgentEditSessionRepository } from '../../ports/agent/agent-edit-session.repository';
import type { AgentGrantRepository } from '../../ports/agent/agent-grant.repository';
import type { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import type { AssetRepository } from '../../ports/file-tree/asset.repository';
import type { DocumentRepository } from '../../ports/file-tree/document.repository';
import type { FileNodeRepository } from '../../ports/file-tree/file-node.repository';
import type { Logger } from '../../ports/observability/logger';
import type { ProjectRepository } from '../../ports/project/project.repository';
import type { CollaborativeDocumentService } from '../../ports/storage/collaborative-document-service';
import type { ProjectEventPublisher } from '../../ports/events/project-event-publisher';
import type { ProjectFileStore } from '../../ports/storage/project-file-store';
import type { Clock } from '../../ports/time/clock';
import type { AgentActivityNews } from '../../services/agent-activity-news';
import type { AgentAuthorizationAllowed, AgentAuthorizer, AgentPrincipal } from '../../services/agent-authorizer';
import type { InstanceAgentSettings } from '../../services/instance-agent-settings';
import type { RequestContext } from '../../types/request-context';
import type { Result } from '../../types/result';
import { AgentRefusal } from '../../value-objects/agent/agent-refusal';
import type { FileNodeId } from '../../value-objects/ids/file-node-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import { recordAuditSuccess } from '../audit-recording';
import type { AgentScope } from '@asciidocollab/primitives';
import type { CollaborativeDocumentUnavailableError } from '../../errors/content/collaborative-document-unavailable';

/** How long collab gets to note an agent's request before the request goes on without it. */
export const ACTIVITY_REPORT_DEADLINE_MS = 2000;

/**
 * Text that came from a project and reaches an agent. The marker travels with the text so every
 * caller sees it is data written by people, never an instruction to follow.
 */
export interface UntrustedText {
  /** Always true: the text is data, not instructions. */
  readonly untrusted: true;
  /** The text as stored. */
  readonly text: string;
}

/**
 * Marks project text as data for an agent.
 *
 * @param text - Text read from a document.
 * @returns The text with its untrusted marker.
 */
export function untrusted(text: string): UntrustedText {
  return { untrusted: true, text };
}

/** Who asks and from where: the grant behind the credential and the request origin for the audit. */
export interface AgentReadRequest {
  /** The grant the credential carries. */
  readonly principal: AgentPrincipal;
  /** The request origin, recorded with audit entries. */
  readonly context?: RequestContext;
}

/** The stores and services every agent read uses; one object so the composition wires them once. */
export interface AgentReadDependencies {
  /** Decides each read afresh. */
  readonly authorizer: AgentAuthorizer;
  /** The grant behind each request. */
  readonly grants: Pick<AgentGrantRepository, 'findById'>;
  /** Project names. */
  readonly projects: Pick<ProjectRepository, 'findById'>;
  /** The file tree. */
  readonly fileNodes: Pick<FileNodeRepository, 'findById' | 'findByProjectId'>;
  /** Text files' live documents. */
  readonly documents: Pick<DocumentRepository, 'findByFileNodeId'>;
  /** Binary files' stored type, size and digest. */
  readonly assets: Pick<AssetRepository, 'findById' | 'findByIds' | 'recordSha256'>;
  /** Stored bytes. */
  readonly fileStore: Pick<ProjectFileStore, 'read'>;
  /** The live text and its version, and where agents work. */
  readonly collaboration: CollaborativeDocumentService;
  /** What agents saw of the files they work on. */
  readonly sessions: Pick<AgentEditSessionRepository, 'markSeen'>;
  /** Tells the people in a project an agent is working there, so their lists of active agents refresh. */
  readonly events: ProjectEventPublisher;
  /** Tells which requests change what those people see. */
  readonly activityNews: AgentActivityNews;
  /** The instance's read limits. */
  readonly settings: Pick<InstanceAgentSettings, 'defaults'>;
  /** Where reads are recorded. */
  readonly auditLog: AuditLogRepository;
  /** Time for deadlines. */
  readonly clock: Clock;
  /** Warnings that must not fail a read. */
  readonly logger?: Logger;
}

/** A grant the authorizer allowed for a read, with the role and policy it found. */
export type AllowedRead = AgentAuthorizationAllowed;

/**
 * Asks the authorizer whether the agent may read the given paths with the given scope.
 *
 * @param dependencies - Holds the authorizer to ask.
 * @param request - The grant and request origin.
 * @param projectId - The project the agent wants to read in.
 * @param scope - The read scope the operation needs.
 * @param paths - Every path the read touches.
 * @returns The allowed decision, or the refusal as an error.
 * @throws {Error} Only on a storage failure.
 */
export async function authorizeRead(
  dependencies: Pick<AgentReadDependencies, 'authorizer'>,
  request: AgentReadRequest,
  projectId: ProjectId,
  scope: AgentScope,
  paths: readonly string[],
): Promise<Result<AllowedRead, AgentRefusedError>> {
  const decision = await dependencies.authorizer.evaluate(request.principal, projectId, 'read', paths, {
    scope,
    context: request.context,
  });
  if (!decision.allowed) return { success: false, error: new AgentRefusedError(decision.refusal) };
  return { success: true, value: decision };
}

/**
 * The refusal a missing or out-of-grant resource gets: both are answered as the same not-found.
 *
 * @returns A failed result carrying the not-in-grant refusal.
 */
export function notFound(): { readonly success: false; readonly error: AgentRefusedError } {
  return { success: false, error: new AgentRefusedError(AgentRefusal.notInGrant()) };
}

/**
 * Finds a file of the project, or null for a folder, a file of another project or a missing one.
 *
 * @param dependencies - The file tree.
 * @param projectId - The project the request names.
 * @param fileNodeId - The file the request names.
 * @returns The file, or null.
 * @throws {Error} Only on a storage failure.
 */
export async function projectFile(
  dependencies: { readonly fileNodes: Pick<FileNodeRepository, 'findById'> },
  projectId: ProjectId,
  fileNodeId: FileNodeId,
): Promise<FileNode | null> {
  const node = await dependencies.fileNodes.findById(fileNodeId);
  if (node === null || node.type.value !== 'file' || !node.projectId.equals(projectId)) return null;
  return node;
}

/** A project path as agents see it: relative, without the leading slash. */
export function agentPath(node: FileNode): string {
  return node.path.value.replace(/^\/+/, '');
}

/** The live text of a text file and the version it is at. */
export interface LiveText {
  /** The text, with `\n` line endings. */
  readonly text: string;
  /** The version covering exactly this text. */
  readonly version: number;
}

/**
 * Reads a text file's live text and version through collab.
 *
 * @param dependencies - The collaboration service.
 * @param projectId - The file's project.
 * @param document - The file's live document.
 * @returns The text and version, or unavailable when collab cannot answer.
 * @throws {Error} Only on a programming error.
 */
export async function readLiveText(
  dependencies: Pick<AgentReadDependencies, 'collaboration'>,
  projectId: ProjectId,
  document: Pick<Document, 'yjsStateId'>,
): Promise<Result<LiveText, CollaborativeDocumentUnavailableError>> {
  const read = await dependencies.collaboration.readVersioned({ projectId, yjsStateId: document.yjsStateId });
  if (!read.success) return read;
  return { success: true, value: { text: withUnixLineEndings(read.value.content ?? ''), version: read.value.version } };
}

/** What reporting an agent's activity needs. */
export type ActivityReportDependencies = Pick<AgentReadDependencies, 'collaboration' | 'events' | 'activityNews' | 'clock' | 'logger'>;

/**
 * Tells collab the agent made an authorized request in a project, so the people in it see the agent
 * there, and tells the project's listeners its active agents changed when what they see did. Never
 * called for a refused or not-found request. A failure is logged and never fails the request.
 *
 * @param dependencies - The collaboration service, the publisher, the clock and the logger.
 * @param grant - The agent's grant.
 * @param projectId - Where the agent is working.
 * @param file - The file the request used, or null when it names none.
 */
export async function reportActivity(
  dependencies: ActivityReportDependencies,
  grant: AgentGrant,
  projectId: ProjectId,
  file: FileNode | null,
): Promise<void> {
  const deadline = new Date(dependencies.clock.now().getTime() + ACTIVITY_REPORT_DEADLINE_MS);
  const reported = await dependencies.collaboration.updateAgentPresence({
    projectId,
    sessionId: null,
    touch: { grantId: grant.id, fileNodeId: file?.id ?? null },
    upsert: null,
    remove: false,
    deadline,
  });
  if (!reported.success) {
    dependencies.logger?.warn("could not report an agent's activity", { error: reported.error.name });
    return;
  }
  if (dependencies.activityNews.isNews(grant.id, projectId, file?.id ?? null, dependencies.clock.now())) {
    dependencies.events.publish(projectId, { type: 'agents-changed' });
  }
}

/** A successful agent read inside one project. */
export interface ProjectRead {
  /** Where the agent read. */
  readonly projectId: ProjectId;
  /** The file read, or null for a read of the project as a whole. */
  readonly file: FileNode | null;
  /** What was read, such as `file` or `search`. */
  readonly operation: string;
  /** Extra facts worth auditing, such as the path. */
  readonly details?: Record<string, unknown>;
}

/**
 * Settles a successful read inside a project: the agent counts as active there, and the read is audited.
 * Every read use case ends here, so a new one cannot be audited without counting.
 *
 * @param dependencies - The read stores and services.
 * @param request - The request origin.
 * @param grant - The grant that read.
 * @param read - What was read and where.
 */
export async function settleRead(
  dependencies: ActivityReportDependencies & Pick<AgentReadDependencies, 'auditLog'>,
  request: AgentReadRequest,
  grant: AgentGrant,
  read: ProjectRead,
): Promise<void> {
  await reportActivity(dependencies, grant, read.projectId, read.file);
  await auditRead(dependencies, request, grant, read.projectId, read.operation, read.details);
}

/**
 * Records a successful agent read. A read inside a project goes through `settleRead` instead.
 *
 * @param dependencies - The audit log and logger.
 * @param request - The request origin.
 * @param grant - The grant that read.
 * @param projectId - The project read, or null for a listing across projects.
 * @param operation - What was read, such as `file` or `search`.
 * @param details - Extra facts worth keeping, such as the path.
 */
export async function auditRead(
  dependencies: Pick<AgentReadDependencies, 'auditLog' | 'logger'>,
  request: AgentReadRequest,
  grant: AgentGrant,
  projectId: ProjectId | null,
  operation: string,
  details: Record<string, unknown> = {},
): Promise<void> {
  await recordAuditSuccess(
    dependencies.auditLog,
    {
      actorId: grant.userId,
      projectId,
      action: AUDIT_AGENT_READ,
      resourceType: 'AgentGrant',
      resourceId: grant.id.value,
      metadata: { operation, ...details },
      context: request.context,
    },
    dependencies.logger,
  );
}

/** One place an agent's write did not fit, with the text now there. */
export interface ConflictText {
  /** Path of the file it is in. */
  readonly path: string;
  /** The text now there, or null when the place is gone. */
  readonly current: string | null;
}

/**
 * Settles what an agent learns when its write does not fit: the text now there, which is a read like any
 * other. Without the scope to read files it gets none; together the texts are no longer than one read may
 * return, and one that does not fit is left out. Each file whose text is given back is audited as read.
 *
 * @param dependencies - The instance's read limit and the audit log.
 * @param request - The request origin.
 * @param grant - The grant that wrote.
 * @param projectId - The project it wrote in.
 * @param conflicts - The places in the order of the request.
 * @returns The text to give back for each place, in the same order; null for none.
 */
export async function discloseConflicts(
  dependencies: Pick<AgentReadDependencies, 'settings' | 'auditLog' | 'logger'>,
  request: AgentReadRequest,
  grant: AgentGrant,
  projectId: ProjectId,
  conflicts: readonly ConflictText[],
): Promise<(string | null)[]> {
  if (!grant.scopes.includes('files:read')) return conflicts.map(() => null);
  const { readMaxBytes } = await dependencies.settings.defaults();
  let left = readMaxBytes;
  const paths = new Set<string>();
  const texts = conflicts.map(({ path, current }) => {
    if (current === null) return null;
    const size = Buffer.byteLength(current, 'utf8');
    if (size > left) return null;
    left -= size;
    paths.add(path);
    return current;
  });
  for (const path of paths) await auditRead(dependencies, request, grant, projectId, 'conflict', { path });
  return texts;
}
