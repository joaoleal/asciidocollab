import type { FastifyReply } from 'fastify';
import { DOCUMENT_MEDIA_TYPES, mediaTypeEssence } from '@asciidocollab/domain';
import { buildAttachmentDisposition, sanitizeContentDispositionFilename } from './sanitize-filename';

/** The SVG media type. */
export const SVG_MEDIA_TYPE = 'image/svg+xml';

/** Lets an SVG draw with its own inline styles and nothing else: no script, no requests, a unique origin. */
export const SVG_SANDBOX_POLICY = "sandbox; default-src 'none'; style-src 'unsafe-inline'";

/** How a project file's bytes are offered to the browser. */
export interface FileBytesHeaders {
  /** The type the file is stored with, sent as it is. */
  readonly mediaType: string;
  /** The file's name, for the download a non-inline file becomes. */
  readonly filename: string;
  /**
   * `inline` when the route serves files the app shows in the page (an `<img>`, the editor's text);
   * a type the app does not show that way is downloaded all the same.
   */
  readonly disposition: 'inline' | 'attachment';
  /** The `Cache-Control` value, when the route sets one. */
  readonly cacheControl?: string;
}

/**
 * Whether the app shows a file of this type inside its own pages: a picture, a sound, a film, or the text
 * of a document. Anything else (a page, a script, an archive) is only ever downloaded.
 *
 * @param essence - The media type without parameters, in lower case.
 * @returns True for a type that may be served inline.
 */
export function isShownInline(essence: string): boolean {
  return DOCUMENT_MEDIA_TYPES.has(essence) || /^(?:image|audio|video)\//.test(essence);
}

/**
 * Sets the headers every route that serves a project file's bytes sends, so that no file, however it
 * arrived (an upload, an agent, git), runs as a page on the app's origin: the stored type with
 * `nosniff`, a download for anything the app does not show inline, and a sandbox for an SVG, which a
 * browser would otherwise run as a document when opened on its own.
 *
 * @param reply - The reply the bytes go out on; its status is left to the caller.
 * @param file - The stored type, the name, how the route offers files, and its caching.
 * @returns The same reply, for chaining.
 */
export function setFileBytesHeaders(reply: FastifyReply, file: FileBytesHeaders): FastifyReply {
  const essence = mediaTypeEssence(file.mediaType);
  const disposition = file.disposition === 'inline' && isShownInline(essence)
    ? 'inline'
    : buildAttachmentDisposition(file.filename, sanitizeContentDispositionFilename(file.filename) || 'file');
  reply
    .header('Content-Type', file.mediaType)
    .header('Content-Disposition', disposition)
    .header('X-Content-Type-Options', 'nosniff');
  if (essence === SVG_MEDIA_TYPE) reply.header('Content-Security-Policy', SVG_SANDBOX_POLICY);
  if (file.cacheControl !== undefined) reply.header('Cache-Control', file.cacheControl);
  return reply;
}
