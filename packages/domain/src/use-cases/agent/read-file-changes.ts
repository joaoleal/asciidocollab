import type { AgentGrant } from '../../entities/agent/agent-grant';
import type { FileNode } from '../../entities/file-node';
import { AgentRefusedError } from '../../errors/agent/agent-refused';
import { FileGoneError } from '../../errors/agent/file-gone';
import { ValidationError } from '../../errors/common/validation-error';
import type { CollaborativeDocumentUnavailableError } from '../../errors/content/collaborative-document-unavailable';
import { StaleVersionError } from '../../errors/content/stale-version';
import type { LineSpan } from '../../ports/storage/collaborative-document-service';
import type { Result } from '../../types/result';
import { AgentRefusal } from '../../value-objects/agent/agent-refusal';
import type { FileNodeId } from '../../value-objects/ids/file-node-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import { agentPath, authorizeRead, notFound, projectFile, settleRead, untrusted, type AgentReadRequest, type UntrustedText } from './agent-read-support';
import type { AgentSessionDependencies } from './agent-session-support';
import { authorNames, type NamedAuthor } from './report-concurrent-changes';

/** Lines somebody else changed, as they are now. */
export interface FileChange {
  /** Who changed them. */
  readonly by: NamedAuthor;
  /** When. */
  readonly at: Date;
  /** Which lines, counted in the file as it is now. */
  readonly lines: LineSpan;
  /** Their text now, marked as data. */
  readonly text: UntrustedText;
}

/** What others did to a file between two versions. */
export interface FileChanges {
  /** The version asked about. */
  readonly from: number;
  /** The version the file is at now. */
  readonly to: number;
  /** The changes; empty when only the agent itself changed the file. */
  readonly changes: readonly FileChange[];
}

/** Which file, and since when. */
export interface ReadFileChangesInput {
  /** The project named by the request. */
  readonly projectId: ProjectId;
  /** The file named by the request. */
  readonly fileNodeId: FileNodeId;
  /** The version the agent has. */
  readonly since: number;
}

/** Why the changes of a file are not told. */
export type ReadFileChangesError = AgentRefusedError | FileGoneError | ValidationError | StaleVersionError | CollaborativeDocumentUnavailableError;

/**
 * Finds a file for an agent to read about. One it may not reach is answered as a missing one; only an
 * agent that works on the file, and so knows of it, is told that it is gone.
 *
 * @param dependencies - The file tree, the authorizer and the open sessions.
 * @param request - The grant and request origin.
 * @param projectId - The project the request names.
 * @param fileNodeId - The file the request names.
 * @returns The file with the grant, a refusal, or that it is gone.
 * @throws {Error} Only on a storage failure.
 */
export async function readableFile(
  dependencies: Pick<AgentSessionDependencies, 'fileNodes' | 'authorizer' | 'sessions' | 'clock'>,
  request: AgentReadRequest,
  projectId: ProjectId,
  fileNodeId: FileNodeId,
): Promise<Result<{ readonly file: FileNode; readonly grant: AgentGrant }, AgentRefusedError | FileGoneError>> {
  const file = await projectFile(dependencies, projectId, fileNodeId);
  const allowed = await authorizeRead(dependencies, request, projectId, 'files:read', file === null ? [] : [agentPath(file)]);
  if (!allowed.success) return allowed;
  const { grant } = allowed.value;
  if (file !== null) return { success: true, value: { file, grant } };
  const open = await dependencies.sessions.renewOpen(grant.id, dependencies.clock.now());
  const worksOnIt = open.some((session) => session.projectId.equals(projectId) && session.covers(fileNodeId));
  // One that is there after all is in another project, which the agent must not learn.
  const deleted = worksOnIt && (await dependencies.fileNodes.findById(fileNodeId)) === null;
  return deleted ? { success: false, error: new FileGoneError() } : notFound();
}

/** Tells an agent what others changed in a text file since the version it has. */
export class ReadFileChanges {
  /**
   * @param dependencies - The stores and services edit sessions touch.
   */
  constructor(private readonly dependencies: AgentSessionDependencies) {}

  /**
   * Reads the changes. The agent then counts as having seen the file as it is now.
   *
   * @param request - The grant and request origin.
   * @param input - The file and the version.
   * @returns The changes with the lines' text now; a refusal, also when that is more text than one read
   *   returns; that the file is gone; that the version is not one of the file; that it is too old, and the
   *   file is to be read again; or that the live side did not answer.
   * @throws {Error} Only on a storage failure.
   */
  async execute(request: AgentReadRequest, { projectId, fileNodeId, since }: ReadFileChangesInput): Promise<Result<FileChanges, ReadFileChangesError>> {
    const { documents, collaboration, sessions, settings, clock } = this.dependencies;
    const target = await readableFile(this.dependencies, request, projectId, fileNodeId);
    if (!target.success) return target;
    const { file, grant } = target.value;
    const document = await documents.findByFileNodeId(file.id);
    if (document === null) return { success: false, error: new ValidationError('Only a text file has changes to list') };
    const answer = await collaboration.changesSince({ projectId, yjsStateId: document.yjsStateId }, since, grant.id);
    if (!answer.success) return answer;
    const found = answer.value;
    if (found.kind === 'too_old') return { success: false, error: new StaleVersionError(found.version) };
    if (since > found.version) return { success: false, error: new ValidationError('The file has not reached that version') };
    const { readMaxBytes } = await settings.defaults();
    let bytes = 0;
    for (const { text } of found.changes) bytes += Buffer.byteLength(text ?? '', 'utf8');
    if (bytes > readMaxBytes) {
      const detail = `The changed lines are larger than the read limit of ${readMaxBytes} bytes. Read the file by lines instead.`;
      return { success: false, error: new AgentRefusedError(AgentRefusal.create('limit', detail)) };
    }
    const nameOf = authorNames(this.dependencies);
    const changes: FileChange[] = [];
    for (const { by, at, lines, text } of found.changes) changes.push({ by: await nameOf(by), at, lines, text: untrusted(text ?? '') });
    await sessions.markSeen(grant.id, file.id, found.version, clock.now());
    await settleRead(this.dependencies, request, grant, {
      projectId,
      file,
      operation: 'changes',
      details: { fileNodeId: file.id.value, path: agentPath(file) },
    });
    return { success: true, value: { from: since, to: found.version, changes } };
  }
}
