import { createHash, randomUUID } from 'node:crypto';
import type { AgentCapability, AgentScope } from '@asciidocollab/primitives';
import type { AgentGrant } from '../../entities/agent/agent-grant';
import { STAGED_ASSET_LIFETIME_MS, StagedAsset } from '../../entities/agent/staged-asset';
import type { FileNode } from '../../entities/file-node';
import { AgentRefusedError } from '../../errors/agent/agent-refused';
import { ValidationError } from '../../errors/common/validation-error';
import type { DomainError } from '../../errors/domain-error';
import type { AgentClientRepository } from '../../ports/agent/agent-client.repository';
import type { StagedAssetRepository, StagedAssetStore } from '../../ports/agent/staged-asset.repository';
import type { AgentFileChangeKind } from '../../ports/events/project-event-publisher';
import type { AgentAuthorizationAllowed } from '../../services/agent-authorizer';
import type { GitWriteGuard } from '../../services/git-write-guard';
import type { RequestContext } from '../../types/request-context';
import type { Result } from '../../types/result';
import { AgentRefusal } from '../../value-objects/agent/agent-refusal';
import { FilePath } from '../../value-objects/files/file-path';
import { isBinaryFormatPath } from '../../value-objects/files/project-file-kind';
import { hasReservedMetadataSegment } from '../../value-objects/files/repository-path';
import type { FileNodeId } from '../../value-objects/ids/file-node-id';
import type { PendingActionId } from '../../value-objects/ids/pending-action-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import { StagedAssetId } from '../../value-objects/ids/staged-asset-id';
import { recordAuditSuccess, recordAuthorizationDenial } from '../audit-recording';
import type { UploadAssetUseCase } from '../content/upload-asset';
import type { UploadValidation } from '../content/upload-validation';
import type { CreateFileUseCase } from '../file-tree/create-file';
import type { DeleteFileUseCase } from '../file-tree/delete-file';
import type { MoveFileUseCase } from '../file-tree/move-file';
import type { RenameFileUseCase } from '../file-tree/rename-file';
import { agentNameOf } from './agent-edit-support';
import { reportActivity, type AgentReadDependencies, type AgentReadRequest } from './agent-read-support';
import { agentAuditOrigin } from './agent-review-support';
import type { ConsumeAgentQuotaUseCase } from './consume-agent-quota';
import type { CreatePendingAction } from './create-pending-action';

/** The people's file operations an agent's request is handed to once it is allowed, so it does what theirs does. */
export interface AgentFileTreeOperations {
  /** Creates a text file. */
  readonly create: Pick<CreateFileUseCase, 'execute'>;
  /** Deletes a file. */
  readonly delete: Pick<DeleteFileUseCase, 'execute'>;
  /** Moves a file to another folder, rewriting references to it. */
  readonly move: Pick<MoveFileUseCase, 'execute'>;
  /** Renames a file, rewriting references to it. */
  readonly rename: Pick<RenameFileUseCase, 'execute'>;
  /** Uploads a binary file or replaces one's bytes, under the shared upload checks. */
  readonly uploads: Pick<UploadAssetUseCase, 'execute' | 'replaceContent'>;
}

/** The stores and services an agent's file writes touch. */
export interface AgentFileDependencies extends AgentReadDependencies {
  /** The agent's name, for the audit and the notice. */
  readonly clients: Pick<AgentClientRepository, 'findById'>;
  /** Counts each write that applied against the day. */
  readonly consumeQuota: Pick<ConsumeAgentQuotaUseCase, 'charge'>;
  /** Keeps a request a person must approve. */
  readonly createPendingAction: Pick<CreatePendingAction, 'execute'>;
  /** Keeps the write and git's own changes to the files apart. */
  readonly gitWriteGuard: Pick<GitWriteGuard, 'during'>;
  /** What a person's own request would run. */
  readonly fileTree: AgentFileTreeOperations;
  /** The one check every binary file passes, and the upload limit. */
  readonly validation: Pick<UploadValidation, 'check' | 'limitBytes'>;
  /** Binary files kept aside until a person decides. */
  readonly stagedAssets: Pick<StagedAssetRepository, 'save' | 'findById' | 'delete'>;
  /** Their bytes. */
  readonly stagedStore: StagedAssetStore;
}

/** Extensions of formats a browser runs as a page; an agent never creates one, not even as text. */
const ACTIVE_FORMAT_EXTENSIONS: ReadonlySet<string> = new Set(['html', 'htm', 'xhtml', 'xht', 'shtml', 'svg', 'svgz', 'xml', 'xsl', 'xslt']);

/** What became of an agent's file write that was not refused. */
export type AgentFileWriteResult<T> =
  | {
      /** It is in the project. */
      readonly kind: 'applied';
      /** What it made. */
      readonly value: T;
    }
  | {
      /** It waits for a person's approval; the project is as it was. */
      readonly kind: 'pending';
      /** What the person decides about. */
      readonly pendingActionId: PendingActionId;
    };

/** A project path an agent named, checked and in both forms. */
export interface AgentNamedPath {
  /** As agents write it: without a leading slash. */
  readonly relative: string;
  /** As the file tree keeps it. */
  readonly path: FilePath;
  /** Its folder, as the file tree keeps it; `/` for the top. */
  readonly folder: string;
  /** Its last segment. */
  readonly name: string;
}

/**
 * Reads a project path an agent named. Paths into git's or collab's own folders are refused like any
 * malformed one.
 *
 * @param raw - The path, with or without a leading slash.
 * @returns The path, or why it is not one.
 */
export function namedPath(raw: string): Result<AgentNamedPath, ValidationError> {
  const relative = raw.replace(/^\/+/, '');
  const invalid = { success: false as const, error: new ValidationError('The path does not name a file') };
  if (relative === '' || relative.endsWith('/') || hasReservedMetadataSegment(`/${relative}`)) return invalid;
  let path: FilePath;
  try {
    path = FilePath.create(`/${relative}`);
  } catch {
    return invalid;
  }
  const slash = relative.lastIndexOf('/');
  return {
    success: true,
    value: { relative, path, folder: slash === -1 ? '/' : `/${relative.slice(0, slash)}`, name: relative.slice(slash + 1) },
  };
}

/** Reads the extension of a path's name in lower case, empty when it has none. */
function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase();
}

/**
 * Tells whether a new name would make a browser run a file it did not run before, as a page or a drawing:
 * no check looked at its content for that.
 *
 * @param from - Its path now.
 * @param to - Its path afterwards.
 * @returns True for a move an agent may not make.
 */
export function becomesActiveFormat(from: string, to: string): boolean {
  const extension = extensionOf(to);
  return ACTIVE_FORMAT_EXTENSIONS.has(extension) && extension !== extensionOf(from);
}

/**
 * Tells whether an agent may create a text file at a path: not one of a binary format, which is uploaded
 * and checked as bytes, and not one a browser would run as a page.
 *
 * @param path - The project path.
 * @returns True for a path a text file may have.
 */
export function isTextFilePath(path: string): boolean {
  return !isBinaryFormatPath(path) && !ACTIVE_FORMAT_EXTENSIONS.has(extensionOf(path));
}

/**
 * Tells whether an agent may upload a file at a path: anything but a format a browser runs as a page,
 * except SVG, which the upload checks against its safe subset.
 *
 * @param path - The project path.
 * @returns True for a path an upload may have.
 */
export function isUploadPath(path: string): boolean {
  return isTextFilePath(path) || isBinaryFormatPath(path);
}

/**
 * Finds a node of the project by its path.
 *
 * @param dependencies - The file tree.
 * @param projectId - Where the request is made.
 * @param path - The path as the file tree keeps it.
 * @returns The node, or null.
 * @throws {Error} Only on a storage failure.
 */
export async function nodeAt(
  dependencies: Pick<AgentFileDependencies, 'fileNodes'>,
  projectId: ProjectId,
  path: string,
): Promise<FileNode | null> {
  const nodes = await dependencies.fileNodes.findByProjectId(projectId);
  return nodes.find((node) => node.path.value === path) ?? null;
}

/** One question to the authorizer about an agent's file write. */
export interface FileWriteQuestion {
  /** What the agent asks to do. */
  readonly capability: AgentCapability;
  /** The scope the request needs. */
  readonly scope: AgentScope;
  /** Every path it touches; empty when the file is missing, so the refusal reads the same. */
  readonly paths: readonly string[];
  /** A second scope the grant must hold as well, as a binary replacement needs both writing and deleting. */
  readonly alsoScope?: AgentScope;
}

/**
 * Asks whether the agent may make a file write. A scope the request needs besides the capability's is
 * judged after the authorizer and recorded as a refusal like the authorizer's own.
 *
 * @param dependencies - The authorizer and the audit log.
 * @param request - The grant and request origin.
 * @param projectId - The project named by the request.
 * @param question - What the agent asks to do, with which scope, on which paths.
 * @returns The allowed decision, or the refusal.
 * @throws {Error} Only on a storage failure.
 */
export async function authorizeFileWrite(
  dependencies: Pick<AgentFileDependencies, 'authorizer' | 'auditLog' | 'logger'>,
  request: AgentReadRequest,
  projectId: ProjectId,
  question: FileWriteQuestion,
): Promise<Result<AgentAuthorizationAllowed, AgentRefusedError>> {
  const decision = await dependencies.authorizer.evaluate(request.principal, projectId, question.capability, question.paths, {
    scope: question.scope,
    ...(request.context === undefined ? {} : { context: request.context }),
  });
  if (!decision.allowed) return { success: false, error: new AgentRefusedError(decision.refusal) };
  const { alsoScope } = question;
  if (alsoScope !== undefined && !decision.grant.hasScope(alsoScope)) {
    const { grant } = decision;
    await recordAuthorizationDenial(
      dependencies.auditLog,
      { actorId: grant.userId, projectId, resourceType: 'AgentGrant', resourceId: grant.id.value, reason: 'scope', context: request.context },
      dependencies.logger,
    );
    return { success: false, error: new AgentRefusedError(AgentRefusal.create('scope')) };
  }
  return { success: true, value: decision };
}

/** What an agent's write did, for its audit entry and the notice. */
export interface AgentFileWriteRecord {
  /** The audit action. */
  readonly action: string;
  /** The grant, as the last authorization read it. */
  readonly grant: AgentGrant;
  /** The project. */
  readonly projectId: ProjectId;
  /** The file written. */
  readonly fileNodeId: FileNodeId;
  /** What happened to it, for the people with it open. */
  readonly change: AgentFileChangeKind;
  /** Facts worth keeping, such as the paths. */
  readonly details: Record<string, unknown>;
  /** The approval it ran under, or null for a write the agent made itself. */
  readonly approval: { readonly actionId: PendingActionId; readonly approvedById: string } | null;
  /** The request origin. */
  readonly context?: RequestContext;
}

/**
 * Records an agent's file write, tells the project's people about it and counts the agent as active there.
 * Every write that landed ends here, the agent's own and the approved alike.
 *
 * @param dependencies - The audit log, the publisher and what reporting activity needs.
 * @param record - What was written, by whom, and under which approval.
 * @param file - The file as it is now, or null once it is gone.
 * @throws {Error} Only on a storage failure.
 */
export async function settleFileWrite(
  dependencies: Pick<AgentFileDependencies, 'clients' | 'auditLog' | 'events' | 'collaboration' | 'activityNews' | 'clock' | 'logger'>,
  record: AgentFileWriteRecord,
  file: FileNode | null,
): Promise<void> {
  const { grant, projectId, fileNodeId, approval } = record;
  const agentName = await agentNameOf(dependencies.clients, grant);
  await recordAuditSuccess(
    dependencies.auditLog,
    {
      actorId: grant.userId,
      projectId,
      action: record.action,
      resourceType: 'FileNode',
      resourceId: fileNodeId.value,
      metadata: {
        ...agentAuditOrigin(grant, agentName),
        ...record.details,
        ...(approval === null ? {} : { pendingActionId: approval.actionId.value, approvedById: approval.approvedById }),
      },
      context: record.context,
    },
    dependencies.logger,
  );
  dependencies.events.publish(projectId, {
    type: 'agent-file-changed',
    change: record.change,
    fileNodeId: fileNodeId.value,
    grantId: grant.id.value,
    approved: approval !== null,
  });
  await reportActivity(dependencies, grant, projectId, file);
}

/**
 * Keeps a request for a person's approval. It is not counted against the agent's day now: the day counts
 * applied writes, so the approval counts it once it applies.
 *
 * @param dependencies - The pending actions and the agent's name.
 * @param request - The request origin.
 * @param allowed - The decision that said approval is needed.
 * @param action - What is kept: its kind, how it runs and what it does in words.
 * @param action.projectId - Where the action would run.
 * @param action.kind - The kind of action.
 * @param action.payload - How it runs once approved.
 * @param action.effects - What it does, for the person deciding.
 * @returns The action's id, or a refusal when too much waits.
 * @throws {Error} Only on a storage failure.
 */
export async function keepForApproval(
  dependencies: Pick<AgentFileDependencies, 'createPendingAction' | 'clients'>,
  request: AgentReadRequest,
  allowed: AgentAuthorizationAllowed,
  action: Pick<Parameters<CreatePendingAction['execute']>[0], 'projectId' | 'kind' | 'payload' | 'effects'>,
): Promise<Result<Extract<AgentFileWriteResult<never>, { readonly kind: 'pending' }>, AgentRefusedError>> {
  const { grant } = allowed;
  const context = request.context === undefined ? {} : { context: request.context };
  const kept = await dependencies.createPendingAction.execute({
    grant,
    agentName: await agentNameOf(dependencies.clients, grant),
    requestedById: null,
    ...action,
    ...context,
  });
  if (!kept.success) return kept;
  return { success: true, value: { kind: 'pending', pendingActionId: kept.value.id } };
}

/** Keeps a write for a person's approval, given the decision that said approval is needed. */
export type HoldForApproval = (allowed: AgentAuthorizationAllowed) => Promise<Result<AgentFileWriteResult<never>, DomainError>>;

/**
 * Charges a write to the day, asks about the agent once more right before it, and runs it. When the second
 * answer requires approval, which the first did not, the write is held for a person instead and its charge
 * is given back, so no write skips an approval that became required in between. A write that is refused,
 * held or fails gives its charge back.
 *
 * @param dependencies - The quota and the authorizer.
 * @param request - The grant and request origin.
 * @param projectId - Where the request is made.
 * @param question - The same question as the first authorization.
 * @param charged - The grant as the first authorization read it.
 * @param hold - Keeps the write for approval.
 * @param write - The write, given the grant as the second authorization read it.
 * @returns What the write returned, or that it is held; a refusal, also when the quota is used up.
 * @throws {Error} Only on a storage failure.
 */
export async function chargedWrite<T>(
  dependencies: Pick<AgentFileDependencies, 'consumeQuota' | 'authorizer' | 'auditLog' | 'logger'>,
  request: AgentReadRequest,
  projectId: ProjectId,
  question: FileWriteQuestion,
  charged: AgentGrant,
  hold: HoldForApproval,
  write: (allowed: AgentAuthorizationAllowed) => Promise<Result<AgentFileWriteResult<T>, DomainError>>,
): Promise<Result<AgentFileWriteResult<T>, DomainError>> {
  const command = { grant: charged, ...(request.context === undefined ? {} : { context: request.context }) };
  const outcome = await dependencies.consumeQuota.charge(
    command,
    async (): Promise<Result<AgentFileWriteResult<T>, DomainError>> => {
      // Nothing is awaited between this answer and the write: access that ended until now stops it.
      const again = await authorizeFileWrite(dependencies, request, projectId, question);
      if (!again.success) return again;
      if (again.value.needsApproval) return hold(again.value);
      return write(again.value);
    },
    (written) => written.success && written.value.kind === 'applied',
  );
  return outcome.success ? outcome.value : outcome;
}

/**
 * Runs an allowed write the agent makes itself, or holds it for a person when approval is needed: inside
 * git's guard, it goes through {@link chargedWrite}, so approval is asked about again right before it.
 *
 * @param dependencies - The guard, the quota and the authorizer.
 * @param request - The grant and request origin.
 * @param projectId - Where the request is made.
 * @param question - The same question as the first authorization.
 * @param allowed - The first authorization's answer.
 * @param hold - Keeps the write for approval.
 * @param write - The write, given the grant as the second authorization read it.
 * @returns What the write returned, or that it is held; a refusal, also when the quota is used up; or that git holds the project.
 * @throws {Error} Only on a storage failure.
 */
export async function writeGuarded<T>(
  dependencies: Pick<AgentFileDependencies, 'gitWriteGuard' | 'consumeQuota' | 'authorizer' | 'auditLog' | 'logger'>,
  request: AgentReadRequest,
  projectId: ProjectId,
  question: FileWriteQuestion,
  allowed: AgentAuthorizationAllowed,
  hold: HoldForApproval,
  write: (allowed: AgentAuthorizationAllowed) => Promise<Result<AgentFileWriteResult<T>, DomainError>>,
): Promise<Result<AgentFileWriteResult<T>, DomainError>> {
  if (allowed.needsApproval) return hold(allowed);
  const guarded = await dependencies.gitWriteGuard.during(projectId, () =>
    chargedWrite(dependencies, request, projectId, question, allowed.grant, hold, write),
  );
  return guarded.success ? guarded.value : guarded;
}

/**
 * Keeps checked bytes aside for a day, outside every project, for a suggestion or an action that waits.
 *
 * @param dependencies - The staged files, their bytes and the clock.
 * @param owner - The project and grant they are kept for.
 * @param owner.projectId - Where the bytes were sent for.
 * @param owner.grantId - The grant of the agent.
 * @param mediaType - The type they passed the upload checks as.
 * @param bytes - The whole file.
 * @returns The record.
 * @throws {Error} Only on a storage failure; nothing is left behind then.
 */
export async function stageBytes(
  dependencies: Pick<AgentFileDependencies, 'stagedAssets' | 'stagedStore' | 'clock'>,
  owner: Pick<StagedAsset, 'projectId' | 'grantId'>,
  mediaType: string,
  bytes: Buffer,
): Promise<StagedAsset> {
  const id = StagedAssetId.create(randomUUID());
  const storageKey = randomUUID();
  const now = dependencies.clock.now();
  const staged = StagedAsset.create({
    id,
    projectId: owner.projectId,
    grantId: owner.grantId,
    mimeType: mediaType,
    sizeBytes: bytes.length,
    sha256: sha256Of(bytes),
    storageKey,
    expiresAt: new Date(now.getTime() + STAGED_ASSET_LIFETIME_MS),
    createdAt: now,
  });
  await dependencies.stagedStore.put(storageKey, bytes);
  try {
    await dependencies.stagedAssets.save(staged);
  } catch (error) {
    await dependencies.stagedStore.remove(storageKey);
    throw error;
  }
  return staged;
}

/**
 * Computes the digest binary versions are named by.
 *
 * @param bytes - The whole file.
 * @returns Lowercase hex.
 */
export function sha256Of(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}
