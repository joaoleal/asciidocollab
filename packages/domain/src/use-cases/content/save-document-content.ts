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
import { CollaborativeContentSaver } from '../../ports/storage/collaborative-content-saver';
import { Logger } from '../../ports/observability/logger';
import { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import { RequestContext } from '../../types/request-context';
import { PermissionDeniedError } from '../../errors/common/permission-denied';
import { recordAuditSuccess, recordAuthorizationDenial } from '../audit-recording';
import { AUDIT_FILE_SAVED } from '../../audit-actions';
import { isEditableTextContent } from '../../value-objects/files/project-file-kind';
import { FileNodeNotFoundError } from '../../errors/file-tree/file-node-not-found';
import { requireMemberAndFileNode } from './content-helpers';
import { ActiveCollaborationSessionError } from '../../errors/content/active-collaboration-session';
import { CollaborativeDocumentUnavailableError } from '../../errors/content/collaborative-document-unavailable';
import { ApplyOutcomeUnknownError } from '../../errors/content/apply-outcome-unknown';
import { TextChangedError } from '../../errors/content/text-changed';
import { textVersion } from '../../text/text-version';
import { DomainError } from '../../errors/domain-error';
import { Result } from '../../types/result';
import { Document } from '../../entities/document';
import { Timestamps } from '../../value-objects/common/timestamps';
import { randomUUID } from 'crypto';

/**
 * Tells whether a stored file moved on from the version a save was made against, and is not already the
 * saved text.
 */
function movedOnFrom(baseVersion: string | undefined, stored: Buffer | null, saved: Buffer): string | null {
  if (baseVersion === undefined || stored === null || stored.equals(saved)) return null;
  const current = textVersion(stored.toString('utf8'));
  return current === baseVersion || current === textVersion(saved.toString('utf8')) ? null : current;
}

/** The content to save, with the stored file's line endings unless it brings its own. */
function inLineEndingsOf(stored: Buffer | null, content: Buffer): Buffer {
  if (!stored?.includes('\r') || content.includes('\r')) return content;
  return Buffer.from(restoreLineEndings(content.toString('utf8'), stored.toString('utf8')), 'utf8');
}

/**
 * How many times a save is offered to the collaboration server before it is refused. Each try waits for
 * the transport's own timeout, so a server that is down costs the person a few seconds, not a lost edit.
 */
const SAVE_HAND_OFF_ATTEMPTS = 3;

/** The roles that may change a project's files. */
const WRITER_ROLES: ReadonlySet<string> = new Set(['owner', 'editor']);

/**
 * Atomically saves updated AsciiDoc content for a document an editor or owner of the project can edit.
 * A viewer is refused, and the refusal recorded; every save is recorded too.
 *
 * The editor gives back a text with `\n` line breaks whatever the file has. The file keeps its own
 * line endings then; content that brings others than `\n` is stored as it is.
 *
 * A browser in the document's room refuses the save. Otherwise a text goes to the collaboration server,
 * which puts it into the document and writes the file itself: a room an agent opened after the check
 * would otherwise not know the bytes its file holds, and its saved live state would outrank the file once
 * its room opens. The collaboration server owns the one copy in memory, so the save reaches whichever room
 * is open by then. When it refuses the save {@link SAVE_HAND_OFF_ATTEMPTS} times, the save is refused and
 * nothing is written, since a room may be live that never took it. A try whose answer is lost may have
 * landed: the same text is offered again, which confirms it, and when no try is confirmed the outcome is
 * reported as unknown, never as nothing saved. Bytes that are not text,
 * and a deployment without a collaboration server, are written to the file directly.
 *
 * A save made against the version of the text the editor loaded ({@link textVersion}) lands only while
 * the text is still at that version: an agent's edit made since, through the collaboration server, is
 * never replaced unseen. The save is then refused with the version the text is at, nothing written.
 */
export class SaveDocumentContentUseCase {
  /**
   * @param projectMemberRepo - Who may edit the project.
   * @param fileNodeRepo - Finds the file and its path.
   * @param documentRepo - Finds the file's document and stores its new content id.
   * @param fileStore - The files themselves.
   * @param auditLogRepo - Where each save, and each refusal for want of a role, is recorded.
   * @param collaborationSessionRepo - Rooms with a browser in them, each of which refuses the save; left out, none is checked.
   * @param collaborativeContentSaver - Puts the saved text into the collaborative document and writes the file; left out where there is none.
   * @param logger - Told when the collaboration server could not take the save.
   */
  constructor(
    private readonly projectMemberRepo: ProjectMemberRepository,
    private readonly fileNodeRepo: FileNodeRepository,
    private readonly documentRepo: DocumentRepository,
    private readonly fileStore: ProjectFileStore,
    private readonly auditLogRepo: AuditLogRepository,
    private readonly collaborationSessionRepo?: CollaborationSessionRepository,
    private readonly collaborativeContentSaver?: CollaborativeContentSaver,
    private readonly logger?: Logger,
  ) {}

  /**
   * Checks the person may change the file, has the content written, bumps the document's content ID and
   * records the save.
   *
   * @param actorId - Who saves; an editor or owner of the project.
   * @param projectId - The project the file is in.
   * @param fileNodeId - The text file saved.
   * @param content - Its whole new content.
   * @param context - Where the request came from, for the audit.
   * @param baseVersion - The version of the text the save was made against; left out, the save replaces
   *   whatever the document holds.
   * @returns The new content id and the version of the saved text; or a refusal for a non-member or
   *   viewer, a missing file or document, a browser in the document's room, a text that moved on from
   *   `baseVersion` (with its version now), a collaboration server that could not take the save, or an
   *   outcome unknown when it may have taken it unconfirmed or its new content version could not be stored
   *   after the text was written.
   * @throws {Error} Only on a storage failure before anything was written.
   */
  async execute(
    actorId: UserId,
    projectId: ProjectId,
    fileNodeId: FileNodeId,
    content: Buffer,
    context?: RequestContext,
    baseVersion?: string,
  ): Promise<Result<{ contentId: string; version: string }, DomainError>> {
    const access = await requireMemberAndFileNode(this.projectMemberRepo, this.fileNodeRepo, projectId, actorId, fileNodeId);
    if (!access.success) return access;
    const { fileNode } = access;
    const denied = await this.refusedUnlessWriter(actorId, projectId, fileNodeId, context);
    if (denied !== null) return { success: false, error: denied };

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

    const read = await this.readInPlace(projectId, fileNodeId);
    if (!read.success) return read;
    const stored = read.value;
    const saved = inLineEndingsOf(stored, content);
    const updated = new Document(
      document.id,
      document.fileNodeId,
      ContentId.create(randomUUID()),
      document.yjsStateId,
      document.mimeType,
      new Timestamps(document.createdAt, new Date()),
    );
    // The document as stored once the text is in place: this save's, or that of an identical save that came first.
    let landed = updated;
    if (this.collaborativeContentSaver === undefined || !isEditableTextContent(saved)) {
      const written = await this.writeDirectly(projectId, document, updated, stored, saved, baseVersion);
      if (!(written instanceof Document)) return { success: false, error: written };
      landed = written;
    } else {
      const handedOff = await this.handOff(this.collaborativeContentSaver, projectId, document, saved, baseVersion);
      if (handedOff !== null) return { success: false, error: handedOff };
      const recorded = await this.storeContentId(updated, projectId);
      if (recorded !== null) return { success: false, error: recorded };
    }
    // A save that found its text already saved by another wrote nothing: that one is the save recorded.
    if (landed === updated) {
      await recordAuditSuccess(
        this.auditLogRepo,
        {
          actorId,
          projectId,
          action: AUDIT_FILE_SAVED,
          resourceType: 'FileNode',
          resourceId: fileNodeId.value,
          metadata: { path: fileNode.path.value, sizeBytes: saved.length },
          context,
        },
        this.logger,
      );
    }

    return { success: true, value: { contentId: landed.contentId.value, version: textVersion(saved.toString('utf8')) } };
  }

  /** Reads the file where it is at this moment, null when it is not on disk; "not found" when its record is gone or the disk refuses. */
  private async readInPlace(projectId: ProjectId, fileNodeId: FileNodeId): Promise<Result<Buffer | null, FileNodeNotFoundError>> {
    const notFound = { success: false as const, error: new FileNodeNotFoundError(fileNodeId.value) };
    const read = await this.fileNodeRepo.whileInPlace(fileNodeId, (path) =>
      this.fileStore.read(projectId, path).then((value) => ({ success: true as const, value }), () => notFound),
    );
    return read?.value ?? notFound;
  }

  /**
   * Refuses a member who may only read the project, and records the refusal. Membership itself is already
   * established by then.
   */
  private async refusedUnlessWriter(
    actorId: UserId,
    projectId: ProjectId,
    fileNodeId: FileNodeId,
    context: RequestContext | undefined,
  ): Promise<PermissionDeniedError | null> {
    const member = await this.projectMemberRepo.findByCompositeKey(projectId, actorId);
    if (member !== null && WRITER_ROLES.has(member.role.value)) return null;
    await recordAuthorizationDenial(
      this.auditLogRepo,
      { actorId, projectId, resourceType: 'FileNode', resourceId: fileNodeId.value, reason: 'insufficient_role', context },
      this.logger,
    );
    return new PermissionDeniedError('Permission denied', 'FileNode', fileNodeId.value, 'not_editor');
  }

  /**
   * Writes the file itself and stores the document's new content id. A save made against a version is checked
   * against the stored file and written only while the document's content id is still the one read with it,
   * in one step with storing the new one, so of two saves made against the same version, whichever API
   * process serves them, exactly one lands and the other is refused with the version the first wrote.
   *
   * @returns The document as stored once written, or as another save that wrote the same text stored it;
   *   "text changed", nothing written, when the file moved on from `baseVersion`;
   *   "not found" when the file cannot be written or the document is gone; "outcome unknown" when the file was
   *   written but the database did not confirm it or could not store its new content id.
   * @throws {Error} On a database failure or a rename that took too long, with nothing written.
   */
  private async writeDirectly(
    projectId: ProjectId,
    document: Document,
    updated: Document,
    stored: Buffer | null,
    saved: Buffer,
    baseVersion: string | undefined,
  ): Promise<Document | TextChangedError | FileNodeNotFoundError | ApplyOutcomeUnknownError> {
    const notFound = new FileNodeNotFoundError(document.fileNodeId.value);
    const current = movedOnFrom(baseVersion, stored, saved);
    if (current !== null) return new TextChangedError(current);
    // What the disk refuses is a file that can not be written; anything else is the database's, and no word on the file.
    const disk = { hasFailed: false, isWritten: false };
    const onDisk = async <T>(work: Promise<T>): Promise<T> => {
      try {
        return await work;
      } catch (error) {
        disk.hasFailed = true;
        throw error;
      }
    };
    try {
      if (baseVersion === undefined) {
        const written = await this.fileNodeRepo.whileInPlace(document.fileNodeId, async (place) => {
          await onDisk(this.fileStore.write(projectId, place, saved));
          disk.isWritten = true;
        });
        if (written === null) return notFound;
      } else {
        const replaced = await this.documentRepo.replaceIfContentId(updated, document.contentId, (place) =>
          onDisk(this.fileStore.stage(projectId, place, saved)),
        );
        if (replaced) return updated;
        // Another save landed since the file was read: it is the version this one is refused against, unless
        // it saved this very text, whose stored document then answers for both.
        const now = await this.readInPlace(projectId, document.fileNodeId);
        const winner = await this.documentRepo.findById(document.id);
        if (!now.success || !now.value || winner === null) return notFound;
        return now.value.equals(saved) ? winner : new TextChangedError(textVersion(now.value.toString('utf8')));
      }
    } catch (error) {
      if (disk.hasFailed) return notFound;
      if (!disk.isWritten) throw error;
      this.logger?.warn('The text was saved but the database did not confirm it', { error, projectId: projectId.value, documentId: document.id.value });
      return new ApplyOutcomeUnknownError();
    }
    return (await this.storeContentId(updated, projectId)) ?? updated;
  }

  /**
   * Stores the document's new content id once its text is written. The text is in place by then, so a
   * failure is not reported as a failed save: the outcome is unknown, and sending the same text again
   * confirms it.
   *
   * @returns Null once stored; "outcome unknown", logged, when it could not be.
   */
  private async storeContentId(updated: Document, projectId: ProjectId): Promise<ApplyOutcomeUnknownError | null> {
    try {
      await this.documentRepo.save(updated);
      return null;
    } catch (error) {
      this.logger?.warn('The text was saved but its new content version could not be stored', {
        error,
        projectId: projectId.value,
        documentId: updated.id.value,
      });
      return new ApplyOutcomeUnknownError();
    }
  }

  /**
   * Offers the saved text to the collaboration server until it confirms it, at most
   * {@link SAVE_HAND_OFF_ATTEMPTS} times. A try whose answer was lost may have landed; offering the same
   * text again is harmless and confirms it, since the collaboration server takes a text it holds already
   * whatever version the save was made against. A text that moved on is not tried again; after a try whose
   * answer was lost, it may hold that try, so the outcome is then unknown.
   *
   * @returns Null once a try was confirmed; "text changed" when the live text moved on from `baseVersion`,
   *   nothing written; "unavailable" when every try was refused, so nothing was written; "outcome unknown"
   *   when some try may have landed. Either of the last two is logged.
   */
  private async handOff(
    saver: CollaborativeContentSaver,
    projectId: ProjectId,
    document: Document,
    saved: Buffer,
    baseVersion: string | undefined,
  ): Promise<CollaborativeDocumentUnavailableError | TextChangedError | ApplyOutcomeUnknownError | null> {
    let lost = false;
    for (let attempt = 1; attempt <= SAVE_HAND_OFF_ATTEMPTS; attempt += 1) {
      const taken = await saver.saveContent(projectId, document.yjsStateId, saved.toString('utf8'), baseVersion);
      if (taken.success) return null;
      // A text that moved on after a try whose answer was lost may hold that try: it is not "nothing saved".
      if (taken.error instanceof TextChangedError && !lost) return taken.error;
      if (taken.error instanceof TextChangedError) break;
      if (taken.error instanceof ApplyOutcomeUnknownError) lost = true;
    }
    const details = { attempts: SAVE_HAND_OFF_ATTEMPTS, projectId: projectId.value, documentId: document.id.value };
    if (lost) {
      this.logger?.warn('The collaboration server may have taken the save, but no answer confirmed it', details);
      return new ApplyOutcomeUnknownError();
    }
    this.logger?.warn('The collaboration server could not take the save; nothing was written', details);
    return new CollaborativeDocumentUnavailableError();
  }
}
