import { Document } from '../../../src/entities/document';
import { DocumentId } from '../../../src/value-objects/ids/document-id';
import { FileNodeId } from '../../../src/value-objects/ids/file-node-id';
import { YjsStateId } from '../../../src/value-objects/ids/yjs-state-id';
import { DocumentRepository } from '../../../src/ports/file-tree/document.repository';
import { ContentId } from '../../../src/value-objects/ids/content-id';
import { FileNodeRepository } from '../../../src/ports/file-tree/file-node.repository';
import { FilePath } from '../../../src/value-objects/files/file-path';
import type { StagedFile } from '../../../src/ports/storage/project-file-store';

/** In-memory implementation of DocumentRepository for use in tests. */
export class InMemoryDocumentRepository implements DocumentRepository {
  /** Takes the tree that knows each file's path, for a test whose staged bytes have to land there. */
  constructor(private readonly fileNodes?: Pick<FileNodeRepository, 'findById'>) {}

  private readonly storage = new Map<string, Document>();
  // The replacement under way for each document, which the next one waits for, as for a row lock.
  private readonly held = new Map<string, Promise<unknown>>();

  /** Returns the document with the given ID, or null if not found. */
  async findById(id: DocumentId): Promise<Document | null> {
    return this.storage.get(id.value) ?? null;
  }

  /** Returns the document associated with the given file node ID, or null if not found. */
  async findByFileNodeId(fileNodeId: FileNodeId): Promise<Document | null> {
    for (const document of this.storage.values()) {
      if (document.fileNodeId.value === fileNodeId.value) {
        return document;
      }
    }
    return null;
  }

  /** Returns all documents whose file node ID is in the provided list. */
  async findByFileNodeIds(fileNodeIds: FileNodeId[]): Promise<Document[]> {
    const ids = new Set(fileNodeIds.map((id) => id.value));
    return [...this.storage.values()].filter((document) =>
      ids.has(document.fileNodeId.value),
    );
  }

  /** Stores a document in memory, overwriting any existing entry with the same ID. */
  async save(document: Document): Promise<void> {
    this.storage.set(document.id.value, document);
  }

  /**
   * Stages, places and stores the record while the stored content id is the expected one, one replacement of
   * a document at a time, as the database's row lock serializes them.
   */
  async replaceIfContentId(document: Document, expectedContentId: ContentId, stage: (path: FilePath) => Promise<StagedFile>): Promise<boolean> {
    const key = document.id.value;
    const before = this.held.get(key) ?? Promise.resolve();
    const swap = before.then(async () => {
      if (!this.storage.get(key)?.contentId.equals(expectedContentId)) return false;
      const node = await this.fileNodes?.findById(document.fileNodeId);
      const staged = await stage(node?.path ?? FilePath.create('/unrecorded'));
      const placed = await staged.place();
      this.storage.set(key, document);
      await placed.keep();
      return true;
    });
    this.held.set(key, swap.catch(() => undefined));
    return swap;
  }

  /** Removes the document with the given ID from memory. */
  async delete(id: DocumentId): Promise<void> {
    this.storage.delete(id.value);
  }

  /** Removes every one of the given ids from memory. */
  async deleteMany(ids: readonly DocumentId[]): Promise<void> {
    for (const id of ids) this.storage.delete(id.value);
  }

  /** Returns the document whose yjsStateId matches, or null if not found. */
  async findByYjsStateId(yjsStateId: YjsStateId): Promise<Document | null> {
    for (const document of this.storage.values()) {
      if (document.yjsStateId.value === yjsStateId.value) {
        return document;
      }
    }
    return null;
  }
}
