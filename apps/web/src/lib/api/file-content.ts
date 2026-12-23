import { withUnixLineEndings } from '@asciidocollab/asciidoc-core';
import { API_BASE_URL } from './base-url';

// Re-exported for the many call sites that already import it from here.
// `export…from` rather than exporting the local binding, per unicorn/prefer-export-from.
export { API_BASE_URL } from './base-url';

/** Builds the canonical content URL for a project file. */
export function fileContentUrl(projectId: string, fileNodeId: string): string {
  return `${API_BASE_URL}/projects/${projectId}/files/${fileNodeId}/content`;
}

/**
 * Reads the text out of a content response. Every line break in it is `\n`, as in the editor, so that
 * an offset into it means the same there. The server gives a file its own line endings back on save.
 *
 * @param response - The answer to a content request.
 * @returns The text, its lines separated by `\n`.
 */
export async function readContentText(response: Response): Promise<string> {
  return withUnixLineEndings(await response.text());
}

/** Fetches the text content of a document file, its lines separated by `\n`. */
export async function getDocumentContent(projectId: string, fileNodeId: string): Promise<string> {
  const response = await fetch(
    fileContentUrl(projectId, fileNodeId),
    { credentials: 'include' },
  );

  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body?.error?.message ?? `Failed to fetch content: ${response.status}`);
  }

  return readContentText(response);
}

/** Thrown when the server turns down a save, with what it gave as the reason. */
export class ContentNotSavedError extends Error {
  /**
   * @param code - The server's error code.
   * @param message - The server's explanation.
   * @param currentVersion - For a text that changed since it was loaded (`TEXT_CHANGED`), the version it is at now.
   * @param status - The HTTP status of the answer; a server error may come after the save was made.
   */
  constructor(
    public readonly code: string,
    message: string,
    public readonly currentVersion: string | null = null,
    public readonly status: number | null = null,
  ) {
    super(message);
    this.name = 'ContentNotSavedError';
  }
}

/**
 * The headers of a text save. A save that names the version of the text it was made against is refused,
 * nothing saved, when the text moved on since, an agent's edit for instance; one that names none replaces
 * whatever the file holds.
 *
 * @param baseVersion - The version of the text the save was made against, if known.
 * @returns The request headers.
 */
export function contentSaveHeaders(baseVersion?: string | null): Record<string, string> {
  return { 'Content-Type': 'text/plain', ...(baseVersion ? { 'If-Text-Version': baseVersion } : {}) };
}

/**
 * Saves updated text content for a document file.
 *
 * @param projectId - The project the file is in.
 * @param fileNodeId - The file saved.
 * @param content - Its whole new text.
 * @param baseVersion - The version of the text the save was made against, if known.
 * @param options - `keepalive` lets the save outlive the page that sends it, as it closes.
 * @returns The ETag, which seeds external-change polling, and the version of the saved text, which the
 *   next save is made against.
 * @throws {ContentNotSavedError} When the server turns the save down; `TEXT_CHANGED` carries the version
 *   the text is at now.
 */
export async function saveDocumentContent(
  projectId: string,
  fileNodeId: string,
  content: string,
  baseVersion?: string | null,
  options: { keepalive?: boolean } = {},
): Promise<{ etag: string | null; version?: string }> {
  const response = await fetch(
    fileContentUrl(projectId, fileNodeId),
    {
      method: 'PUT',
      credentials: 'include',
      headers: contentSaveHeaders(baseVersion),
      body: content,
      ...(options.keepalive ? { keepalive: true } : {}),
    },
  );

  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    const currentVersion: unknown = body?.error?.currentVersion;
    throw new ContentNotSavedError(
      body?.error?.code ?? 'ERROR',
      body?.error?.message ?? `Failed to save content: ${response.status}`,
      typeof currentVersion === 'string' ? currentVersion : null,
      response.status,
    );
  }

  const version = response.headers.get('Text-Version');
  return { etag: response.headers.get('ETag'), ...(version === null ? {} : { version }) };
}
