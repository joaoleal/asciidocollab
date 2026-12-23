import type { AgentCapability, AgentScope } from '@asciidocollab/primitives';
import type { GitOperation } from '../../entities/git-operation';
import type { PendingAction } from '../../entities/agent/pending-action';
import { BinaryVersionMismatchError } from '../../errors/content/binary-version-mismatch';
import { UnsupportedMediaTypeError } from '../../errors/content/unsupported-media-type';
import { UploadTooLargeError } from '../../errors/content/upload-too-large';
import type { DomainError } from '../../errors/domain-error';
import { FileConflictError } from '../../errors/file-tree/file-conflict';
import { GitOperationInProgressError } from '../../errors/git/git-operation-in-progress';
import type { GitOperationRepository } from '../../ports/git/git-operation-repository';
import type { ProjectGitAccess } from '../../ports/git/project-git-access';
import type { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import type { AgentAuthorizationAllowed } from '../../services/agent-authorizer';
import type { JsonObject } from '../../types/json';
import type { Result } from '../../types/result';
import { isAsciiDocumentFileName } from '../../value-objects/files/asciidoc-file-name';
import { MimeType } from '../../value-objects/files/mime-type';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { StagedAssetId } from '../../value-objects/ids/staged-asset-id';
import type { UserId } from '../../value-objects/ids/user-id';
import { AUDIT_AGENT_FILE_CREATED, AUDIT_AGENT_FILE_DELETED, AUDIT_AGENT_FILE_MOVED } from '../../audit-actions';
import { discardStagedAsset } from '../sweeps/sweep-staged-assets';
import { checkUpload, contentDigest, replaceFile, uploadFile } from './agent-binary-writes';
import { isTextFilePath, namedPath, nodeAt, settleFileWrite, type AgentFileDependencies, type AgentNamedPath } from './agent-file-support';
import { readCommitRequest, readCreateRequest, readDeleteRequest, readMoveRequest, readReplaceRequest } from './agent-file-payload';
import { moveFile } from './agent-file-writes';
import { agentPath, projectFile } from './agent-read-support';
import type { ApprovedAction, ExecutionFailure, PendingActionExecutor } from './decide-pending-action';

/** The answer for a request whose stored form cannot be read. */
const UNREADABLE = 'The request cannot be read any more.';

/** The approval an approved write is recorded under. */
function approvalOf({ action, approvedById }: ApprovedAction): { readonly actionId: ApprovedAction['action']['id']; readonly approvedById: string } {
  return { actionId: action.id, approvedById: approvedById.value };
}

/** Leaves the request origin out when there is none. */
function contextOf({ context }: ApprovedAction): Pick<ApprovedAction, 'context'> {
  return context === undefined ? {} : { context };
}

/**
 * Asks once more whether the agent could do what it asked for itself; a person's approval stands in only
 * for the approval the project wanted, not for access the agent lost.
 *
 * @param dependencies - The authorizer.
 * @param approved - The action and its approver.
 * @param question - What the agent asked to do, with which scope, on which paths.
 * @param question.capability - What the agent asked to do.
 * @param question.scope - The scope it needs.
 * @param question.paths - Every path it touches.
 * @param question.alsoScope - A second scope it needs as well, if any.
 * @returns The allowed decision, or why the action fails, in words for the approver.
 * @throws {Error} Only on a storage failure.
 */
export async function authorizeAgain(
  dependencies: Pick<AgentFileDependencies, 'authorizer'>,
  approved: ApprovedAction,
  question: { readonly capability: AgentCapability; readonly scope: AgentScope; readonly paths: readonly string[]; readonly alsoScope?: AgentScope },
): Promise<Result<AgentAuthorizationAllowed, string>> {
  const { action } = approved;
  const decision = await dependencies.authorizer.evaluate({ grantId: action.grantId }, action.projectId, question.capability, question.paths, {
    scope: question.scope,
    ...contextOf(approved),
  });
  if (!decision.allowed) {
    return { success: false, error: decision.refusal.isNotInGrant() ? 'The agent has no access to these files any more.' : decision.refusal.detail };
  }
  if (question.alsoScope !== undefined && !decision.grant.hasScope(question.alsoScope)) {
    return { success: false, error: 'The agent may not change files any more.' };
  }
  return { success: true, value: decision };
}

/**
 * Says in words for the approver why a write the people's operation refused did not happen.
 *
 * @param error - What the operation answered.
 * @returns The reason.
 */
function failureOf(error: DomainError): string {
  if (error instanceof FileConflictError) return 'A file is at that path now. Nothing was changed.';
  if (error instanceof BinaryVersionMismatchError) return 'The file changed after the agent asked. Nothing was changed.';
  if (error instanceof UnsupportedMediaTypeError) return `The file was refused: ${error.reasons.join('; ')}. Nothing was changed.`;
  if (error instanceof UploadTooLargeError) return 'The file is larger than uploads may be now. Nothing was changed.';
  return 'The change could not be made. Nothing was changed.';
}

/**
 * Finds the file a request named, at the path it had when the agent asked.
 *
 * @param dependencies - The file tree.
 * @param approved - The action.
 * @param target - The file and its path then.
 * @param target.fileNodeId - The file the request named.
 * @param target.path - Its path when the agent asked.
 * @returns The file, or why the action fails.
 * @throws {Error} Only on a storage failure.
 */
async function fileAsAsked(
  dependencies: Pick<AgentFileDependencies, 'fileNodes'>,
  approved: ApprovedAction,
  target: { readonly fileNodeId: Parameters<typeof projectFile>[2]; readonly path: string },
): Promise<Result<NonNullable<Awaited<ReturnType<typeof projectFile>>>, string>> {
  const file = await projectFile(dependencies, approved.action.projectId, target.fileNodeId);
  if (file === null) return { success: false, error: 'The file does not exist any more.' };
  if (agentPath(file) !== target.path) return { success: false, error: 'The file was moved or renamed after the agent asked. Nothing was changed.' };
  return { success: true, value: file };
}

/**
 * Finds the folder a path goes into and checks that the path is still free.
 *
 * @param dependencies - The file tree.
 * @param approved - The action.
 * @param named - Where the file goes.
 * @returns The folder, or why the action fails.
 * @throws {Error} Only on a storage failure.
 */
async function freePlace(
  dependencies: Pick<AgentFileDependencies, 'fileNodes'>,
  approved: ApprovedAction,
  named: AgentNamedPath,
): Promise<Result<NonNullable<Awaited<ReturnType<typeof nodeAt>>>, string>> {
  const { projectId } = approved.action;
  const folder = await nodeAt(dependencies, projectId, named.folder);
  if (folder?.type.value !== 'folder') return { success: false, error: 'The folder does not exist any more. Nothing was changed.' };
  if ((await nodeAt(dependencies, projectId, named.path.value)) !== null) return { success: false, error: 'A file is at that path now. Nothing was changed.' };
  return { success: true, value: folder };
}

/**
 * Reads staged bytes back and lets them go: whatever the action's outcome, they are not needed again.
 *
 * @param dependencies - The staged files and their bytes.
 * @param approved - The action.
 * @param stagedAssetId - Where the bytes wait.
 * @returns The type and bytes, or why the action fails.
 * @throws {Error} Only on a storage failure.
 */
async function takeStaged(
  dependencies: Pick<AgentFileDependencies, 'stagedAssets' | 'stagedStore'>,
  approved: ApprovedAction,
  stagedAssetId: StagedAssetId,
): Promise<Result<{ readonly mediaType: MimeType; readonly bytes: Buffer }, string>> {
  const staged = await dependencies.stagedAssets.findById(approved.action.projectId, stagedAssetId);
  const bytes = staged === null ? null : await dependencies.stagedStore.read(staged.storageKey);
  await discardStagedAsset({ assets: dependencies.stagedAssets, store: dependencies.stagedStore }, stagedAssetId);
  if (staged === null || bytes === null) return { success: false, error: 'The file the agent sent is gone; it was kept for a day.' };
  return { success: true, value: { mediaType: MimeType.create(staged.mimeType), bytes } };
}

/** Deletes a file a person approved deleting. */
export class DeleteFileExecutor implements PendingActionExecutor {
  /**
   * @param dependencies - The stores and services a file write touches.
   */
  constructor(private readonly dependencies: AgentFileDependencies) {}

  /** @inheritdoc */
  async run(approved: ApprovedAction): Promise<ExecutionFailure> {
    const request = readDeleteRequest(approved.action.payload);
    if (request === null) return UNREADABLE;
    const file = await fileAsAsked(this.dependencies, approved, request);
    if (!file.success) return file.error;
    const allowed = await authorizeAgain(this.dependencies, approved, { capability: 'delete_move', scope: 'files:delete', paths: [request.path] });
    if (!allowed.success) return allowed.error;
    const digest = await contentDigest(this.dependencies, file.value);
    if (!digest.success) return failureOf(digest.error);
    if (digest.value !== request.contentSha256) return 'The file changed after the agent asked. Nothing was deleted.';
    const { grant } = allowed.value;
    const { projectId } = approved.action;
    const deleted = await this.dependencies.fileTree.delete.execute(grant.userId, file.value.id, projectId, approved.context);
    if (!deleted.success) return failureOf(deleted.error);
    const record = { action: AUDIT_AGENT_FILE_DELETED, grant, projectId, fileNodeId: file.value.id, change: 'deleted' as const, details: { path: request.path }, approval: approvalOf(approved), ...contextOf(approved) };
    await settleFileWrite(this.dependencies, record, null);
    return null;
  }
}

/** Moves a file a person approved moving. */
export class MoveFileExecutor implements PendingActionExecutor {
  /**
   * @param dependencies - The stores and services a file write touches.
   */
  constructor(private readonly dependencies: AgentFileDependencies) {}

  /** @inheritdoc */
  async run(approved: ApprovedAction): Promise<ExecutionFailure> {
    const request = readMoveRequest(approved.action.payload);
    const named = request === null ? null : namedPath(request.newPath);
    if (request === null || named === null || !named.success) return UNREADABLE;
    const file = await fileAsAsked(this.dependencies, approved, request);
    if (!file.success) return file.error;
    const paths = [request.path, named.value.relative];
    const allowed = await authorizeAgain(this.dependencies, approved, { capability: 'delete_move', scope: 'files:delete', paths });
    if (!allowed.success) return allowed.error;
    const folder = await freePlace(this.dependencies, approved, named.value);
    if (!folder.success) return folder.error;
    const { grant } = allowed.value;
    const moved = await moveFile(this.dependencies, { grant, file: file.value, folder: folder.value, named: named.value, ...contextOf(approved) });
    if (!moved.success) return failureOf(moved.error);
    const { projectId } = approved.action;
    const details = { path: request.path, newPath: named.value.relative };
    const record = { action: AUDIT_AGENT_FILE_MOVED, grant, projectId, fileNodeId: file.value.id, change: 'moved' as const, details, approval: approvalOf(approved), ...contextOf(approved) };
    await settleFileWrite(this.dependencies, record, await this.dependencies.fileNodes.findById(file.value.id));
    return null;
  }
}

/** Replaces a binary file's bytes with staged ones a person approved. */
export class BinaryReplaceExecutor implements PendingActionExecutor {
  /**
   * @param dependencies - The stores and services a file write touches.
   */
  constructor(private readonly dependencies: AgentFileDependencies) {}

  /** @inheritdoc */
  async run(approved: ApprovedAction): Promise<ExecutionFailure> {
    const request = readReplaceRequest(approved.action.payload);
    if (request === null) return UNREADABLE;
    const staged = await takeStaged(this.dependencies, approved, request.stagedAssetId);
    if (!staged.success) return staged.error;
    const file = await fileAsAsked(this.dependencies, approved, request);
    if (!file.success) return file.error;
    const question = { capability: 'delete_move', scope: 'files:delete', alsoScope: 'files:write', paths: [request.path] } as const;
    const allowed = await authorizeAgain(this.dependencies, approved, question);
    if (!allowed.success) return allowed.error;
    const { mediaType, bytes } = staged.value;
    // The bytes are checked again: the checks or the limit may have changed in the day they waited.
    const checked = await this.dependencies.validation.check(mediaType.value, bytes, request.path);
    if (!checked.success) return failureOf(checked.error);
    const write = { file: file.value, baseSha256: request.baseSha256, mediaType, bytes, grant: allowed.value.grant, approval: approvalOf(approved), ...contextOf(approved) };
    const replaced = await replaceFile(this.dependencies, write);
    return replaced.success ? null : failureOf(replaced.error);
  }
}

/** Runs a write that waited only because the instance requires approval: an edit, a new file or an upload. */
export class DirectWriteExecutor implements PendingActionExecutor {
  /**
   * @param dependencies - The stores and services a file write touches.
   * @param edits - Runs a waiting edit.
   * @param commits - Runs a waiting commit.
   */
  constructor(
    private readonly dependencies: AgentFileDependencies,
    private readonly edits: PendingActionExecutor,
    private readonly commits?: PendingActionExecutor,
  ) {}

  /**
   * Tells a waiting commit, which writes no file and which git's commit would wait for, from the rest.
   *
   * @param action - The action about to run.
   * @returns False for a commit.
   */
  writesProjectFiles(action: PendingAction): boolean {
    return readCommitRequest(action.payload) === null;
  }

  /** @inheritdoc */
  async run(approved: ApprovedAction): Promise<ExecutionFailure> {
    if (readCommitRequest(approved.action.payload) !== null) return this.commits === undefined ? UNREADABLE : this.commits.run(approved);
    const request = readCreateRequest(approved.action.payload);
    if (request === null) return this.edits.run(approved);
    const named = namedPath(request.path);
    if (!named.success) return UNREADABLE;
    const staged = request.form === 'upload' ? await takeStaged(this.dependencies, approved, request.stagedAssetId) : null;
    if (staged !== null && !staged.success) return staged.error;
    const allowed = await authorizeAgain(this.dependencies, approved, { capability: 'create', scope: 'files:create', paths: [named.value.relative] });
    if (!allowed.success) return allowed.error;
    const folder = await freePlace(this.dependencies, approved, named.value);
    if (!folder.success) return folder.error;
    const { grant } = allowed.value;
    if (staged !== null) return this.upload(approved, named.value, folder.value, grant, staged.value);
    if (request.form !== 'create' || !isTextFilePath(named.value.relative)) return UNREADABLE;
    const { projectId } = approved.action;
    const mimeType = MimeType.create(isAsciiDocumentFileName(named.value.name) ? 'text/asciidoc' : 'text/plain');
    const content = Buffer.from(request.content, 'utf8');
    const created = await this.dependencies.fileTree.create.execute(grant.userId, projectId, folder.value.id, named.value.name, mimeType, content, approved.context);
    if (!created.success) return failureOf(created.error);
    const { fileNodeId } = created.value;
    const details = { path: named.value.relative };
    const record = { action: AUDIT_AGENT_FILE_CREATED, grant, projectId, fileNodeId, change: 'created' as const, details, approval: approvalOf(approved), ...contextOf(approved) };
    await settleFileWrite(this.dependencies, record, await this.dependencies.fileNodes.findById(fileNodeId));
    return null;
  }

  /** Checks the staged bytes again as the people's upload would keep them, then uploads them. */
  private async upload(
    approved: ApprovedAction,
    named: AgentNamedPath,
    folder: NonNullable<Awaited<ReturnType<typeof nodeAt>>>,
    grant: AgentAuthorizationAllowed['grant'],
    { mediaType, bytes }: { readonly mediaType: MimeType; readonly bytes: Buffer },
  ): Promise<ExecutionFailure> {
    const checked = await checkUpload(this.dependencies, named.relative, mediaType, bytes);
    if (!checked.success) return failureOf(checked.error);
    const write = { projectId: approved.action.projectId, named, folder, mediaType, bytes, grant, approval: approvalOf(approved), ...contextOf(approved) };
    const uploaded = await uploadFile(this.dependencies, write);
    return uploaded.success ? null : failureOf(uploaded.error);
  }
}

/** What sending a project's commits to its remote touches. */
export interface PushExecutorDependencies extends Pick<AgentFileDependencies, 'authorizer' | 'auditLog' | 'logger'> {
  /** Who may push. */
  readonly members: Pick<ProjectMemberRepository, 'findByCompositeKey'>;
  /** The queue the git worker takes its operations from. */
  readonly gitOperations: Pick<GitOperationRepository, 'enqueue'>;
  /** What the project's repository would push now, compared with what the approver was shown. */
  readonly git: Pick<ProjectGitAccess, 'status' | 'outgoing'>;
  /**
   * Told of every operation queued, so the people of the project hear when it ends.
   *
   * @param operation - The queued push.
   */
  readonly onQueued?: (operation: GitOperation) => void;
}

/** Said when what a push would send is no longer what its approver was shown. */
const PUSH_CHANGED = 'The branch or the commits to push changed since the agent asked. Nothing was pushed; ask the agent again.';

/**
 * Reads the branch and the commits, newest first, a push request listed for its approver.
 *
 * @param payload - The request as kept.
 * @returns Both, or null when the request does not name them.
 */
function listedPush(payload: JsonObject): { readonly branch: string; readonly commits: readonly string[] } | null {
  const { branch, commits } = payload;
  if (typeof branch !== 'string' || !Array.isArray(commits)) return null;
  const hashes = commits.filter((commit): commit is string => typeof commit === 'string');
  return hashes.length === commits.length && hashes.length > 0 ? { branch, commits: hashes } : null;
}

/**
 * Queues a push a person approved, as that person, the same way a person's own push is queued: the git
 * worker pushes the current branch and never forces. It sends exactly what the approver was shown: the
 * branch and commits the request listed are checked here, and again by the worker while it holds the
 * project, and the push is refused, sending nothing, when either changed. Nothing else of the request
 * decides how the push runs.
 */
export class PushExecutor implements PendingActionExecutor {
  readonly needsReauthentication = true;

  /**
   * @param dependencies - The authorizer, the members and the queue.
   */
  constructor(private readonly dependencies: PushExecutorDependencies) {}

  /** @inheritdoc */
  async run(approved: ApprovedAction): Promise<ExecutionFailure> {
    const allowed = await authorizeAgain(this.dependencies, approved, { capability: 'git.push_request', scope: 'git:commit', paths: [] });
    if (!allowed.success) return allowed.error;
    const { projectId } = approved.action;
    const member = await this.dependencies.members.findByCompositeKey(projectId, approved.approvedById);
    const role = member?.role.value;
    if (role !== 'owner' && role !== 'editor') return 'Only an editor or owner can push.';
    const listed = listedPush(approved.action.payload);
    if (listed === null) return PUSH_CHANGED;
    const unchanged = await this.stillListed(projectId, approved.approvedById, listed);
    if (unchanged !== null) return unchanged;
    let operation: GitOperation;
    try {
      operation = await this.dependencies.gitOperations.enqueue({
        projectId,
        kind: 'PUSH',
        triggeredByUserId: approved.approvedById,
        branch: listed.branch,
        expectedCommits: listed.commits,
      });
    } catch (error) {
      if (error instanceof GitOperationInProgressError) return 'Another git operation is running. Nothing was pushed; ask the agent again.';
      throw error;
    }
    this.dependencies.onQueued?.(operation);
    return null;
  }

  /**
   * Compares what a push would send now with what the request listed.
   *
   * @param projectId - Whose repository git is asked about.
   * @param approvedById - Who approved, as whom git is asked.
   * @param listed - The branch and the commits the approver was shown.
   * @returns Null when both are unchanged, or why nothing is pushed.
   * @throws {Error} Only when the process that runs git cannot be reached.
   */
  private async stillListed(projectId: ProjectId, approvedById: UserId, listed: NonNullable<ReturnType<typeof listedPush>>): Promise<ExecutionFailure> {
    const status = await this.dependencies.git.status(projectId, approvedById);
    if (!status.success) return 'Git could not say what the push would send. Nothing was pushed.';
    if (status.value.branch !== listed.branch) return PUSH_CHANGED;
    const outgoing = await this.dependencies.git.outgoing(projectId, approvedById);
    if (!outgoing.success) return 'Git could not say what the push would send. Nothing was pushed.';
    const hashes = outgoing.value.commits.map(({ hash }) => hash);
    const same = hashes.length === listed.commits.length && hashes.every((hash, index) => hash === listed.commits[index]);
    return same ? null : PUSH_CHANGED;
  }
}
