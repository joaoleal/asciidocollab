import { AUDIT_AGENT_ASSET_STAGED, AUDIT_AGENT_FILE_REPLACED, AUDIT_AGENT_FILE_UPLOADED } from '../../audit-actions';
import type { StagedAsset } from '../../entities/agent/staged-asset';
import type { FileNode } from '../../entities/file-node';
import type { AssetRepository } from '../../ports/file-tree/asset.repository';
import type { ProjectFileStore } from '../../ports/storage/project-file-store';
import { ValidationError } from '../../errors/common/validation-error';
import { BaseVersionRequiredError } from '../../errors/content/base-version-required';
import { BinaryVersionMismatchError } from '../../errors/content/binary-version-mismatch';
import { UnsupportedMediaTypeError } from '../../errors/content/unsupported-media-type';
import { UploadTooLargeError } from '../../errors/content/upload-too-large';
import { FileConflictError } from '../../errors/file-tree/file-conflict';
import type { DomainError } from '../../errors/domain-error';
import type { AgentAuthorizationAllowed } from '../../services/agent-authorizer';
import type { Result } from '../../types/result';
import { MimeType } from '../../value-objects/files/mime-type';
import { DOCUMENT_MEDIA_TYPES, projectFileKind } from '../../value-objects/files/project-file-kind';
import type { FileNodeId } from '../../value-objects/ids/file-node-id';
import type { PendingActionId } from '../../value-objects/ids/pending-action-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import { recordAuditSuccess } from '../audit-recording';
import { mediaTypeEssence } from '../content/upload-validation';
import { discardStagedAsset } from '../sweeps/sweep-staged-assets';
import { agentNameOf } from './agent-edit-support';
import {
  authorizeFileWrite,
  isUploadPath,
  keepForApproval,
  namedPath,
  nodeAt,
  settleFileWrite,
  sha256Of,
  stageBytes,
  writeGuarded,
  type AgentFileDependencies,
  type AgentFileWriteResult,
  type AgentNamedPath,
  type FileWriteQuestion,
  type HoldForApproval,
} from './agent-file-support';
import { createPayload, replacePayload } from './agent-file-payload';
import { agentPath, notFound, projectFile, readLiveText, reportActivity, type AgentReadRequest } from './agent-read-support';
import { agentAuditOrigin } from './agent-review-support';

/** The prefix of a binary file's version. */
const SHA256_VERSION = 'sha256:';

/** Leaves the request origin out when there is none. */
function contextOf(request: AgentReadRequest): Pick<AgentReadRequest, 'context'> {
  return request.context === undefined ? {} : { context: request.context };
}

/**
 * Reads the type a file was declared as, refusing one that is no media type at all.
 *
 * @param declared - The declared type, perhaps with parameters.
 * @returns The type, or the refusal an unknown type gets.
 */
function declaredType(declared: string): Result<MimeType, UnsupportedMediaTypeError> {
  const essence = mediaTypeEssence(declared);
  if (!/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(essence)) {
    return { success: false, error: new UnsupportedMediaTypeError([`MIME type '${essence}' is not permitted`]) };
  }
  return { success: true, value: MimeType.create(essence) };
}

/**
 * Checks bytes the way the people's upload would keep them: text that becomes an editable document for
 * its size and for a declared type a document may have (a page type such as `text/xml` holding XHTML is
 * refused, not quietly renamed), anything else with every upload check.
 *
 * @param dependencies - The shared upload checks.
 * @param path - Where the file goes, which decides whether it is text.
 * @param mediaType - The declared type.
 * @param bytes - The whole file.
 * @returns Success, or why the file is refused.
 * @throws {Error} Only on a storage failure.
 */
export async function checkUpload(
  dependencies: Pick<AgentFileDependencies, 'validation'>,
  path: string,
  mediaType: MimeType,
  bytes: Buffer,
): Promise<Result<void, UnsupportedMediaTypeError | UploadTooLargeError>> {
  if (projectFileKind(path, bytes) === 'document') {
    const limit = await dependencies.validation.limitBytes();
    if (bytes.length > limit) return { success: false, error: new UploadTooLargeError(limit) };
    const essence = mediaTypeEssence(mediaType.value);
    if (!DOCUMENT_MEDIA_TYPES.has(essence)) {
      return { success: false, error: new UnsupportedMediaTypeError([`A text file is uploaded as ${[...DOCUMENT_MEDIA_TYPES].join(', ')}, not '${essence}'`]) };
    }
    return { success: true, value: undefined };
  }
  return dependencies.validation.check(mediaType.value, bytes, path);
}

/**
 * Refuses a file over the upload limit before anything looks into it.
 *
 * @param dependencies - The shared upload checks.
 * @param bytes - The whole file.
 * @returns The refusal, or null.
 * @throws {Error} Only on a storage failure.
 */
async function overLimit(dependencies: Pick<AgentFileDependencies, 'validation'>, bytes: Buffer): Promise<UploadTooLargeError | null> {
  const limit = await dependencies.validation.limitBytes();
  return bytes.length > limit ? new UploadTooLargeError(limit) : null;
}

/**
 * Keeps bytes aside and a request for approval that runs from them; the bytes go again when the request
 * is refused.
 *
 * @param dependencies - The staged files, the quota and the pending actions.
 * @param request - The grant and request origin.
 * @param allowed - The decision that said approval is needed.
 * @param staging - The project, the bytes, and how to describe the action once they are kept.
 * @param staging.projectId - Where the bytes were sent for.
 * @param staging.mediaType - The type the bytes passed the checks as.
 * @param staging.bytes - The whole file.
 * @param staging.action - Builds the action from the staged file.
 * @returns The action's id, or a refusal.
 * @throws {Error} Only on a storage failure.
 */
async function stageForApproval(
  dependencies: AgentFileDependencies,
  request: AgentReadRequest,
  allowed: AgentAuthorizationAllowed,
  staging: {
    readonly projectId: ProjectId;
    readonly mediaType: string;
    readonly bytes: Buffer;
    readonly action: (staged: StagedAsset) => Parameters<typeof keepForApproval>[3];
  },
): Promise<Result<AgentFileWriteResult<never>, DomainError>> {
  const staged = await stageBytes(dependencies, { projectId: staging.projectId, grantId: allowed.grant.id }, staging.mediaType, staging.bytes);
  const kept = await keepForApproval(dependencies, request, allowed, staging.action(staged));
  if (!kept.success) await discardStagedAsset({ assets: dependencies.stagedAssets, store: dependencies.stagedStore }, staged.id);
  return kept;
}

/** A file an agent uploads. */
export interface AgentUploadInput {
  /** The project named by the request. */
  readonly projectId: ProjectId;
  /** Where it goes, inside the grant's paths. */
  readonly path: string;
  /** The type it is declared as. */
  readonly mediaType: string;
  /** The whole file. */
  readonly bytes: Buffer;
}

/** A file an agent uploaded or replaced. */
export interface WrittenBinary {
  /** The file. */
  readonly fileNodeId: FileNodeId;
  /** Its project path, without a leading slash. */
  readonly path: string;
  /** Lowercase hex digest of the bytes now stored: its version. */
  readonly sha256: string;
}

/** Uploads a file for an agent. */
export class AgentUploadAsset {
  /**
   * @param dependencies - The stores and services the write touches.
   */
  constructor(private readonly dependencies: AgentFileDependencies) {}

  /**
   * Uploads the file, or keeps it aside for approval.
   *
   * @param request - The grant and request origin.
   * @param input - The path, the declared type and the bytes.
   * @returns What was done, or why not.
   * @throws {Error} Only on a storage failure.
   */
  async execute(request: AgentReadRequest, input: AgentUploadInput): Promise<Result<AgentFileWriteResult<WrittenBinary>, DomainError>> {
    const { projectId, bytes } = input;
    const named = namedPath(input.path);
    if (!named.success) return named;
    const question: FileWriteQuestion = { capability: 'create', scope: 'files:create', paths: [named.value.relative] };
    const allowed = await authorizeFileWrite(this.dependencies, request, projectId, question);
    if (!allowed.success) return allowed;
    if (!isUploadPath(named.value.relative)) return { success: false, error: new ValidationError('A file a browser runs as a page is not uploaded') };
    const tooLarge = await overLimit(this.dependencies, bytes);
    if (tooLarge !== null) return { success: false, error: tooLarge };
    const mediaType = declaredType(input.mediaType);
    if (!mediaType.success) return mediaType;
    const checked = await checkUpload(this.dependencies, named.value.relative, mediaType.value, bytes);
    if (!checked.success) return checked;
    const folder = await nodeAt(this.dependencies, projectId, named.value.folder);
    if (folder?.type.value !== 'folder') return notFound();
    const taken = await nodeAt(this.dependencies, projectId, named.value.path.value);
    if (taken !== null) return { success: false, error: new FileConflictError('A file already exists at that path', taken.id.value) };
    const { relative } = named.value;
    const hold: HoldForApproval = (decision) =>
      stageForApproval(this.dependencies, request, decision, {
        projectId,
        mediaType: mediaType.value.value,
        bytes,
        action: (staged) => ({
          projectId,
          kind: 'DIRECT_WRITE',
          payload: createPayload({ form: 'upload', path: relative, stagedAssetId: staged.id }),
          effects: [`Uploads ${relative} (${mediaType.value.value}, ${bytes.length} bytes)`],
        }),
      });
    return writeGuarded(this.dependencies, request, projectId, question, allowed.value, hold, (again) =>
      uploadFile(this.dependencies, { ...input, mediaType: mediaType.value, named: named.value, folder, grant: again.grant, approval: null, ...contextOf(request) }),
    );
  }
}

/** A binary file an agent sends for a suggestion. */
export interface StageAgentAssetInput {
  /** The project named by the request. */
  readonly projectId: ProjectId;
  /** The type it is declared as. */
  readonly mediaType: string;
  /** The whole file. */
  readonly bytes: Buffer;
}

/** Keeps a binary file aside for an agent's suggestion. */
export class StageAgentAsset {
  /**
   * @param dependencies - The stores and services staging touches.
   */
  constructor(private readonly dependencies: AgentFileDependencies) {}

  /**
   * Checks the file and keeps it aside.
   *
   * @param request - The grant and request origin.
   * @param input - The declared type and the bytes.
   * @returns The staged file, or why not.
   * @throws {Error} Only on a storage failure.
   */
  async execute(request: AgentReadRequest, input: StageAgentAssetInput): Promise<Result<StagedAsset, DomainError>> {
    const { projectId, bytes } = input;
    const question: FileWriteQuestion = { capability: 'review.write', scope: 'review:write', paths: [] };
    const allowed = await authorizeFileWrite(this.dependencies, request, projectId, question);
    if (!allowed.success) return allowed;
    const mediaType = declaredType(input.mediaType);
    if (!mediaType.success) return mediaType;
    const checked = await this.dependencies.validation.check(mediaType.value.value, bytes, null);
    if (!checked.success) return checked;
    const { grant } = allowed.value;
    // Every staged file takes disk for a day, so each counts against the day like a change.
    const charged = await this.dependencies.consumeQuota.charge(
      { grant, ...contextOf(request) },
      () => stageBytes(this.dependencies, { projectId, grantId: grant.id }, mediaType.value.value, bytes),
      () => true,
    );
    if (!charged.success) return charged;
    const staged = charged.value;
    await recordAuditSuccess(
      this.dependencies.auditLog,
      {
        actorId: grant.userId,
        projectId,
        action: AUDIT_AGENT_ASSET_STAGED,
        resourceType: 'StagedAsset',
        resourceId: staged.id.value,
        metadata: { ...agentAuditOrigin(grant, await agentNameOf(this.dependencies.clients, grant)), mediaType: staged.mimeType, size: staged.sizeBytes },
        context: request.context,
      },
      this.dependencies.logger,
    );
    await reportActivity(this.dependencies, grant, projectId, null);
    return { success: true, value: staged };
  }
}

/** New bytes for a binary file. */
export interface ReplaceAgentBinaryInput {
  /** The project named by the request. */
  readonly projectId: ProjectId;
  /** The file. */
  readonly fileNodeId: FileNodeId;
  /** The version the agent read, as `sha256:<hex>`, or null when the request names none. */
  readonly ifMatch: string | null;
  /** The type the new bytes are declared as. */
  readonly mediaType: string;
  /** The whole new file. */
  readonly bytes: Buffer;
}

/** Replaces a binary file's bytes for an agent. */
export class ReplaceAgentBinary {
  /**
   * @param dependencies - The stores and services the write touches.
   */
  constructor(private readonly dependencies: AgentFileDependencies) {}

  /**
   * Replaces the bytes, or keeps the new ones aside for approval.
   *
   * @param request - The grant and request origin.
   * @param input - The file, the version read and the new bytes.
   * @returns What was done, or why not.
   * @throws {Error} Only on a storage failure.
   */
  async execute(request: AgentReadRequest, input: ReplaceAgentBinaryInput): Promise<Result<AgentFileWriteResult<WrittenBinary>, DomainError>> {
    const { projectId, bytes } = input;
    const file = await projectFile(this.dependencies, projectId, input.fileNodeId);
    // Replacing bytes loses the old ones as a delete does, so it follows the project's choice for deletes.
    const question: FileWriteQuestion = {
      capability: 'delete_move',
      scope: 'files:delete',
      alsoScope: 'files:write',
      paths: file === null ? [] : [agentPath(file)],
    };
    const allowed = await authorizeFileWrite(this.dependencies, request, projectId, question);
    if (!allowed.success) return allowed;
    if (file === null) return notFound();
    if ((await this.dependencies.assets.findById(file.id)) === null) {
      return { success: false, error: new ValidationError('A text file is changed with edits, not replaced') };
    }
    if (input.ifMatch === null) return { success: false, error: new BaseVersionRequiredError() };
    const current = await currentDigest(this.dependencies, file);
    if (current === null) return notFound();
    if (input.ifMatch !== `${SHA256_VERSION}${current}`) return { success: false, error: new BinaryVersionMismatchError(`${SHA256_VERSION}${current}`) };
    const tooLarge = await overLimit(this.dependencies, bytes);
    if (tooLarge !== null) return { success: false, error: tooLarge };
    const mediaType = declaredType(input.mediaType);
    if (!mediaType.success) return mediaType;
    const checked = await this.dependencies.validation.check(mediaType.value.value, bytes, agentPath(file));
    if (!checked.success) return checked;
    const path = agentPath(file);
    const hold: HoldForApproval = (decision) =>
      stageForApproval(this.dependencies, request, decision, {
        projectId,
        mediaType: mediaType.value.value,
        bytes,
        action: (staged) => ({
          projectId,
          kind: 'BINARY_REPLACE',
          payload: replacePayload({ fileNodeId: file.id, path, stagedAssetId: staged.id, baseSha256: current }),
          effects: [`Replaces ${path} with new ${mediaType.value.value} bytes (${bytes.length} bytes)`],
        }),
      });
    return writeGuarded(this.dependencies, request, projectId, question, allowed.value, hold, (again) =>
      replaceFile(this.dependencies, { file, baseSha256: current, mediaType: mediaType.value, bytes, grant: again.grant, approval: null, ...contextOf(request) }),
    );
  }
}

/** Who a binary write is made for, and under which approval. */
export interface BinaryWriteOrigin {
  /** The grant, as the last authorization read it; its user acts. */
  readonly grant: AgentAuthorizationAllowed['grant'];
  /** The approval it runs under, or null for a write the agent made itself. */
  readonly approval: { readonly actionId: PendingActionId; readonly approvedById: string } | null;
  /** The request origin. */
  readonly context?: AgentReadRequest['context'];
}

/** A checked upload ready to be handed to the people's upload. */
export interface UploadWrite extends BinaryWriteOrigin {
  /** The project. */
  readonly projectId: ProjectId;
  /** Where it goes. */
  readonly named: AgentNamedPath;
  /** The folder it goes into. */
  readonly folder: FileNode;
  /** Its type. */
  readonly mediaType: MimeType;
  /** The whole file. */
  readonly bytes: Buffer;
}

/**
 * Hands a checked upload to the people's upload, which checks it once more, and settles it.
 *
 * @param dependencies - The people's upload and what settling touches.
 * @param write - The file, where it goes and who acts.
 * @returns The file written, or why not.
 * @throws {Error} Only on a storage failure.
 */
export async function uploadFile(dependencies: AgentFileDependencies, write: UploadWrite): Promise<Result<AgentFileWriteResult<WrittenBinary>, DomainError>> {
  const { grant, projectId, named, folder, mediaType, bytes } = write;
  const uploaded = await dependencies.fileTree.uploads.execute(grant.userId, projectId, folder.id, named.name, mediaType, bytes, write.context);
  if (!uploaded.success) return uploaded;
  const { fileNodeId } = uploaded.value;
  const record = {
    action: AUDIT_AGENT_FILE_UPLOADED,
    grant,
    projectId,
    fileNodeId,
    change: 'created' as const,
    details: { path: named.relative, mediaType: mediaType.value, size: bytes.length },
    approval: write.approval,
    ...(write.context === undefined ? {} : { context: write.context }),
  };
  await settleFileWrite(dependencies, record, await dependencies.fileNodes.findById(fileNodeId));
  return { success: true, value: { kind: 'applied', value: { fileNodeId, path: named.relative, sha256: sha256Of(bytes) } } };
}

/** Checked bytes ready to replace a binary file's. */
export interface ReplaceWrite extends BinaryWriteOrigin {
  /** The file. */
  readonly file: FileNode;
  /** The digest the bytes must still have. */
  readonly baseSha256: string;
  /** The new bytes' type. */
  readonly mediaType: MimeType;
  /** The whole new file. */
  readonly bytes: Buffer;
}

/**
 * Reads a binary file's digest, computing and keeping it when none is stored yet.
 *
 * @param dependencies - The asset records and the stored bytes.
 * @param file - The binary file.
 * @returns The digest, or null when the file has no stored bytes.
 * @throws {Error} Only on a storage failure.
 */
export async function currentDigest(
  dependencies: { readonly assets: Pick<AssetRepository, 'findById' | 'recordSha256'>; readonly fileStore: Pick<ProjectFileStore, 'read'> },
  file: FileNode,
): Promise<string | null> {
  const asset = await dependencies.assets.findById(file.id);
  if (asset === null) return null;
  if (asset.sha256 !== null) return asset.sha256;
  const stored = await dependencies.fileStore.read(file.projectId, file.path);
  if (stored === null) return null;
  const sha256 = sha256Of(stored);
  await dependencies.assets.recordSha256(asset, sha256);
  return sha256;
}

/**
 * Reads the digest of what a file holds now: the live text of a text file, unsaved edits included, or a
 * binary file's stored bytes.
 *
 * @param dependencies - The documents, the live text, the asset records and the stored bytes.
 * @param file - What to read, text or binary.
 * @returns The digest, null when nothing is stored for the file, or unavailable when the live text cannot be read.
 * @throws {Error} Only on a storage failure.
 */
export async function contentDigest(
  dependencies: Pick<AgentFileDependencies, 'documents' | 'collaboration' | 'assets' | 'fileStore'>,
  file: FileNode,
): Promise<Result<string | null, DomainError>> {
  const document = await dependencies.documents.findByFileNodeId(file.id);
  if (document === null) return { success: true, value: await currentDigest(dependencies, file) };
  const live = await readLiveText(dependencies, file.projectId, document);
  return live.success ? { success: true, value: sha256Of(Buffer.from(live.value.text, 'utf8')) } : live;
}

/**
 * Replaces a binary file's bytes through the people's replacement, when they are still those the agent
 * read, and settles it.
 *
 * @param dependencies - The people's replacement and what settling touches.
 * @param write - The file, the digest it must still have, the new bytes and who acts.
 * @returns The file written; that it changed since; or why not.
 * @throws {Error} Only on a storage failure.
 */
export async function replaceFile(dependencies: AgentFileDependencies, write: ReplaceWrite): Promise<Result<AgentFileWriteResult<WrittenBinary>, DomainError>> {
  const { grant, file, mediaType, bytes } = write;
  const current = await currentDigest(dependencies, file);
  if (current === null) return notFound();
  if (current !== write.baseSha256) return { success: false, error: new BinaryVersionMismatchError(`${SHA256_VERSION}${current}`) };
  const replaced = await dependencies.fileTree.uploads.replaceContent(grant.userId, file.projectId, file.id, mediaType, bytes, current, write.context);
  if (!replaced.success) return replaced;
  const path = agentPath(file);
  const record = {
    action: AUDIT_AGENT_FILE_REPLACED,
    grant,
    projectId: file.projectId,
    fileNodeId: file.id,
    change: 'replaced' as const,
    details: { path, mediaType: mediaType.value, size: bytes.length },
    approval: write.approval,
    ...(write.context === undefined ? {} : { context: write.context }),
  };
  await settleFileWrite(dependencies, record, file);
  return { success: true, value: { kind: 'applied', value: { fileNodeId: file.id, path, sha256: sha256Of(bytes) } } };
}
