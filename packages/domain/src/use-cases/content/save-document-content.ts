import { restoreLineEndings } from '@asciidocollab/asciidoc-core';
import { UserId } from '../../value-objects/ids/user-id';
import { ProjectId } from '../../value-objects/ids/project-id';
import { FileNodeId } from '../../value-objects/ids/file-node-id';
import { ContentId } from '../../value-objects/ids/content-id';
import { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import { FileNodeRepository } from '../../ports/file-tree/file-node.repository';
import { DocumentRepository } from '../../ports/file-tree/document.repository';
import { ProjectFileStore } from '../../ports/storage/project-file-store';
import { CollaborationSessionRepository } from '../../ports/project/collaboration-session.repository';
import { CollaborativeContentWriter } from '../../ports/storage/collaborative-content-writer';
import { Logger } from '../../ports/observability/logger';
import { isEditableTextContent } from '../../value-objects/files/project-file-kind';
import { FileNodeNotFoundError } from '../../errors/file-tree/file-node-not-found';
import { requireMemberAndFileNode } from './content-helpers';
import { ActiveCollaborationSessionError } from '../../errors/content/active-collaboration-session';
import { DomainError } from '../../errors/domain-error';
import { Result } from '../../types/result';
import { Document } from '../../entities/document';
import { Timestamps } from '../../value-objects/common/timestamps';
import { randomUUID } from 'crypto';

/** The content to save, with the stored file's line endings unless it brings its own. */
function inLineEndingsOf(stored: Buffer | null, content: Buffer): Buffer {
  if (!stored?.includes('\r') || content.includes('\r')) return content;
  return Buffer.from(restoreLineEndings(content.toString('utf8'), stored.toString('utf8')), 'utf8');
}

/**
 * Atomically saves updated AsciiDoc content for a document a project member can edit.
 *
 * The editor gives back a text with `\n` line breaks whatever the file has. The file keeps its own
 * line endings then; content that brings others than `\n` is stored as it is.
 *
 * A browser in the document's room refuses the save. Otherwise the file is written and then the text goes
 * into the collaborative document as well, as a git landing does: its saved live state would otherwise
 * outrank the file once its room opens, and a room an agent opened after the check would write its older
 * text back over the save. The collaboration server owns the one copy in memory, so the save reaches
 * whichever room is open by then.
 */
export class SaveDocumentContentUseCase {
  /**
   * @param projectMemberRepo - Who may edit the project.
   * @param fileNodeRepo - Finds the file and its path.
   * @param documentRepo - Finds the file's document and stores its new content id.
   * @param fileStore - The files themselves.
   * @param collaborationSessionRepo - Rooms with a browser in them, each of which refuses the save; left out, none is checked.
   * @param collaborativeContentWriter - Puts the saved text into the collaborative document; left out where there is none.
   * @param logger - Told when the collaborative document could not take the text; the file has it all the same.
   */
  constructor(
    private readonly projectMemberRepo: ProjectMemberRepository,
    private readonly fileNodeRepo: FileNodeRepository,
    private readonly documentRepo: DocumentRepository,
    private readonly fileStore: ProjectFileStore,
    private readonly collaborationSessionRepo?: CollaborationSessionRepository,
    private readonly collaborativeContentWriter?: CollaborativeContentWriter,
    private readonly logger?: Logger,
  ) {}

  /** Validates membership, writes the content to disk, and bumps the document's content ID. */
  async execute(
    actorId: UserId,
    projectId: ProjectId,
    fileNodeId: FileNodeId,
    content: Buffer,
  ): Promise<Result<{ contentId: string }, DomainError>> {
    const access = await requireMemberAndFileNode(this.projectMemberRepo, this.fileNodeRepo, projectId, actorId, fileNodeId);
    if (!access.success) return access;
    const { fileNode } = access;

    const document = await this.documentRepo.findByFileNodeId(fileNodeId);
    if (!document) {
      return { success: false, error: new FileNodeNotFoundError(fileNodeId.value) };
    }

    if (this.collaborationSessionRepo) {
      const isActive = await this.collaborationSessionRepo.isActive(projectId, document.id);
      if (isActive) {
        return { success: false, error: new ActiveCollaborationSessionError(document.id) };
      }
    }

    let saved: Buffer;
    try {
      const stored = await this.fileStore.read(projectId, fileNode.path);
      saved = inLineEndingsOf(stored, content);
      await this.fileStore.write(projectId, fileNode.path, saved);
    } catch {
      return { success: false, error: new FileNodeNotFoundError(fileNodeId.value) };
    }
    await this.intoCollaborativeDocument(projectId, document, saved);

    const updated = new Document(
      document.id,
      document.fileNodeId,
      ContentId.create(randomUUID()),
      document.yjsStateId,
      document.mimeType,
      new Timestamps(document.createdAt, new Date()),
    );
    await this.documentRepo.save(updated);

    return { success: true, value: { contentId: updated.contentId.value } };
  }

  /**
   * Gives the collaborative document the saved text. When the collaboration server cannot take it, the
   * save stands: the file holds it, and the collaboration server takes in a file that changed since its
   * document last saw it, the next time the room loads.
   */
  private async intoCollaborativeDocument(projectId: ProjectId, document: Document, saved: Buffer): Promise<void> {
    if (this.collaborativeContentWriter === undefined || !isEditableTextContent(saved)) return;
    const written = await this.collaborativeContentWriter.replaceContent(projectId, document.yjsStateId, saved.toString('utf8'));
    if (!written.success) {
      this.logger?.warn('The saved text did not reach the collaborative document; it takes the file in when its room next loads', {
        error: written.error,
        projectId: projectId.value,
        documentId: document.id.value,
      });
    }
  }
}
