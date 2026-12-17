import { CollaborativeContentReader } from '../../../src/ports/storage/collaborative-content-reader';
import { CollaborativeContentWriter } from '../../../src/ports/storage/collaborative-content-writer';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { YjsStateId } from '../../../src/value-objects/ids/yjs-state-id';
import { Result } from '../../../src/types/result';

/**
 * In-memory {@link CollaborativeContentWriter} and {@link CollaborativeContentReader} for domain tests:
 * the live text of every document, as the collaboration server holds it. It models the OUTCOME of a
 * landing: `replaceContent` makes the live text `targetContent`, followed by whatever was typed at its
 * end beyond `baseContent` ({@link typeAtEnd}). How a change is woven into text typed elsewhere is the
 * real collaboration server's concern.
 */
export class InMemoryCollaborativeContentWriter implements CollaborativeContentWriter, CollaborativeContentReader {
  private readonly documents = new Map<string, string>();
  private nextFailure: Error | undefined;
  private nextReadFailure: Error | undefined;

  /** Read a document's live content, for assertions. `undefined` when there is none. */
  contentFor(projectId: ProjectId, yjsStateId: YjsStateId): string | undefined {
    return this.documents.get(key(projectId, yjsStateId));
  }

  /** Opens a document holding `content`, and types `text` at its end. */
  typeAtEnd(projectId: ProjectId, yjsStateId: YjsStateId, content: string, text: string): void {
    this.documents.set(key(projectId, yjsStateId), content + text);
  }

  /** Force the next `replaceContent` call to fail with `error` instead of landing content. One-shot. */
  failNext(error: Error): void {
    this.nextFailure = error;
  }

  /** Force the next `readContent` call to fail with `error`. One-shot. */
  failNextRead(error: Error): void {
    this.nextReadFailure = error;
  }

  async readContent(projectId: ProjectId, yjsStateId: YjsStateId): Promise<Result<string | null, Error>> {
    if (this.nextReadFailure) {
      const error = this.nextReadFailure;
      this.nextReadFailure = undefined;
      return { success: false, error };
    }
    return { success: true, value: this.documents.get(key(projectId, yjsStateId)) ?? null };
  }

  async replaceContent(
    projectId: ProjectId,
    yjsStateId: YjsStateId,
    targetContent: string,
    baseContent?: string,
  ): Promise<Result<void, Error>> {
    if (this.nextFailure) {
      const error = this.nextFailure;
      this.nextFailure = undefined;
      return { success: false, error };
    }
    const live = this.documents.get(key(projectId, yjsStateId));
    const typed = baseContent !== undefined && live?.startsWith(baseContent) ? live.slice(baseContent.length) : '';
    this.documents.set(key(projectId, yjsStateId), targetContent + typed);
    return { success: true, value: undefined };
  }
}

function key(projectId: ProjectId, yjsStateId: YjsStateId): string {
  return `${projectId.value}/${yjsStateId.value}`;
}
