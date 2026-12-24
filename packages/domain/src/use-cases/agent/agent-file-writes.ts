import { AUDIT_AGENT_FILE_CREATED, AUDIT_AGENT_FILE_DELETED, AUDIT_AGENT_FILE_MOVED } from '../../audit-actions';
import type { FileNode } from '../../entities/file-node';
import { ValidationError } from '../../errors/common/validation-error';
import type { DomainError } from '../../errors/domain-error';
import { FileConflictError } from '../../errors/file-tree/file-conflict';
import { TextTooLargeToEditError } from '../../errors/content/text-too-large-to-edit';
import { UploadTooLargeError } from '../../errors/content/upload-too-large';
import type { AgentAuthorizationAllowed } from '../../services/agent-authorizer';
import type { Result } from '../../types/result';
import { isAsciiDocumentFileName } from '../../value-objects/files/asciidoc-file-name';
import { pathAllowedByPatterns } from '../../value-objects/agent/path-pattern';
import { MimeType } from '../../value-objects/files/mime-type';
import { fitsEditableTextSize, MAX_EDITABLE_TEXT_BYTES } from '../../value-objects/files/project-file-kind';
import type { FileNodeId } from '../../value-objects/ids/file-node-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { ReferenceWarning } from '../file-tree/reference-rewrite';
import {
  authorizeFileWrite,
  becomesActiveFormat,
  isTextFilePath,
  keepForApproval,
  namedPath,
  nodeAt,
  settleFileWrite,
  writeGuarded,
  type AgentFileDependencies,
  type AgentFileWriteResult,
  type AgentNamedPath,
  type FileWriteQuestion,
  type HoldForApproval,
} from './agent-file-support';
import { contentDigest } from './agent-binary-writes';
import { createPayload, deletePayload, movePayload } from './agent-file-payload';
import { agentPath, notFound, projectFile, type AgentReadRequest } from './agent-read-support';

/** Leaves the request origin out when there is none. */
function contextOf(request: AgentReadRequest): Pick<AgentReadRequest, 'context'> {
  return request.context === undefined ? {} : { context: request.context };
}

/**
 * Finds the folder a named path goes into.
 *
 * @param dependencies - The file tree.
 * @param projectId - Where the request is made.
 * @param named - The path.
 * @returns The folder, or null when there is no folder there.
 */
async function folderOf(dependencies: Pick<AgentFileDependencies, 'fileNodes'>, projectId: ProjectId, named: AgentNamedPath): Promise<FileNode | null> {
  const folder = await nodeAt(dependencies, projectId, named.folder);
  return folder?.type.value === 'folder' ? folder : null;
}

/**
 * Refuses a path that is taken already.
 *
 * @param dependencies - The file tree.
 * @param projectId - Where the request is made.
 * @param named - The path.
 * @returns The conflict, or null when the path is free.
 */
async function takenAt(dependencies: Pick<AgentFileDependencies, 'fileNodes'>, projectId: ProjectId, named: AgentNamedPath): Promise<FileConflictError | null> {
  const there = await nodeAt(dependencies, projectId, named.path.value);
  return there === null ? null : new FileConflictError('A file already exists at that path', there.id.value);
}

/** A text file an agent asks to create. */
export interface CreateAgentFileInput {
  /** The project named by the request. */
  readonly projectId: ProjectId;
  /** Where it goes, inside the grant's paths. */
  readonly path: string;
  /** Its whole text. */
  readonly content: string;
}

/** A file an agent created. */
export interface CreatedAgentFile {
  /** The new file. */
  readonly fileNodeId: FileNodeId;
  /** Its project path, without a leading slash. */
  readonly path: string;
}

/** Creates a text file for an agent. */
export class CreateAgentFile {
  /**
   * @param dependencies - The stores and services the write touches.
   */
  constructor(private readonly dependencies: AgentFileDependencies) {}

  /**
   * Creates the file, or keeps it for approval.
   *
   * @param request - The grant and request origin.
   * @param input - The path and the text.
   * @returns What was done, or why not.
   * @throws {Error} Only on a storage failure.
   */
  async execute(request: AgentReadRequest, input: CreateAgentFileInput): Promise<Result<AgentFileWriteResult<CreatedAgentFile>, DomainError>> {
    const { projectId, content } = input;
    const named = namedPath(input.path);
    if (!named.success) return named;
    const question: FileWriteQuestion = { capability: 'create', scope: 'files:create', paths: [named.value.relative] };
    const allowed = await authorizeFileWrite(this.dependencies, request, projectId, question);
    if (!allowed.success) return allowed;
    const problem = await this.problemOf(named.value, content);
    if (problem !== null) return { success: false, error: problem };
    const folder = await folderOf(this.dependencies, projectId, named.value);
    if (folder === null) return notFound();
    const taken = await takenAt(this.dependencies, projectId, named.value);
    if (taken !== null) return { success: false, error: taken };
    const { relative } = named.value;
    const hold: HoldForApproval = (decision) =>
      keepForApproval(this.dependencies, request, decision, {
        projectId,
        kind: 'DIRECT_WRITE',
        payload: createPayload({ form: 'create', path: relative, content }),
        effects: [`Creates ${relative} (${Buffer.byteLength(content, 'utf8')} bytes)`, content.trim() === '' ? '(nothing but blank space)' : content],
      });
    return writeGuarded(this.dependencies, request, projectId, question, allowed.value, hold, (again) => this.create(request, input, named.value, folder, again));
  }

  /** Refuses a name of a format that is no text, text over the upload limit, and text too large to be edited afterwards. */
  private async problemOf(named: AgentNamedPath, content: string): Promise<DomainError | null> {
    if (!isTextFilePath(named.relative)) {
      return new ValidationError('A file of this format is uploaded, not created as text');
    }
    const limit = await this.dependencies.validation.limitBytes();
    const size = Buffer.byteLength(content, 'utf8');
    if (size > limit) return new UploadTooLargeError(limit);
    return fitsEditableTextSize(named.relative, size) ? null : new TextTooLargeToEditError(MAX_EDITABLE_TEXT_BYTES);
  }

  /** Hands the file to the people's creation and settles it. */
  private async create(
    request: AgentReadRequest,
    input: CreateAgentFileInput,
    named: AgentNamedPath,
    folder: FileNode,
    { grant }: AgentAuthorizationAllowed,
  ): Promise<Result<AgentFileWriteResult<CreatedAgentFile>, DomainError>> {
    const mimeType = MimeType.create(isAsciiDocumentFileName(named.name) ? 'text/asciidoc' : 'text/plain');
    const bytes = Buffer.from(input.content, 'utf8');
    const created = await this.dependencies.fileTree.create.execute(grant.userId, input.projectId, folder.id, named.name, mimeType, bytes, request.context);
    if (!created.success) return created;
    const { fileNodeId } = created.value;
    const record = { action: AUDIT_AGENT_FILE_CREATED, grant, projectId: input.projectId, fileNodeId, change: 'created' as const, details: { path: named.relative }, approval: null, ...contextOf(request) };
    await settleFileWrite(this.dependencies, record, await this.dependencies.fileNodes.findById(fileNodeId));
    return { success: true, value: { kind: 'applied', value: { fileNodeId, path: named.relative } } };
  }
}

/** A file an agent asks to delete. */
export interface DeleteAgentFileInput {
  /** The project named by the request. */
  readonly projectId: ProjectId;
  /** The file. */
  readonly fileNodeId: FileNodeId;
}

/** Deletes a file for an agent. */
export class DeleteAgentFile {
  /**
   * @param dependencies - The stores and services the write touches.
   */
  constructor(private readonly dependencies: AgentFileDependencies) {}

  /**
   * Deletes the file, or keeps the request for approval.
   *
   * @param request - The grant and request origin.
   * @param input - The project and the file to delete.
   * @returns What was done, or why not.
   * @throws {Error} Only on a storage failure.
   */
  async execute(request: AgentReadRequest, input: DeleteAgentFileInput): Promise<Result<AgentFileWriteResult<{ readonly fileNodeId: FileNodeId }>, DomainError>> {
    const { projectId } = input;
    const file = await projectFile(this.dependencies, projectId, input.fileNodeId);
    const question: FileWriteQuestion = { capability: 'delete_move', scope: 'files:delete', paths: file === null ? [] : [agentPath(file)] };
    const allowed = await authorizeFileWrite(this.dependencies, request, projectId, question);
    if (!allowed.success) return allowed;
    if (file === null) return notFound();
    const path = agentPath(file);
    const hold: HoldForApproval = async (decision) => {
      // Whoever approves later must not delete what people wrote in the meantime.
      const digest = await contentDigest(this.dependencies, file);
      if (!digest.success) return digest;
      return keepForApproval(this.dependencies, request, decision, {
        projectId,
        kind: 'DELETE',
        payload: deletePayload({ fileNodeId: file.id, path, contentSha256: digest.value }),
        effects: [`Deletes ${path}`],
      });
    };
    return writeGuarded(this.dependencies, request, projectId, question, allowed.value, hold, async ({ grant }) => {
      const deleted = await this.dependencies.fileTree.delete.execute(grant.userId, file.id, projectId, request.context);
      if (!deleted.success) return deleted;
      const record = { action: AUDIT_AGENT_FILE_DELETED, grant, projectId, fileNodeId: file.id, change: 'deleted' as const, details: { path }, approval: null, ...contextOf(request) };
      await settleFileWrite(this.dependencies, record, null);
      return { success: true, value: { kind: 'applied', value: { fileNodeId: file.id } } };
    });
  }
}

/** A file an agent asks to move or rename. */
export interface MoveAgentFileInput extends DeleteAgentFileInput {
  /** Where it goes, inside the grant's paths. */
  readonly newPath: string;
}

/** A file an agent moved. */
export interface MovedAgentFile extends CreatedAgentFile {
  /** Why a reference to the file could not be rewritten, one sentence each, for the files the grant reaches. */
  readonly referenceWarnings: readonly string[];
}

/** Moves or renames a file for an agent. */
export class MoveAgentFile {
  /**
   * @param dependencies - The stores and services the write touches.
   */
  constructor(private readonly dependencies: AgentFileDependencies) {}

  /**
   * Moves the file, or keeps the request for approval.
   *
   * @param request - The grant and request origin.
   * @param input - The file and where it goes.
   * @returns What was done, or why not.
   * @throws {Error} Only on a storage failure.
   */
  async execute(request: AgentReadRequest, input: MoveAgentFileInput): Promise<Result<AgentFileWriteResult<MovedAgentFile>, DomainError>> {
    const { projectId } = input;
    const named = namedPath(input.newPath);
    if (!named.success) return named;
    const file = await projectFile(this.dependencies, projectId, input.fileNodeId);
    // Both ends: a move out of the grant's paths, or into them, is as hidden as any other path outside.
    const paths = file === null ? [] : [agentPath(file), named.value.relative];
    const question: FileWriteQuestion = { capability: 'delete_move', scope: 'files:delete', paths };
    const allowed = await authorizeFileWrite(this.dependencies, request, projectId, question);
    if (!allowed.success) return allowed;
    if (file === null) return notFound();
    const path = agentPath(file);
    if (named.value.relative === path) return { success: false, error: new ValidationError('The file is at that path already') };
    if (becomesActiveFormat(path, named.value.relative)) {
      return { success: false, error: new ValidationError('A file is not renamed into a format a browser runs') };
    }
    const folder = await folderOf(this.dependencies, projectId, named.value);
    if (folder === null) return notFound();
    const taken = await takenAt(this.dependencies, projectId, named.value);
    if (taken !== null) return { success: false, error: taken };
    const newPath = named.value.relative;
    const hold: HoldForApproval = (decision) =>
      keepForApproval(this.dependencies, request, decision, {
        projectId,
        kind: 'MOVE',
        payload: movePayload({ fileNodeId: file.id, path, newPath }),
        effects: [`Moves ${path} to ${newPath}`],
      });
    return writeGuarded(this.dependencies, request, projectId, question, allowed.value, hold, async ({ grant }) => {
      const moved = await moveFile(this.dependencies, { grant, file, folder, named: named.value, context: request.context });
      if (!moved.success) return moved;
      const record = { action: AUDIT_AGENT_FILE_MOVED, grant, projectId, fileNodeId: file.id, change: 'moved' as const, details: { path, newPath }, approval: null, ...contextOf(request) };
      await settleFileWrite(this.dependencies, record, await this.dependencies.fileNodes.findById(file.id));
      // A warning names the file that holds the reference, which is hidden outside the grant's paths.
      const referenceWarnings = moved.value.filter((warning) => pathAllowedByPatterns(grant.pathPatterns, warning.path)).map((warning) => warning.message);
      return { success: true, value: { kind: 'applied', value: { fileNodeId: file.id, path: newPath, referenceWarnings } } };
    });
  }
}

/** A move the people's operations make: the file, the folder it goes into and its new name. */
export interface FileMove {
  /** The grant, as the last authorization read it; its user acts. */
  readonly grant: AgentAuthorizationAllowed['grant'];
  /** The file. */
  readonly file: FileNode;
  /** The folder it goes into. */
  readonly folder: FileNode;
  /** Where it goes. */
  readonly named: AgentNamedPath;
  /** The request origin. */
  readonly context?: AgentReadRequest['context'];
}

/**
 * Moves a file to another folder, renames it, or both at once, through the people's operations so that
 * references to it are rewritten.
 *
 * @param dependencies - The people's file operations.
 * @param move - The file, where it goes and who acts.
 * @returns Why references could not be rewritten, or why the file did not move; it is then where it was.
 * @throws {Error} Only on a storage failure.
 */
export async function moveFile(dependencies: Pick<AgentFileDependencies, 'fileTree'>, move: FileMove): Promise<Result<ReferenceWarning[], DomainError>> {
  const { grant, file, folder, named, context } = move;
  const { fileTree } = dependencies;
  const moved =
    file.parentId?.equals(folder.id) === true
      ? await fileTree.rename.execute(grant.userId, file.id, named.name, file.projectId, context)
      : await fileTree.move.execute(grant.userId, file.projectId, file.id, folder.id, context, named.name);
  return moved.success ? { success: true, value: moved.value.referenceWarnings } : moved;
}
