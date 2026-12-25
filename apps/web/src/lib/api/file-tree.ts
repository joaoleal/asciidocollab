export { API_BASE_URL } from '@/lib/api/file-content';
import { API_BASE_URL } from '@/lib/api/file-content';
import type { FileTreeNode } from '@/components/file-tree/types';

/** Fetch a project's file tree (the root node with its nested children). */
export async function fetchProjectFileTree(projectId: string): Promise<FileTreeNode> {
  const response = await fetch(`${API_BASE_URL}/projects/${projectId}/files`, { credentials: 'include' });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new FileTreeApiError(response.status, body?.error?.code ?? 'ERROR', body?.error?.message ?? 'Failed to load files');
  }
  return response.json();
}

/** Error thrown when a file tree API request fails with a structured error response. */
export class FileTreeApiError extends Error {
  /** Creates a FileTreeApiError with the HTTP status code, error code, message, and optional existing node ID for 409 conflicts. */
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly existingFileNodeId?: string,
  ) {
    super(message);
    this.name = 'FileTreeApiError';
  }
}

/** Creates a new folder in the file tree. Throws FileTreeApiError on failure. */
export async function createFolder(projectId: string, parentId: string, name: string): Promise<{ fileNodeId: string; path: string }> {
  const response = await fetch(`${API_BASE_URL}/projects/${projectId}/files`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'folder', parentId, name }),
  });

  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new FileTreeApiError(response.status, body?.error?.code ?? 'ERROR', body?.error?.message ?? 'Failed to create folder', body?.existingFileNodeId);
  }

  return response.json();
}

/** Creates a new file node in the file tree. */
export async function createFileNode(projectId: string, parentId: string, name: string, mimeType = 'text/asciidoc'): Promise<{ fileNodeId: string; path: string }> {
  const response = await fetch(`${API_BASE_URL}/projects/${projectId}/files`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'file', parentId, name, mimeType }),
  });

  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new FileTreeApiError(response.status, body?.error?.code ?? 'ERROR', body?.error?.message ?? 'Failed to create file');
  }

  return response.json();
}

/**
 * Reads why references were left pointing at a node's old path out of a rename or move answer: `204`
 * means every one was rewritten, `200` lists the rest.
 *
 * @param response - The successful PATCH response.
 * @returns One sentence per reference left as it was; empty when there are none.
 */
async function referenceWarningsOf(response: Response): Promise<string[]> {
  if (response.status === 204) return [];
  const body: unknown = await response.json().catch(() => null);
  if (typeof body !== 'object' || body === null || !('data' in body)) return [];
  const { data } = body;
  if (typeof data !== 'object' || data === null || !('referenceWarnings' in data)) return [];
  const { referenceWarnings } = data;
  return Array.isArray(referenceWarnings) ? referenceWarnings.filter((warning) => typeof warning === 'string') : [];
}

/**
 * Says that a rename or move finished but some documents still name the old path, and why each one
 * could not be changed.
 *
 * @param done - What finished, such as `Renamed`.
 * @param warnings - The server's sentence for each reference it left.
 * @returns The message to show the user.
 */
export function describeUnrewrittenReferences(done: string, warnings: readonly string[]): string {
  const count = warnings.length === 1 ? 'one reference still points' : `${warnings.length} references still point`;
  return `${done}, but ${count} at the old name: ${warnings.join(' ')}`;
}

/**
 * Renames a file node.
 *
 * @param projectId - The project holding the node.
 * @param fileNodeId - The node to rename.
 * @param name - Its new name.
 * @returns Why any reference to it was left at the old name; empty when every one was rewritten.
 * @throws {FileTreeApiError} When the server refuses the rename.
 */
export async function renameFileNode(projectId: string, fileNodeId: string, name: string): Promise<string[]> {
  const response = await fetch(`${API_BASE_URL}/projects/${projectId}/files/${fileNodeId}`, {
    method: 'PATCH',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });

  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new FileTreeApiError(response.status, body?.error?.code ?? 'ERROR', body?.error?.message ?? 'Failed to rename');
  }
  return referenceWarningsOf(response);
}

/**
 * Moves a file node to a new parent, under its own name or a new one: it gets both or neither.
 *
 * @param projectId - The project holding the node.
 * @param fileNodeId - The node to move.
 * @param parentId - The folder to move it into.
 * @param name - Its name there; left out, it keeps its own.
 * @returns Why any reference to it was left at the old path; empty when every one was rewritten.
 * @throws {FileTreeApiError} When the server refuses the move.
 */
export async function moveFileNode(projectId: string, fileNodeId: string, parentId: string, name?: string): Promise<string[]> {
  const response = await fetch(`${API_BASE_URL}/projects/${projectId}/files/${fileNodeId}`, {
    method: 'PATCH',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ parentId, name }),
  });

  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new FileTreeApiError(response.status, body?.error?.code ?? 'ERROR', body?.error?.message ?? 'Failed to move');
  }
  return referenceWarningsOf(response);
}

/** Deletes a file or folder. */
export async function deleteFileNode(projectId: string, fileNodeId: string): Promise<void> {
  const response = await fetch(`${API_BASE_URL}/projects/${projectId}/files/${fileNodeId}`, {
    method: 'DELETE',
    credentials: 'include',
  });

  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new FileTreeApiError(response.status, body?.error?.code ?? 'ERROR', body?.error?.message ?? 'Failed to delete');
  }
}
