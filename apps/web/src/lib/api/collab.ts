import type { CollabDocumentInfo } from '@asciidocollab/shared';
import { API_BASE_URL } from './file-content';

/** Builds the collaboration-info URL for a project file. */
export function collabDocumentInfoUrl(projectId: string, fileNodeId: string): string {
  return `${API_BASE_URL}/projects/${projectId}/files/${fileNodeId}/collab`;
}

/**
 * Fetches the collaboration room id and the current user's role for a file.
 *
 * Returns `null` when the API answers that there is none, meaning the file has no backing collaborative document
 * such as a binary asset, so the caller reads the file's stored content instead.
 * Throws on any other non-ok status (401/403/5xx, or a 404 that a proxy sent) so the caller can surface it
 * rather than silently treating an auth failure as a file without a document.
 */
export async function getCollabDocumentInfo(
  projectId: string,
  fileNodeId: string,
): Promise<CollabDocumentInfo | null> {
  const response = await fetch(collabDocumentInfoUrl(projectId, fileNodeId), {
    credentials: 'include',
  });

  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    if (response.status === 404 && body?.error?.code === 'NOT_FOUND') return null;
    throw new Error(body?.error?.message ?? `Failed to fetch collaboration info: ${response.status}`);
  }

  const data = await response.json();
  return { yjsStateId: data.yjsStateId, documentId: data.documentId, role: data.role };
}
