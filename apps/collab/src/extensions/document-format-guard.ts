import type { Extension, onConnectPayload } from '@hocuspocus/server';
import {
  COLLAB_DOCUMENT_FORMAT,
  COLLAB_DOCUMENT_FORMAT_PARAMETER,
  COLLAB_REFUSED_OUTDATED_CLIENT,
  isPresenceRoom,
} from '@asciidocollab/shared';

/**
 * Refuses a page that does not edit in the server's document format, before anything else looks at
 * its connection.
 *
 * A page loaded before the update counts positions in a shared text the way the earlier code did; one of
 * its edits would land in the wrong place, so none may reach a document. Hocuspocus drops every message a
 * refused connection queued while it waited for the answer, and the page is told why. Presence rooms are
 * let through: they carry no text.
 */
export class DocumentFormatGuardExtension implements Extension {
  /** Runs before every other extension, so a refused page reserves no slot and opens no session. */
  readonly priority = 1000;

  /**
   * Turns away a content-room connection whose page names no format, or another one.
   *
   * @param payload - The connection's room and the parameters on its socket URL.
   * @returns Nothing; resolving accepts the connection as far as the format is concerned.
   * @throws {object} The close reason {@link COLLAB_REFUSED_OUTDATED_CLIENT} when the page edits in another format.
   */
  async onConnect({ documentName, requestParameters }: onConnectPayload): Promise<void> {
    if (isPresenceRoom(documentName)) return;
    if (requestParameters.get(COLLAB_DOCUMENT_FORMAT_PARAMETER) === COLLAB_DOCUMENT_FORMAT) return;
    throw { code: 1008, reason: COLLAB_REFUSED_OUTDATED_CLIENT };
  }
}
