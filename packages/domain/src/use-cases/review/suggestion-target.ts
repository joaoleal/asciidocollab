import type { ReviewComment } from '../../entities/review-comment';
import type { DocumentRepository } from '../../ports/file-tree/document.repository';
import type { FileNodeRepository } from '../../ports/file-tree/file-node.repository';
import type { DocumentId } from '../../value-objects/ids/document-id';
import type { FileNodeId } from '../../value-objects/ids/file-node-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import { remembered } from './review-names';

/** The file a suggestion changes, or the one it would create. */
export interface SuggestionTarget {
  /** The file; null for one the suggestion would create. */
  readonly fileNodeId: FileNodeId | null;
  /** Its project path, without a leading slash. */
  readonly path: string;
}

/** The stores a suggestion's file is found in. */
export interface SuggestionTargetDependencies {
  /** The document a text suggestion is in. */
  readonly documents: Pick<DocumentRepository, 'findById'>;
  /** The file tree. */
  readonly fileNodes: Pick<FileNodeRepository, 'findById'>;
}

/**
 * Prepares finding the file of each suggestion of one list, reading each document and file once. A text
 * suggestion is about its document's file, a binary replacement about the file it names, and a new file
 * about the path it would take.
 *
 * @param dependencies - The documents and the file tree.
 * @param projectId - The project every suggestion of the list is in; a file of another one is no target.
 * @returns Finds a suggestion's file, or null once that file is gone.
 */
export function suggestionTargets(
  dependencies: SuggestionTargetDependencies,
  projectId: ProjectId,
): (item: Pick<ReviewComment, 'documentId' | 'suggestion'>) => Promise<SuggestionTarget | null> {
  const fileOf = remembered(async (fileNodeId: FileNodeId): Promise<SuggestionTarget | null> => {
    const node = await dependencies.fileNodes.findById(fileNodeId);
    if (node === null || node.type.value !== 'file' || !node.projectId.equals(projectId)) return null;
    return { fileNodeId: node.id, path: node.path.value.replace(/^\/+/, '') };
  });
  const documentFile = remembered(async (documentId: DocumentId): Promise<SuggestionTarget | null> => {
    const document = await dependencies.documents.findById(documentId);
    return document === null ? null : fileOf(document.fileNodeId);
  });
  return async ({ documentId, suggestion }) => {
    if (suggestion?.operation === 'CREATE_FILE' || suggestion?.operation === 'ADD_BINARY') {
      return suggestion.targetPath === null ? null : { fileNodeId: null, path: suggestion.targetPath };
    }
    if (suggestion?.operation === 'REPLACE_BINARY') return suggestion.targetFileNodeId === null ? null : fileOf(suggestion.targetFileNodeId);
    return documentId === null ? null : documentFile(documentId);
  };
}
