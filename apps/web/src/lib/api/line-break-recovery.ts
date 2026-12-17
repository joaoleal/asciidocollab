import type { LineBreakRecoveryDto, LineBreakRecoveryListingDto, RestoreLineBreakTextRequestDto } from '@asciidocollab/shared';
import { apiRequest } from '@/lib/api/transport';

/**
 * Lists the files of a project whose text was corrected for misplaced Windows line breaks and that
 * nobody has said are right yet.
 *
 * @param projectId - ID of the project whose files are read.
 * @returns The files, by path.
 * @throws {ApiError} When the server refuses or fails.
 */
export async function listLineBreakRecoveries(projectId: string): Promise<LineBreakRecoveryListingDto[]> {
  const { data } = await apiRequest<{ data: LineBreakRecoveryListingDto[] }>(`/api/projects/${projectId}/line-break-recoveries`);
  return data;
}

/**
 * Reads the copy kept of one file before its line breaks were corrected.
 *
 * @param projectId - ID of the project whose files are read.
 * @param fileNodeId - ID of the file node within that project.
 * @returns The kept copy and the versions it holds.
 * @throws {ApiError} When the server refuses or fails.
 */
export async function getLineBreakRecovery(projectId: string, fileNodeId: string): Promise<LineBreakRecoveryDto> {
  const { data } = await apiRequest<{ data: LineBreakRecoveryDto }>(
    `/api/projects/${projectId}/files/${fileNodeId}/line-break-recovery`,
  );
  return data;
}

/**
 * Puts a text chosen in the comparison into the file. The server refuses with 409 `CONTENT_CHANGED`
 * when the file no longer holds `shownCurrent`.
 *
 * @param projectId - ID of the project whose files are read.
 * @param fileNodeId - ID of the file node within that project.
 * @param body - The text to restore and the one the comparison showed.
 * @returns Nothing.
 * @throws {ApiError} When the server refuses or fails.
 */
export async function restoreLineBreakText(projectId: string, fileNodeId: string, body: RestoreLineBreakTextRequestDto): Promise<void> {
  await apiRequest<{ ok: true }>(`/api/projects/${projectId}/files/${fileNodeId}/line-break-recovery/restore`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

/**
 * Says the file's text is right, so that it is no longer listed.
 *
 * @param projectId - ID of the project whose files are read.
 * @param fileNodeId - ID of the file node within that project.
 * @returns Nothing.
 * @throws {ApiError} When the server refuses or fails.
 */
export async function markLineBreakRecoveryReviewed(projectId: string, fileNodeId: string): Promise<void> {
  await apiRequest<{ ok: true }>(`/api/projects/${projectId}/files/${fileNodeId}/line-break-recovery/reviewed`, { method: 'POST' });
}
