/** Suggestions API client: suggesting a change and deciding on suggested ones. */
import type {
  AcceptSuggestionsResultDto,
  CreateSuggestionInput,
  DecideSuggestionsInput,
  RejectSuggestionsInput,
  RejectSuggestionsResultDto,
  UndoAcceptSuggestionsInput,
  UndoAcceptSuggestionsResultDto,
} from '@asciidocollab/shared';
import { apiRequest } from '@/lib/api/transport';

async function post<T>(projectId: string, action: string, body: object): Promise<T> {
  return apiRequest(`/projects/${encodeURIComponent(projectId)}/suggestions${action}`, { method: 'POST', body: JSON.stringify(body) });
}

/** Calls behind the suggestion cards, the editor's suggestion controls and the bulk bar. */
export const suggestionsApi = {
  /**
   * Suggests a change to a passage as oneself.
   *
   * @param projectId - The project of the file.
   * @param input - The passage, the text to put there and why.
   * @returns The new suggestion's id.
   */
  async create(projectId: string, input: CreateSuggestionInput): Promise<{ id: string }> {
    return post(projectId, '', input);
  },

  /**
   * Accepts exactly the listed versions.
   *
   * @param projectId - The project the suggestions are in.
   * @param input - The suggestions as the person saw them.
   * @returns What was applied, what no longer fits and what was left alone.
   */
  async accept(projectId: string, input: DecideSuggestionsInput): Promise<AcceptSuggestionsResultDto> {
    return post(projectId, '/accept', input);
  },

  /**
   * Takes accepted changes back.
   *
   * @param projectId - The project the files are in.
   * @param input - The changes as the accept answered them.
   * @returns How many were taken back and which were left.
   */
  async undoAccept(projectId: string, input: UndoAcceptSuggestionsInput): Promise<UndoAcceptSuggestionsResultDto> {
    return post(projectId, '/undo-accept', input);
  },

  /**
   * Rejects exactly the listed versions.
   *
   * @param projectId - The project the suggestions are in.
   * @param input - The suggestions as the person saw them, and why.
   * @returns What was rejected and what was left alone.
   */
  async reject(projectId: string, input: RejectSuggestionsInput): Promise<RejectSuggestionsResultDto> {
    return post(projectId, '/reject', input);
  },
};
