import { PrismaClient } from '@prisma/client';
import { Document, DocumentId, FileNodeId, ContentId, YjsStateId, MimeType, Timestamps, DocumentRepository } from '@asciidocollab/domain';
import type { FilePath, StagedFile } from '@asciidocollab/domain';
import pino from 'pino';
import { DEFAULT_REPLACE_HOLD, replaceWhileMatched } from './replace-while-matched';
import type { ReplaceHold } from './replace-while-matched';

const logger = pino({ name: 'prisma-document-repository' });

/**
 * Prisma-backed implementation of the `DocumentRepository` interface.
 * Maps between domain `Document` entities and the `Document` database table.
 * Documents have a one-to-one relationship with `FileNode` via `fileNodeId`.
 */
export class PrismaDocumentRepository implements DocumentRepository {
  /** Creates a new PrismaDocumentRepository. */
  constructor(
    /** The Prisma client used for database operations. */
    private readonly prisma: PrismaClient,
    /** How long a conditional replacement may hold its row. */
    private readonly hold: ReplaceHold = DEFAULT_REPLACE_HOLD,
  ) {}

  /**
   * @param id - The unique identifier of the document.
   * @returns The document if found, null otherwise.
   */
  async findById(id: DocumentId): Promise<Document | null> {
    const record = await this.prisma.document.findUnique({ where: { id: id.value } });
    return record ? toDomainDocument(record) : null;
  }

  /**
   * @param fileNodeId - The file node ID associated with the document.
   * @returns The document if a mapping exists, null otherwise.
   */
  async findByFileNodeId(fileNodeId: FileNodeId): Promise<Document | null> {
    const record = await this.prisma.document.findUnique({ where: { fileNodeId: fileNodeId.value } });
    return record ? toDomainDocument(record) : null;
  }

  /**
   * @param fileNodeIds - The file node IDs to look up documents for.
   * @returns All documents matching any of the given file node IDs.
   */
  async findByFileNodeIds(fileNodeIds: FileNodeId[]): Promise<Document[]> {
    const records = await this.prisma.document.findMany({
      where: { fileNodeId: { in: fileNodeIds.map((id) => id.value) } },
    });
    return records.map(toDomainDocument);
  }

  /**
   * Creates or updates a document. Uses upsert so the same method
   * handles both insert and update.
   * 
   * @param document - The document entity to persist.
   */
  async save(document: Document): Promise<void> {
    await this.prisma.document.upsert({
      where: { id: document.id.value },
      create: toPersistenceDocument(document),
      update: toPersistenceDocument(document),
    });
  }

  /**
   * Matches the row on the content id the writer read in a conditional update, which locks it, and stages and
   * places the file's new bytes while it is locked, as an asset is replaced on its digest; a writer in another
   * API process waits for the same lock and is then refused.
   *
   * @param document - The record as it should be stored, with the new content id.
   * @param expectedContentId - The content id the writer read.
   * @param stage - Writes the new bytes beside the file.
   * @returns Whether the record was replaced.
   * @throws {Error} Whatever `stage` throws, or a database failure; the record and the bytes are then as they were.
   */
  async replaceIfContentId(document: Document, expectedContentId: ContentId, stage: (path: FilePath) => Promise<StagedFile>): Promise<boolean> {
    const { id, fileNodeId, contentId, updatedAt } = toPersistenceDocument(document);
    return replaceWhileMatched(
      this.prisma,
      this.hold,
      fileNodeId,
      async (transaction) => {
        const { count } = await transaction.document.updateMany({ where: { id, contentId: expectedContentId.value }, data: { contentId, updatedAt } });
        return count > 0;
      },
      stage,
      (error) => logger.warn({ err: error, documentId: id }, 'The saved bytes were committed but their old copy could not be dropped; a backup is left beside the file'),
    );
  }

  /**
   * @param id - The unique identifier of the document to delete.
   */
  async delete(id: DocumentId): Promise<void> {
    await this.prisma.document.deleteMany({ where: { id: id.value } });
  }

  /**
   * @param ids - The documents to delete, in one statement.
   */
  async deleteMany(ids: readonly DocumentId[]): Promise<void> {
    await this.prisma.document.deleteMany({ where: { id: { in: ids.map((id) => id.value) } } });
  }

  /**
   * @param yjsStateId - The Yjs state identifier to look up.
   * @returns The matching document, or null if not found.
   */
  async findByYjsStateId(yjsStateId: YjsStateId): Promise<Document | null> {
    const record = await this.prisma.document.findFirst({
      where: { yjsStateId: yjsStateId.value },
    });
    return record ? toDomainDocument(record) : null;
  }
}

type DocumentRecord = {
  id: string; fileNodeId: string; contentId: string;
  yjsStateId: string; mimeType: string; createdAt: Date; updatedAt: Date;
};

function toDomainDocument(record: DocumentRecord): Document {
  return new Document(
    DocumentId.create(record.id),
    FileNodeId.create(record.fileNodeId),
    ContentId.create(record.contentId),
    YjsStateId.create(record.yjsStateId),
    MimeType.create(record.mimeType),
    new Timestamps(record.createdAt, record.updatedAt),
  );
}

function toPersistenceDocument(document: Document): DocumentRecord {
  return {
    id: document.id.value,
    fileNodeId: document.fileNodeId.value,
    contentId: document.contentId.value,
    yjsStateId: document.yjsStateId.value,
    mimeType: document.mimeType.value,
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
  };
}
