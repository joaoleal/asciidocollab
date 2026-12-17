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
   */
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ContentNotSavedError';
  }
}

/**
 * Saves updated text content for a document file.
 *  Returns the ETag from the response so callers can seed external-change polling.
 */
export async function saveDocumentContent(
  projectId: string,
  fileNodeId: string,
  content: string,
): Promise<{ etag: string | null }> {
  const response = await fetch(
    fileContentUrl(projectId, fileNodeId),
    {
      method: 'PUT',
      credentials: 'include',
      headers: { 'Content-Type': 'text/plain' },
      body: content,
    },
  );

  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new ContentNotSavedError(
      body?.error?.code ?? 'ERROR',
      body?.error?.message ?? `Failed to save content: ${response.status}`,
    );
  }

  return { etag: response.headers.get('ETag') };
}
