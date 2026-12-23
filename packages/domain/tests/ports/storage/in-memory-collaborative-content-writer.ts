import { CollaborativeContentReader } from '../../../src/ports/storage/collaborative-content-reader';
import { CollaborativeContentWriter } from '../../../src/ports/storage/collaborative-content-writer';
import { CollaborativeContentSaver } from '../../../src/ports/storage/collaborative-content-saver';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { YjsStateId } from '../../../src/value-objects/ids/yjs-state-id';
import { Result } from '../../../src/types/result';

/**
 * In-memory {@link CollaborativeContentWriter}, {@link CollaborativeContentReader} and
 * {@link CollaborativeContentSaver} for domain tests:
 * the live text of every document, as the collaboration server holds it. It models the OUTCOME of a
 * landing: `replaceContent` makes the live text `targetContent`, followed by whatever was typed at its
 * end beyond `baseContent` ({@link typeAtEnd}). How a change is woven into text typed elsewhere is the
 * real collaboration server's concern. `saveContent` makes the live text the saved one and records what
 * the collaboration server wrote into the file ({@link savedFileFor}).
 */
export class InMemoryCollaborativeContentWriter
  implements CollaborativeContentWriter, CollaborativeContentReader, CollaborativeContentSaver
{
  private readonly documents = new Map<string, string>();
  private readonly savedFiles = new Map<string, string>();
  private nextFailure: Error | undefined;
  private nextReadFailure: Error | undefined;
  private saveFailures: Error[] = [];
  /** How many times `saveContent` was called, failed calls included. */
  saveAttempts = 0;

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

  /** What `saveContent` last wrote into a document's file, for assertions. `undefined` when nothing was. */
  savedFileFor(projectId: ProjectId, yjsStateId: YjsStateId): string | undefined {
    return this.savedFiles.get(key(projectId, yjsStateId));
  }

  /** Force the next `count` `saveContent` calls to fail with `error`, each landing nothing. */
  failNextSaves(count: number, error: Error): void {
    this.saveFailures = Array.from({ length: count }, () => error);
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

  async saveContent(projectId: ProjectId, yjsStateId: YjsStateId, content: string): Promise<Result<void, Error>> {
    this.saveAttempts += 1;
    const failure = this.saveFailures.shift();
    if (failure !== undefined) return { success: false, error: failure };
    this.documents.set(key(projectId, yjsStateId), content);
    this.savedFiles.set(key(projectId, yjsStateId), content);
    return { success: true, value: undefined };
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
