import type { AgentGrant } from '../../entities/agent/agent-grant';
import type { FileNode } from '../../entities/file-node';
import type { ReviewComment } from '../../entities/review-comment';
import { AgentRefusedError } from '../../errors/agent/agent-refused';
import { AnchorsChangedError } from '../../errors/review/anchors-changed';
import type { AgentClientRepository } from '../../ports/agent/agent-client.repository';
import type { AgentRequestRepository } from '../../ports/agent/agent-request.repository';
import type { StagedAssetRepository } from '../../ports/agent/staged-asset.repository';
import type { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import type { ProposalRepository } from '../../ports/review/proposal.repository';
import type { ReviewCommentRepository } from '../../ports/review/review-comment.repository';
import type { DocumentRepository } from '../../ports/file-tree/document.repository';
import type { FileNodeRepository } from '../../ports/file-tree/file-node.repository';
import type { AgentAuthorizationAllowed } from '../../services/agent-authorizer';
import type { EndAgentGrant } from '../../services/end-agent-grant';
import type { RequestContext } from '../../types/request-context';
import type { Result } from '../../types/result';
import { AgentRefusal } from '../../value-objects/agent/agent-refusal';
import { roleMeets } from '../../value-objects/agent/scope';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { ReviewCommentId } from '../../value-objects/ids/review-comment-id';
import type { UserId } from '../../value-objects/ids/user-id';
import type { AgentQuotaKind, NotifyUsersUseCase } from '../notifications/notify-users';
import { agentPath, discloseConflicts, projectFile, type AgentReadDependencies, type AgentReadRequest } from './agent-read-support';
import { suggestionTargets } from '../review/suggestion-target';
import type { DraftError, ProposedChange, TargetedChange } from './draft-suggestions';

/** The stores and services every agent review write uses; one object so the composition wires them once. */
export interface AgentReviewDependencies extends AgentReadDependencies {
  /** Text files' live documents, also by their own id. */
  readonly documents: Pick<DocumentRepository, 'findByFileNodeId' | 'findById'>;
  /** Suggestions and the threads they answer. */
  readonly reviews: Pick<
    ReviewCommentRepository,
    'findById' | 'findSuggestions' | 'closeSuggestions' | 'listByProject' | 'listSuggestionKeys' | 'listReplies' | 'create'
  >;
  /** Proposals, stored with their suggestions within the grant's limit. */
  readonly proposals: ProposalRepository;
  /** Who asked the agent for work in a thread it answers. */
  readonly requests: Pick<AgentRequestRepository, 'findLastDelivered' | 'listForComments'>;
  /** The agent's name, for the audit and the notice. */
  readonly clients: Pick<AgentClientRepository, 'findById'>;
  /** Tells the agent's user that suggestions wait. */
  readonly notifyUsers: Pick<NotifyUsersUseCase, 'execute'>;
  /** Pauses a grant that reached one of its quotas. */
  readonly endAgentGrant: Pick<EndAgentGrant, 'pause'>;
  /** The binary files agents staged, which a binary suggestion brings. */
  readonly stagedAssets: Pick<StagedAssetRepository, 'findById'>;
}

/**
 * Asks the authorizer whether the agent may write reviews on the given files. Every use case asks when it
 * starts and again right before it writes, since access may end in between.
 *
 * @param dependencies - Holds the authorizer to ask.
 * @param request - The grant and request origin.
 * @param projectId - The project the agent wants to review in.
 * @param paths - Every file the write is about.
 * @returns The allowed decision, or the refusal as an error.
 * @throws {Error} Only on a storage failure.
 */
export async function authorizeReview(
  dependencies: Pick<AgentReviewDependencies, 'authorizer'>,
  request: AgentReadRequest,
  projectId: ProjectId,
  paths: readonly string[],
): Promise<Result<AgentAuthorizationAllowed, AgentRefusedError>> {
  const decision = await dependencies.authorizer.evaluate(request.principal, projectId, 'review.write', paths, {
    scope: 'review:write',
    context: request.context,
  });
  if (!decision.allowed) return { success: false, error: new AgentRefusedError(decision.refusal) };
  return { success: true, value: decision };
}

/**
 * Finds the text file each change names.
 *
 * @param dependencies - The file tree and the live documents.
 * @param projectId - The project the request names.
 * @param changes - The proposed changes.
 * @returns The changes with their files, or null when one names no text file of the project.
 * @throws {Error} Only on a storage failure.
 */
export async function targetChanges(
  dependencies: Pick<AgentReviewDependencies, 'fileNodes' | 'documents'>,
  projectId: ProjectId,
  changes: readonly ProposedChange[],
): Promise<TargetedChange[] | null> {
  const found = new Map<string, Pick<TargetedChange, 'file' | 'document'>>();
  const targets: TargetedChange[] = [];
  for (const [index, change] of changes.entries()) {
    let target = found.get(change.fileNodeId.value);
    if (target === undefined) {
      const file = await projectFile(dependencies, projectId, change.fileNodeId);
      const document = file === null ? null : await dependencies.documents.findByFileNodeId(file.id);
      if (file === null || document === null) return null;
      target = { file, document };
      found.set(change.fileNodeId.value, target);
    }
    targets.push({ index, change, ...target });
  }
  return targets;
}

/**
 * Finds the path of the file a thread is in, so that an agent can only answer threads in files it may see.
 *
 * @param dependencies - The review items and the file tree.
 * @param projectId - The project the request names.
 * @param threadId - Which comment or task the agent wants to answer.
 * @returns The path, or null when there is no such thread, it is a reply or a suggestion, or its file is gone.
 * @throws {Error} Only on a storage failure.
 */
export async function threadPath(
  dependencies: Pick<AgentReviewDependencies, 'fileNodes' | 'documents' | 'reviews'>,
  projectId: ProjectId,
  threadId: ReviewCommentId,
): Promise<string | null> {
  const thread = await dependencies.reviews.findById(projectId, threadId);
  if (thread === null || !thread.isRoot() || thread.isSuggestion()) return null;
  const file = await reviewItemFile(dependencies, projectId, thread);
  return file === null ? null : agentPath(file);
}

/**
 * Finds the file a review item is on.
 *
 * @param dependencies - The file tree and the live documents.
 * @param projectId - The project the request names.
 * @param item - The comment, task, reply or suggestion.
 * @returns The file, or null when it is gone.
 * @throws {Error} Only on a storage failure.
 */
export async function reviewItemFile(
  dependencies: { readonly documents: Pick<DocumentRepository, 'findById'>; readonly fileNodes: Pick<FileNodeRepository, 'findById'> },
  projectId: ProjectId,
  item: Pick<ReviewComment, 'documentId'>,
): Promise<FileNode | null> {
  const document = item.documentId === null ? null : await dependencies.documents.findById(item.documentId);
  return document === null ? null : projectFile(dependencies, projectId, document.fileNodeId);
}

/**
 * Tells whether a person may ask an agent for something: its own user always, and other editors while the
 * grant takes their requests.
 *
 * @param members - The person's role.
 * @param grant - The agent's grant.
 * @param projectId - Where they ask.
 * @param userId - Who asks.
 * @returns True when what they ask for counts as a request.
 * @throws {Error} Only on a storage failure.
 */
export async function mayAskAgent(
  members: Pick<ProjectMemberRepository, 'findByCompositeKey'>,
  grant: AgentGrant,
  projectId: ProjectId,
  userId: UserId,
): Promise<boolean> {
  if (grant.userId.equals(userId)) return true;
  if (!grant.allowRequestsFromEditors) return false;
  const member = await members.findByCompositeKey(projectId, userId);
  return member !== null && roleMeets(member.role.value, 'editor');
}

/**
 * Lists the paths of the files suggestions change, and of those they would create. One whose file was
 * deleted has none.
 *
 * @param dependencies - The file tree and the live documents.
 * @param projectId - The project the request names.
 * @param suggestions - What the agent acts on.
 * @returns The distinct paths.
 * @throws {Error} Only on a storage failure.
 */
export async function suggestionPaths(
  dependencies: Pick<AgentReviewDependencies, 'fileNodes' | 'documents'>,
  projectId: ProjectId,
  suggestions: readonly ReviewComment[],
): Promise<string[]> {
  const targetOf = suggestionTargets(dependencies, projectId);
  const paths = new Set<string>();
  for (const suggestion of suggestions) {
    const target = await targetOf(suggestion);
    if (target !== null) paths.add(target.path);
  }
  return [...paths];
}

/**
 * Refuses a request because its grant reached a quota, and pauses the grant, which tells its user.
 *
 * @param dependencies - Pauses the grant.
 * @param grant - The grant that reached the quota.
 * @param quota - Which one.
 * @param context - The request origin, recorded with the pause.
 * @returns The `quota` refusal to answer.
 * @throws {Error} Only on a storage failure.
 */
export async function refuseForQuota(
  dependencies: Pick<AgentReviewDependencies, 'endAgentGrant'>,
  grant: AgentGrant,
  quota: Exclude<AgentQuotaKind, 'edits'>,
  context: RequestContext | undefined,
): Promise<{ readonly success: false; readonly error: AgentRefusedError }> {
  // A grant another request paused meanwhile stays as it is; the refusal stands either way.
  await dependencies.endAgentGrant.pause(grant.id, 'QUOTA', { actorId: null, quota, ...(context === undefined ? {} : { context }) });
  const { openSuggestionsPerProject, suggestionsPerProposal } = grant.quotas;
  const detail =
    quota === 'open_suggestions'
      ? `This agent may have ${openSuggestionsPerProject} open suggestions in a project; it was paused.`
      : `This agent may send ${suggestionsPerProposal} suggestions in one proposal; it was paused.`;
  return { success: false, error: new AgentRefusedError(AgentRefusal.create('quota', detail)) };
}

/**
 * Turns down changes that could not be drafted. The text now at a place that moved on goes to the agent
 * only as far as it may read it.
 *
 * @param dependencies - The instance's read limit and the audit log.
 * @param request - The request origin.
 * @param grant - The grant that proposed.
 * @param targets - The changes with their files.
 * @param error - Why they could not be drafted.
 * @returns The error to answer.
 */
export async function refuseDraft(
  dependencies: Pick<AgentReviewDependencies, 'settings' | 'auditLog' | 'logger'>,
  request: AgentReadRequest,
  grant: AgentGrant,
  targets: readonly TargetedChange[],
  error: DraftError,
): Promise<{ readonly success: false; readonly error: DraftError }> {
  if (!(error instanceof AnchorsChangedError)) return { success: false, error };
  const fileOf = (index: number) => (targets.find((target) => target.index === index) ?? targets[0]).file;
  const conflicts = error.changes.map(({ index, current }) => ({ path: agentPath(fileOf(index)), current }));
  const texts = await discloseConflicts(dependencies, request, grant, targets[0].file.projectId, conflicts);
  return { success: false, error: new AnchorsChangedError(error.changes.map(({ index }, position) => ({ index, current: texts[position] }))) };
}

/** Who acted for whom, as every audit entry about an agent's suggestion records it. */
export interface AgentAuditOrigin {
  /** The agent acts, not the person. */
  readonly via: 'agent';
  /** The grant it acts under. */
  readonly grantId: string;
  /** Its registered client. */
  readonly clientId: string;
  /** The name it goes by. */
  readonly agentName: string;
  /** The member who asked for the work, when another than the grant's user did. */
  readonly requestedById?: string;
}

/**
 * Describes the acting agent for an audit entry.
 *
 * @param grant - The grant it acts under.
 * @param agentName - The name it goes by.
 * @param suggestions - What it acted on; the first carries who asked.
 * @returns The facts to record.
 */
export function agentAuditOrigin(grant: AgentGrant, agentName: string, suggestions: readonly ReviewComment[] = []): AgentAuditOrigin {
  const requestedById = suggestions[0]?.suggestion?.requestedById?.value;
  return {
    via: 'agent',
    grantId: grant.id.value,
    clientId: grant.agentClientId.value,
    agentName,
    ...(requestedById === undefined ? {} : { requestedById }),
  };
}
