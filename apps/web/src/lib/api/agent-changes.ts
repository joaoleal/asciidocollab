/** Agent changes API client: the text of a file that agents changed directly. */
import type { AgentChangeDto, AgentChangesDto } from '@asciidocollab/shared';
import { apiRequest } from '@/lib/api/transport';

/** The call behind the marks on text agents changed. */
export const agentChangesApi = {
  /**
   * Lists the changes agents made to a file in the last month.
   *
   * @param projectId - Whose file it is.
   * @param fileNodeId - Which file to ask about.
   * @returns The changes, the latest first.
   */
  async list(projectId: string, fileNodeId: string): Promise<AgentChangeDto[]> {
    const { changes } = await apiRequest<AgentChangesDto>(
      `/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(fileNodeId)}/agent-changes`,
    );
    return changes;
  },
};
