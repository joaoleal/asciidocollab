import { DocumentId } from '../value-objects/ids/document-id';
import { FileNodeId } from '../value-objects/ids/file-node-id';
import { ContentId } from '../value-objects/ids/content-id';
import { YjsStateId } from '../value-objects/ids/yjs-state-id';
import { MimeType } from '../value-objects/files/mime-type';
import { Timestamps } from '../value-objects/common/timestamps';
import { documentMimeType } from '../value-objects/files/project-file-kind';

/**
 * Represents a single AsciiDoc document within a project.
 *
 * A Document pairs an immutable content snapshot (contentId) with a mutable
 * Yjs collaborative-editing state (yjsStateId). These two identifiers must
 * always point to distinct resources.
 *
 * @invariant `contentId` and `yjsStateId` must not point to the same UUID.
 * @invariant `mimeType` is one of the text types the app shows (`documentMimeType`), so that no writer,
 *   and no row stored before the rule, can have a document served as a page.
 */
export class Document {
  /** The media type the document is stored and served with, e.g. `text/asciidoc`. */
  public readonly mimeType: MimeType;

  /**
   * @param id - Unique identifier for this document.
   * @param fileNodeId - The file-tree node that this document is attached to.
   * @param contentId - Identifier of the immutable content resource; differs from `yjsStateId`.
   * @param yjsStateId - Identifier of the mutable Yjs collaborative-editing state; differs from `contentId`.
   * @param mimeType - The type the document arrived with; any type outside the ones a document may have
   *   is recorded as `text/plain`.
   * @param timestamps - Creation and last-update timestamps. Defaults to the current time.
   * @throws {Error} If `contentId` and `yjsStateId` point to the same UUID.
   */
  constructor(
    public readonly id: DocumentId,
    public readonly fileNodeId: FileNodeId,
    public readonly contentId: ContentId,
    public readonly yjsStateId: YjsStateId,
    mimeType: MimeType,
    public readonly timestamps: Timestamps = new Timestamps(),
  ) {
    const recorded = documentMimeType(mimeType.value);
    this.mimeType = recorded === mimeType.value ? mimeType : MimeType.create(recorded);
    if (this.contentId.value === this.yjsStateId.value) {
      throw new Error('contentId and yjsStateId must be distinct');
    }
  }

  /** @returns A defensive copy of the creation date. */
  get createdAt(): Date {
    return this.timestamps.createdAt;
  }

  /** @returns A defensive copy of the last-update date. */
  get updatedAt(): Date {
    return this.timestamps.updatedAt;
  }
}
