import { FilePath } from '@asciidocollab/domain';
import type { ContentId, Document, DocumentId, DocumentRepository, FileNodeId, StagedFile, YjsStateId } from '@asciidocollab/domain';

/**
 * A local, minimal in-memory `DocumentRepository` fake for this app's tests. See
 * `in-memory-git-operation-repository.ts`'s class docs for why this app keeps its own fakes
 * rather than reusing `packages/domain/tests`'.
 */
export class InMemoryDocumentRepository implements DocumentRepository {
  private readonly storage = new Map<string, Document>();

  async findById(id: DocumentId): Promise<Document | null> {
    return this.storage.get(id.value) ?? null;
  }

  async findByFileNodeId(fileNodeId: FileNodeId): Promise<Document | null> {
    for (const document of this.storage.values()) {
      if (document.fileNodeId.value === fileNodeId.value) return document;
    }
    return null;
  }

  async findByFileNodeIds(fileNodeIds: FileNodeId[]): Promise<Document[]> {
    const ids = new Set(fileNodeIds.map((id) => id.value));
    return [...this.storage.values()].filter((document) => ids.has(document.fileNodeId.value));
  }

  async save(document: Document): Promise<void> {
    this.storage.set(document.id.value, document);
  }

  /** Stages, places and stores the record while the stored content id is the expected one, as the row lock would. */
  async replaceIfContentId(document: Document, expectedContentId: ContentId, stage: (path: FilePath) => Promise<StagedFile>): Promise<boolean> {
    if (!this.storage.get(document.id.value)?.contentId.equals(expectedContentId)) return false;
    const staged = await stage(FilePath.create('/unrecorded'));
    const placed = await staged.place();
    this.storage.set(document.id.value, document);
    await placed.keep();
    return true;
  }

  async delete(id: DocumentId): Promise<void> {
    this.storage.delete(id.value);
  }

  async deleteMany(ids: readonly DocumentId[]): Promise<void> {
    for (const id of ids) this.storage.delete(id.value);
  }

  async findByYjsStateId(yjsStateId: YjsStateId): Promise<Document | null> {
    for (const document of this.storage.values()) {
      if (document.yjsStateId.value === yjsStateId.value) return document;
    }
    return null;
  }
}
