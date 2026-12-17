import { withUnixLineEndings } from '@asciidocollab/asciidoc-core';
import { UserId } from '../../value-objects/ids/user-id';
import { ProjectId } from '../../value-objects/ids/project-id';
import { FileNodeId } from '../../value-objects/ids/file-node-id';
import { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import { FileNodeRepository } from '../../ports/file-tree/file-node.repository';
import { DocumentRepository } from '../../ports/file-tree/document.repository';
import { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import { CollaborativeContentReader } from '../../ports/storage/collaborative-content-reader';
import { CollaborativeContentWriter } from '../../ports/storage/collaborative-content-writer';
import type { LineBreakRecovery, LineBreakRecoveryStore, LineBreakVerdict } from '../../ports/storage/line-break-recovery-store';
import { Logger } from '../../ports/observability/logger';
import { PermissionDeniedError } from '../../errors/common/permission-denied';
import { FileNodeNotFoundError } from '../../errors/file-tree/file-node-not-found';
import { LineBreakRecoveryNotFoundError } from '../../errors/content/line-break-recovery-not-found';
import { ContentChangedSinceShownError } from '../../errors/content/content-changed-since-shown';
import { LiveContentUnavailableError } from '../../errors/project/live-content-unavailable';
import { DomainError } from '../../errors/domain-error';
import { Result } from '../../types/result';
import { RequestContext } from '../../types/request-context';
import { recordAuditSuccess, recordAuthorizationDenial } from '../audit-recording';
import { requireMemberAndFileNode } from './content-helpers';
import { AUDIT_LINE_BREAK_TEXT_RESTORED, AUDIT_LINE_BREAK_TEXT_REVIEWED } from '../../audit-actions';
import type { FileNode } from '../../entities/file-node';
import type { Document } from '../../entities/document';

/** A file of a project whose text was corrected for misplaced line breaks and that nobody has looked at yet. */
export interface LineBreakRecoveryListing {
  /** The file. */
  readonly fileNodeId: string;
  /** Its path in the project, as its file tree shows it. */
  readonly path: string;
  /** What the correction found. */
  readonly verdict: LineBreakVerdict;
  /** When the file was corrected. */
  readonly recordedAt: Date;
}

/** The repositories every line break recovery use case reads. */
export interface LineBreakRecoveryRepositories {
  /** Answers who may do what in a project. */
  readonly projectMemberRepo: ProjectMemberRepository;
  /** Finds files and their paths. */
  readonly fileNodeRepo: FileNodeRepository;
  /** Finds the shared document behind a file. */
  readonly documentRepo: DocumentRepository;
  /** The copies kept before each correction. */
  readonly recoveryStore: LineBreakRecoveryStore;
}

/** Finds a file of the project that a member asks about, its document and its kept copy. */
async function findRecovery(
  repos: LineBreakRecoveryRepositories,
  actorId: UserId,
  projectId: ProjectId,
  fileNodeId: FileNodeId,
): Promise<Result<{ fileNode: FileNode; document: Document; recovery: LineBreakRecovery }, DomainError>> {
  const access = await requireMemberAndFileNode(repos.projectMemberRepo, repos.fileNodeRepo, projectId, actorId, fileNodeId);
  if (!access.success) return access;
  const document = await repos.documentRepo.findByFileNodeId(fileNodeId);
  if (!document) return { success: false, error: new FileNodeNotFoundError(fileNodeId.value) };
  const recovery = await repos.recoveryStore.load(projectId, document.yjsStateId);
  if (!recovery) return { success: false, error: new LineBreakRecoveryNotFoundError(fileNodeId.value) };
  return { success: true, value: { fileNode: access.fileNode, document, recovery } };
}

/** Lets only those who may write the file through; records the refusal of anybody else. */
async function requireWriter(
  repos: LineBreakRecoveryRepositories,
  auditLogRepo: AuditLogRepository,
  actorId: UserId,
  projectId: ProjectId,
  fileNodeId: FileNodeId,
  context: RequestContext | undefined,
  logger: Logger | undefined,
): Promise<Result<void, DomainError>> {
  const membership = await repos.projectMemberRepo.findByCompositeKey(projectId, actorId);
  const role = membership?.role.value;
  if (role === 'owner' || role === 'editor') return { success: true, value: undefined };
  await recordAuthorizationDenial(auditLogRepo, {
    actorId,
    projectId,
    resourceType: 'FileNode',
    resourceId: fileNodeId.value,
    reason: 'not_authorized',
    context,
  }, logger);
  return { success: false, error: new PermissionDeniedError() };
}

/**
 * Lists the files of a project whose text was corrected for misplaced line breaks and that nobody has
 * said are right since, so that every member learns which ones to look at.
 */
export class ListLineBreakRecoveriesUseCase {
  /** @param repos - Where members, files, documents and kept copies are found. */
  constructor(private readonly repos: LineBreakRecoveryRepositories) {}

  /**
   * Lists the files still to look at.
   *
   * @param actorId - The member asking.
   * @param projectId - The project the file belongs to, which every lookup is confined to.
   * @returns The files, by path; `PermissionDeniedError` for somebody who is not a member.
   * @throws {Error} When the kept copies cannot be read.
   */
  async execute(actorId: UserId, projectId: ProjectId): Promise<Result<LineBreakRecoveryListing[], DomainError>> {
    const member = await this.repos.projectMemberRepo.findByCompositeKey(projectId, actorId);
    if (!member) return { success: false, error: new PermissionDeniedError() };
    const listings: LineBreakRecoveryListing[] = [];
    for (const { yjsStateId, recovery } of await this.repos.recoveryStore.list(projectId)) {
      if (recovery.reviewedAt !== null) continue;
      const document = await this.repos.documentRepo.findByYjsStateId(yjsStateId);
      const fileNode = document && (await this.repos.fileNodeRepo.findById(document.fileNodeId));
      // A file deleted since has nothing left to look at.
      if (!fileNode || fileNode.projectId.value !== projectId.value) continue;
      listings.push({ fileNodeId: fileNode.id.value, path: fileNode.path.value, verdict: recovery.verdict, recordedAt: recovery.recordedAt });
    }
    return { success: true, value: listings.toSorted((left, right) => left.path.localeCompare(right.path)) };
  }
}

/** Reads the copy kept of one file before its line breaks were corrected, for a member to compare. */
export class GetLineBreakRecoveryUseCase {
  /** @param repos - Where members, files, documents and kept copies are found. */
  constructor(private readonly repos: LineBreakRecoveryRepositories) {}

  /**
   * Reads the copy.
   *
   * @param actorId - The member asking.
   * @param projectId - The project the file belongs to, which every lookup is confined to.
   * @param fileNodeId - The file whose kept copy is meant.
   * @returns The copy; `PermissionDeniedError`, `FileNodeNotFoundError`, or
   *   `LineBreakRecoveryNotFoundError` for a file that was never corrected.
   * @throws {Error} When the copy cannot be read.
   */
  async execute(actorId: UserId, projectId: ProjectId, fileNodeId: FileNodeId): Promise<Result<LineBreakRecovery, DomainError>> {
    const found = await findRecovery(this.repos, actorId, projectId, fileNodeId);
    return found.success ? { success: true, value: found.value.recovery } : found;
  }
}

/** What an editor confirmed when restoring a text. */
export interface RestoreLineBreakTextInput {
  /** The text the file is to hold, as the comparison showed it. */
  readonly text: string;
  /** The text the file held when the comparison was shown. */
  readonly shownCurrent: string;
}

/**
 * Puts a text an editor chose from the comparison into a file corrected for misplaced line breaks: the
 * text it was first opened with, the one it was saved with, the one from git's history, or back the one
 * an earlier restore replaced.
 *
 * It refuses when the file no longer holds what the editor was shown, so nothing is destroyed that the
 * editor never saw, and it keeps the text it replaces, so the restore can be taken back.
 */
export class RestoreLineBreakTextUseCase {
  /**
   * @param repos - Where members, files, documents and kept copies are found.
   * @param contentReader - Reads what the file holds right now.
   * @param contentWriter - Puts the text into the shared document, which writes the file.
   * @param auditLogRepo - Records the restore and every refusal of it.
   * @param logger - Where a failure to record is reported.
   */
  constructor(
    private readonly repos: LineBreakRecoveryRepositories,
    private readonly contentReader: CollaborativeContentReader,
    private readonly contentWriter: CollaborativeContentWriter,
    private readonly auditLogRepo: AuditLogRepository,
    private readonly logger?: Logger,
  ) {}

  /**
   * Restores the text.
   *
   * @param actorId - The editor restoring.
   * @param projectId - The project the file belongs to, which every lookup is confined to.
   * @param fileNodeId - The file whose kept copy is meant.
   * @param input - The text to restore and the one the editor was shown.
   * @param context - The request, for the audit record.
   * @returns Nothing on success; `PermissionDeniedError`, `FileNodeNotFoundError`,
   *   `LineBreakRecoveryNotFoundError`, `ContentChangedSinceShownError`, or
   *   `LiveContentUnavailableError` when the collaboration server cannot be reached.
   * @throws {Error} When the kept copy cannot be read or written.
   */
  async execute(
    actorId: UserId,
    projectId: ProjectId,
    fileNodeId: FileNodeId,
    input: RestoreLineBreakTextInput,
    context?: RequestContext,
  ): Promise<Result<void, DomainError>> {
    const found = await findRecovery(this.repos, actorId, projectId, fileNodeId);
    if (!found.success) return found;
    const allowed = await requireWriter(this.repos, this.auditLogRepo, actorId, projectId, fileNodeId, context, this.logger);
    if (!allowed.success) return allowed;
    const { fileNode, document, recovery } = found.value;

    const live = await this.contentReader.readContent(projectId, document.yjsStateId);
    if (!live.success || live.value === null) {
      return { success: false, error: new LiveContentUnavailableError(fileNode.path.value) };
    }
    const current = withUnixLineEndings(live.value);
    if (current !== withUnixLineEndings(input.shownCurrent)) {
      return { success: false, error: new ContentChangedSinceShownError() };
    }
    // The copy comes first: once the text is replaced, it is the only place the earlier one is kept.
    await this.repos.recoveryStore.save(projectId, document.yjsStateId, { ...recovery, replaced: current });
    const written = await this.contentWriter.replaceContent(projectId, document.yjsStateId, withUnixLineEndings(input.text), current);
    if (!written.success) return { success: false, error: new LiveContentUnavailableError(fileNode.path.value) };

    await recordAuditSuccess(this.auditLogRepo, {
      actorId,
      projectId,
      action: AUDIT_LINE_BREAK_TEXT_RESTORED,
      resourceType: 'FileNode',
      resourceId: fileNodeId.value,
      metadata: { verdict: recovery.verdict },
      context,
    }, this.logger);
    return { success: true, value: undefined };
  }
}

/**
 * Records that an editor looked at a file corrected for misplaced line breaks and found its text right,
 * so that it is no longer listed. The kept copy stays.
 */
export class MarkLineBreakRecoveryReviewedUseCase {
  /**
   * @param repos - Where members, files, documents and kept copies are found.
   * @param auditLogRepo - Records the review and every refusal of it.
   * @param logger - Where a failure to record is reported.
   */
  constructor(
    private readonly repos: LineBreakRecoveryRepositories,
    private readonly auditLogRepo: AuditLogRepository,
    private readonly logger?: Logger,
  ) {}

  /**
   * Records the review.
   *
   * @param actorId - The editor.
   * @param projectId - The project the file belongs to, which every lookup is confined to.
   * @param fileNodeId - The file whose kept copy is meant.
   * @param context - The request, for the audit record.
   * @returns Nothing on success; `PermissionDeniedError`, `FileNodeNotFoundError` or
   *   `LineBreakRecoveryNotFoundError`.
   * @throws {Error} When the kept copy cannot be read or written.
   */
  async execute(actorId: UserId, projectId: ProjectId, fileNodeId: FileNodeId, context?: RequestContext): Promise<Result<void, DomainError>> {
    const found = await findRecovery(this.repos, actorId, projectId, fileNodeId);
    if (!found.success) return found;
    const allowed = await requireWriter(this.repos, this.auditLogRepo, actorId, projectId, fileNodeId, context, this.logger);
    if (!allowed.success) return allowed;
    const { document, recovery } = found.value;
    await this.repos.recoveryStore.save(projectId, document.yjsStateId, { ...recovery, reviewedAt: new Date() });
    await recordAuditSuccess(this.auditLogRepo, {
      actorId,
      projectId,
      action: AUDIT_LINE_BREAK_TEXT_REVIEWED,
      resourceType: 'FileNode',
      resourceId: fileNodeId.value,
      metadata: { verdict: recovery.verdict },
      context,
    }, this.logger);
    return { success: true, value: undefined };
  }
}
