import { AUDIT_AGENT_ACCEPT_UNDONE } from '../../audit-actions';
import type { Document } from '../../entities/document';
import type { PermissionDeniedError } from '../../errors/common/permission-denied';
import { FileNodeNotFoundError } from '../../errors/file-tree/file-node-not-found';
import type { GitOperationInProgressError } from '../../errors/git/git-operation-in-progress';
import type { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import type { DocumentRepository } from '../../ports/file-tree/document.repository';
import type { FileNodeRepository } from '../../ports/file-tree/file-node.repository';
import type { Logger } from '../../ports/observability/logger';
import type { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import type { CollaborativeDocumentService, FollowingRange } from '../../ports/storage/collaborative-document-service';
import type { Clock } from '../../ports/time/clock';
import type { GitWriteGuard } from '../../services/git-write-guard';
import type { RequestContext } from '../../types/request-context';
import type { Result } from '../../types/result';
import type { FileNodeId } from '../../value-objects/ids/file-node-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { UserId } from '../../value-objects/ids/user-id';
import { recordAuditSuccess } from '../audit-recording';
import { requireProjectEditor } from './review-authorization';
import { inLiveBatches } from './suggestion-decisions';

/** The stores and services taking back an accept touches. */
export interface UndoAcceptedChangesForUserDependencies {
  /** Memberships: editors and owners undo. */
  readonly members: ProjectMemberRepository;
  /** The file tree, to keep an undo inside its project. */
  readonly fileNodes: Pick<FileNodeRepository, 'findById'>;
  /** Each file's live document. */
  readonly documents: Pick<DocumentRepository, 'findByFileNodeId'>;
  /** Takes the changes back in the live text. */
  readonly collaboration: Pick<CollaborativeDocumentService, 'applySuggestions'>;
  /** Keeps undos and git's own changes to the files apart. */
  readonly gitWriteGuard: GitWriteGuard;
  /** Records each undo. */
  readonly auditLog: AuditLogRepository;
  /** Time for deadlines. */
  readonly clock: Clock;
  /** How long the live side may take per document, in milliseconds. */
  readonly collabDeadlineMs: number;
  /** Sink for an audit write that failed. */
  readonly logger?: Logger;
}

/** One change an accept made, as its result reported it. */
export interface AcceptedChange {
  /** The file. */
  readonly fileNodeId: FileNodeId;
  /** Where the accepted text is. */
  readonly range: FollowingRange;
  /** The accepted text. */
  readonly expected: string;
  /** The text to put back. */
  readonly replacement: string;
}

/** What a person takes back. */
export interface UndoAcceptedChangesForUserInput {
  /** The person. */
  readonly actorId: UserId;
  /** The project. */
  readonly projectId: ProjectId;
  /** The changes, in the order the accept reported them. */
  readonly changes: readonly AcceptedChange[];
  /** The request origin. */
  readonly context?: RequestContext;
}

/** A change that was not taken back. */
export interface ChangeLeftAlone {
  /** Its position in the request. */
  readonly index: number;
  /** Whether somebody edited its text since, or the live side did not say how the undo ended. */
  readonly reason: 'changed' | 'unknown';
}

/** How an undo ended. */
export interface UndoAcceptedChangesResult {
  /** How many changes were taken back. */
  readonly undone: number;
  /** The others. */
  readonly left: readonly ChangeLeftAlone[];
}

/** The changes of one file with their positions in the request. */
interface FileUndo {
  readonly fileNodeId: FileNodeId;
  readonly document: Document;
  readonly changes: { readonly index: number; readonly change: AcceptedChange }[];
}

/**
 * Takes back changes a person just accepted, for as long as the accept's notice offers it. A change
 * somebody edited since is left alone and reported. The suggestions themselves do not come back.
 */
export class UndoAcceptedChangesForUserUseCase {
  /**
   * @param dependencies - The stores and services an undo touches.
   */
  constructor(private readonly dependencies: UndoAcceptedChangesForUserDependencies) {}

  /**
   * Takes the changes back.
   *
   * @param input - The person and the accepted changes.
   * @returns How many were taken back and which were left; a refusal; "not found" when a file is not one
   *   of the project's, or that git is changing the project's files, both with nothing done.
   * @throws {Error} Only on a storage failure.
   */
  async execute(
    input: UndoAcceptedChangesForUserInput,
  ): Promise<Result<UndoAcceptedChangesResult, PermissionDeniedError | FileNodeNotFoundError | GitOperationInProgressError>> {
    const { members, auditLog, logger, gitWriteGuard } = this.dependencies;
    const { actorId, projectId, context } = input;
    const denied = await requireProjectEditor(members, auditLog, { actorId, projectId, resourceId: 'undo-accept', context }, logger);
    if (denied) return { success: false, error: denied };
    const files = await this.filesOf(input);
    if (!files.success) return files;

    return gitWriteGuard.during(projectId, async () => {
      const left: ChangeLeftAlone[] = [];
      for (const file of files.value) {
        const batches = inLiveBatches(file.changes, ({ change }) => [change.expected, change.replacement]);
        // The last changes go first, as within one request, so that neighbouring ones come apart in order.
        for (const changes of batches.toReversed()) left.push(...(await this.undoInFile(input, { ...file, changes })));
      }
      return { undone: input.changes.length - left.length, left: left.toSorted((a, b) => a.index - b.index) };
    });
  }

  /** Groups the changes by file, or says which names no text file of the project. */
  private async filesOf({ projectId, changes }: UndoAcceptedChangesForUserInput): Promise<Result<FileUndo[], FileNodeNotFoundError>> {
    const files = new Map<string, FileUndo>();
    for (const [index, change] of changes.entries()) {
      let file = files.get(change.fileNodeId.value);
      if (file === undefined) {
        const node = await this.dependencies.fileNodes.findById(change.fileNodeId);
        const document = node?.projectId.equals(projectId) === true ? await this.dependencies.documents.findByFileNodeId(node.id) : null;
        if (document === null) return { success: false, error: new FileNodeNotFoundError(change.fileNodeId.value) };
        file = { fileNodeId: change.fileNodeId, document, changes: [] };
        files.set(change.fileNodeId.value, file);
      }
      file.changes.push({ index, change });
    }
    return { success: true, value: [...files.values()] };
  }

  /** Takes back the changes of one file and records it, returning the changes left alone. */
  private async undoInFile(
    { actorId, projectId, context }: UndoAcceptedChangesForUserInput,
    { fileNodeId, document, changes }: FileUndo,
  ): Promise<ChangeLeftAlone[]> {
    const { collaboration, clock, collabDeadlineMs, auditLog, logger } = this.dependencies;
    const answer = await collaboration.applySuggestions({
      document: { projectId, yjsStateId: document.yjsStateId },
      attribution: { userId: actorId, grantId: null, agentName: null },
      items: changes.map(({ change }) => ({ id: null, anchor: change.range, expected: change.expected, replacement: change.replacement })),
      deadline: new Date(clock.now().getTime() + collabDeadlineMs),
    });
    if (!answer.success) logger?.warn('could not take back an accept', { error: answer.error.name, documentId: document.id.value });
    const left: ChangeLeftAlone[] = [];
    for (const [position, { index }] of changes.entries()) {
      if (!answer.success) left.push({ index, reason: 'unknown' });
      else if (answer.value.outcomes[position]?.status !== 'applied') left.push({ index, reason: 'changed' });
    }
    await recordAuditSuccess(
      auditLog,
      {
        actorId,
        projectId,
        action: AUDIT_AGENT_ACCEPT_UNDONE,
        resourceType: 'FileNode',
        resourceId: fileNodeId.value,
        metadata: { undone: changes.length - left.length, left: left.length, ...(answer.success ? {} : { outcome: 'unknown' }) },
        context,
      },
      logger,
    );
    return left;
  }
}
