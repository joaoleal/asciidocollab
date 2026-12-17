import type { beforeUnloadDocumentPayload } from '@hocuspocus/server';

/**
 * Keeps a late unload from taking a room away from the people in it.
 *
 * Hocuspocus unloads a closed room twice: at once, and again from a timer. When somebody opens the room
 * in between, the timer finds the closed document unused and removes the room's entry, which by then is
 * the newly opened document. The next one to open the room, a git landing included, would get a second
 * copy; the two never see each other's edits, and the one saved last wins.
 */
export class UnloadGuardExtension {
  /**
   * Stops the unload of a document that is not the room's current one.
   *
   * @param payload - The document to unload, and the server it lives on.
   * @throws {Error} When another document has taken its place; Hocuspocus then leaves the room alone.
   */
  async beforeUnloadDocument({ instance, documentName, document }: beforeUnloadDocumentPayload): Promise<void> {
    if (instance.documents.get(documentName) !== document) {
      throw new Error('The room has been opened again since.');
    }
  }
}
