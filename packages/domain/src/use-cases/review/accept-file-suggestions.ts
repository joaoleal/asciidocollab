import type { ReviewComment } from '../../entities/review-comment';
import type { StagedAssetRepository, StagedAssetStore } from '../../ports/agent/staged-asset.repository';
import type { AssetRepository } from '../../ports/file-tree/asset.repository';
import type { FileNodeRepository } from '../../ports/file-tree/file-node.repository';
import type { ProjectFileStore } from '../../ports/storage/project-file-store';
import type { RequestContext } from '../../types/request-context';
import { MimeType } from '../../value-objects/files/mime-type';
import { isAsciiDocumentFileName } from '../../value-objects/files/asciidoc-file-name';
import type { FileNodeId } from '../../value-objects/ids/file-node-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { ReviewCommentId } from '../../value-objects/ids/review-comment-id';
import { StagedAssetId } from '../../value-objects/ids/staged-asset-id';
import type { UserId } from '../../value-objects/ids/user-id';
import { currentDigest } from '../agent/agent-binary-writes';
import { isTextFilePath, isUploadPath, namedPath, nodeAt, type AgentFileTreeOperations, type AgentNamedPath } from '../agent/agent-file-support';
import { agentPath, projectFile } from '../agent/agent-read-support';
import { discardStagedAsset } from '../sweeps/sweep-staged-assets';

/** What accepting a suggestion about a whole file touches. */
export interface FileSuggestionDependencies {
  /** The file tree, where a new file's folder and a replaced file are found. */
  readonly fileNodes: Pick<FileNodeRepository, 'findById' | 'findByProjectId'>;
  /** Binary files' stored digest, compared with the one the agent read. */
  readonly assets: Pick<AssetRepository, 'findById' | 'recordSha256'>;
  /** Stored bytes, for a digest not computed yet. */
  readonly fileStore: Pick<ProjectFileStore, 'read'>;
  /** The people's creation and upload, which check and write the file as theirs would. */
  readonly fileTree: Pick<AgentFileTreeOperations, 'create' | 'uploads'>;
  /** The binary files agents staged for their suggestions. */
  readonly stagedAssets: Pick<StagedAssetRepository, 'findById' | 'delete'>;
  /** Their bytes. */
  readonly stagedStore: StagedAssetStore;
}

/** A suggested file that is in the project now. */
export interface AcceptedFileSuggestion {
  /** The suggestion, which is gone. */
  readonly id: ReviewCommentId;
  /** The file created or replaced. */
  readonly fileNodeId: FileNodeId;
  /** Its project path, without a leading slash. */
  readonly path: string;
}

/** Who accepts a suggested file, where, and from where. */
export interface FileAcceptance {
  /** The person, who becomes the file's author. */
  readonly actorId: UserId;
  /** The project. */
  readonly projectId: ProjectId;
  /** The request origin. */
  readonly context?: RequestContext;
}

/** Finds the folder a suggested path goes into, while the path itself is still free. */
async function freeFolder(dependencies: FileSuggestionDependencies, projectId: ProjectId, named: AgentNamedPath): Promise<FileNodeId | null> {
  const folder = await nodeAt(dependencies, projectId, named.folder);
  if (folder?.type.value !== 'folder') return null;
  return (await nodeAt(dependencies, projectId, named.path.value)) === null ? folder.id : null;
}

/** Reads the staged bytes a binary suggestion brings, or null once they are gone. */
async function stagedBytes(
  dependencies: FileSuggestionDependencies,
  projectId: ProjectId,
  assetId: string | null,
): Promise<{ readonly id: StagedAssetId; readonly mediaType: MimeType; readonly bytes: Buffer } | null> {
  if (assetId === null) return null;
  const id = StagedAssetId.create(assetId);
  const staged = await dependencies.stagedAssets.findById(projectId, id);
  const bytes = staged === null ? null : await dependencies.stagedStore.read(staged.storageKey);
  return staged === null || bytes === null ? null : { id, mediaType: MimeType.create(staged.mimeType), bytes };
}

/** Creates the text file a suggestion brings. */
async function createText(dependencies: FileSuggestionDependencies, acceptance: FileAcceptance, suggestion: ReviewComment): Promise<AcceptedFileSuggestion | null> {
  const { targetPath, text } = suggestion.suggestion ?? {};
  const named = namedPath(targetPath ?? '');
  if (!named.success || text === null || text === undefined || !isTextFilePath(named.value.relative)) return null;
  const folder = await freeFolder(dependencies, acceptance.projectId, named.value);
  if (folder === null) return null;
  const mimeType = MimeType.create(isAsciiDocumentFileName(named.value.name) ? 'text/asciidoc' : 'text/plain');
  const { actorId, projectId, context } = acceptance;
  const created = await dependencies.fileTree.create.execute(actorId, projectId, folder, named.value.name, mimeType, Buffer.from(text, 'utf8'), context);
  return created.success ? { id: suggestion.id, fileNodeId: created.value.fileNodeId, path: named.value.relative } : null;
}

/** Uploads the binary file a suggestion brings; the upload checks the staged bytes once more. */
async function addBinary(dependencies: FileSuggestionDependencies, acceptance: FileAcceptance, suggestion: ReviewComment): Promise<AcceptedFileSuggestion | null> {
  const { targetPath = null, assetId = null } = suggestion.suggestion ?? {};
  const named = namedPath(targetPath ?? '');
  if (!named.success || !isUploadPath(named.value.relative)) return null;
  const { actorId, projectId, context } = acceptance;
  const folder = await freeFolder(dependencies, projectId, named.value);
  const staged = folder === null ? null : await stagedBytes(dependencies, projectId, assetId);
  if (folder === null || staged === null) return null;
  const uploaded = await dependencies.fileTree.uploads.execute(actorId, projectId, folder, named.value.name, staged.mediaType, staged.bytes, context);
  if (!uploaded.success) return null;
  await discardStagedAsset({ assets: dependencies.stagedAssets, store: dependencies.stagedStore }, staged.id);
  return { id: suggestion.id, fileNodeId: uploaded.value.fileNodeId, path: named.value.relative };
}

/** Puts the staged bytes in place of a binary file's, when they are still those the agent read. */
async function replaceBinary(dependencies: FileSuggestionDependencies, acceptance: FileAcceptance, suggestion: ReviewComment): Promise<AcceptedFileSuggestion | null> {
  const { targetFileNodeId = null, assetId = null, baseAssetSha256 = null } = suggestion.suggestion ?? {};
  const { actorId, projectId, context } = acceptance;
  const file = targetFileNodeId === null ? null : await projectFile(dependencies, projectId, targetFileNodeId);
  if (file === null || baseAssetSha256 === null || (await currentDigest(dependencies, file)) !== baseAssetSha256) return null;
  const staged = await stagedBytes(dependencies, projectId, assetId);
  if (staged === null) return null;
  const replaced = await dependencies.fileTree.uploads.replaceContent(actorId, projectId, file.id, staged.mediaType, staged.bytes, baseAssetSha256, context);
  if (!replaced.success) return null;
  await discardStagedAsset({ assets: dependencies.stagedAssets, store: dependencies.stagedStore }, staged.id);
  return { id: suggestion.id, fileNodeId: file.id, path: agentPath(file) };
}

/**
 * Puts a claimed suggestion about a whole file into the project for the person who accepts it: a new text
 * file through the people's creation, a binary one through their upload, which checks the staged bytes as
 * it checks every upload. Nothing is written when the path is taken by now, its folder is gone, the staged
 * bytes are gone or refused, or a replaced file's bytes are no longer those the agent read. The caller holds
 * the git write guard.
 *
 * @param dependencies - The file tree, the people's file operations and the staged files.
 * @param acceptance - Who accepts, in which project, from where.
 * @param suggestion - The claimed suggestion.
 * @returns The file written, or null when the suggestion no longer fits.
 * @throws {Error} Only on a storage failure.
 */
export async function acceptFileSuggestion(
  dependencies: FileSuggestionDependencies,
  acceptance: FileAcceptance,
  suggestion: ReviewComment,
): Promise<AcceptedFileSuggestion | null> {
  const operation = suggestion.suggestion?.operation;
  if (operation === 'CREATE_FILE') return createText(dependencies, acceptance, suggestion);
  if (operation === 'ADD_BINARY') return addBinary(dependencies, acceptance, suggestion);
  if (operation === 'REPLACE_BINARY') return replaceBinary(dependencies, acceptance, suggestion);
  return null;
}

/**
 * Tells a suggestion about a whole file apart from a change of text.
 *
 * @param suggestion - What is listed for a decision.
 * @returns True when it creates or replaces a whole file.
 */
export function isFileSuggestion(suggestion: Pick<ReviewComment, 'suggestion'>): boolean {
  const operation = suggestion.suggestion?.operation;
  return operation === 'CREATE_FILE' || operation === 'ADD_BINARY' || operation === 'REPLACE_BINARY';
}
