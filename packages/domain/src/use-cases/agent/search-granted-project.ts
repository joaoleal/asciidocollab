import { ValidationError } from '../../errors/common/validation-error';
import type { DomainError } from '../../errors/domain-error';
import type { SearchQuery } from '../../types/search';
import type { Result } from '../../types/result';
import { pathAllowedByPatterns } from '../../value-objects/agent/path-pattern';
import type { FileNodeId } from '../../value-objects/ids/file-node-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { SearchLimits, SearchProjectContentUseCase } from '../content/search-project-content';
import {
  authorizeRead,
  reportActivity,
  settleRead,
  untrusted,
  type AgentReadDependencies,
  type AgentReadRequest,
  type UntrustedText,
} from './agent-read-support';

/** Most matches one agent search returns, whatever the instance setting says. */
export const AGENT_SEARCH_MAX_RESULTS = 200;

/** Time one file may take to search, so a costly pattern cannot hold the server. */
const PER_FILE_SEARCH_BUDGET_MS = 250;

/** One match, located by line and column, with its line marked as data. */
export interface AgentSearchMatch {
  /** 1-based line. */
  readonly line: number;
  /** 1-based column. */
  readonly column: number;
  /** The whole line the match is on. */
  readonly lineText: UntrustedText;
  /** The matched text. */
  readonly match: UntrustedText;
}

/** The matches in one file. */
export interface AgentSearchFile {
  /** The file. */
  readonly fileNodeId: FileNodeId;
  /** Project-relative path. */
  readonly path: string;
  /** How many matches the file has, including those past the cap. */
  readonly matchCount: number;
  /** The matches returned. */
  readonly matches: readonly AgentSearchMatch[];
}

/** What a search finds within the grant. */
export interface AgentSearchResult {
  /** Files with matches, by path. */
  readonly files: readonly AgentSearchFile[];
  /** Matches found, including those past the cap. */
  readonly totalMatches: number;
  /** Whether matches were left out because of the cap. */
  readonly capped: boolean;
}

/**
 * Searches the text of a project's files for an agent. Only files the grant's path patterns allow are
 * read, and includes are not followed, so neither results nor their counts reach outside the grant.
 */
export class SearchGrantedProjectUseCase {
  /**
   * @param dependencies - The stores and services agent reads use.
   * @param search - The project search, run as the grant's user and narrowed to the grant's paths.
   * @param maxFileBytes - Largest file searched; larger ones are skipped.
   */
  constructor(
    private readonly dependencies: AgentReadDependencies,
    private readonly search: Pick<SearchProjectContentUseCase, 'execute'>,
    private readonly maxFileBytes: number,
  ) {}

  /**
   * Authorizes the search, runs it over the allowed files and records it.
   *
   * @param request - The grant and request origin.
   * @param projectId - The project searched.
   * @param query - The text or pattern and its options.
   * @returns At most the smaller of 200 and the instance limit matches, or the refusal (not found for a
   *   missing or out-of-grant project), or the search's own error for an invalid pattern.
   * @throws {Error} Only on a storage failure.
   */
  async execute(request: AgentReadRequest, projectId: ProjectId, query: SearchQuery): Promise<Result<AgentSearchResult, DomainError>> {
    const allowed = await authorizeRead(this.dependencies, request, projectId, 'files:read', []);
    if (!allowed.success) return allowed;
    const { grant } = allowed.value;
    const { searchMaxResults } = await this.dependencies.settings.defaults();
    const limits: SearchLimits = {
      maxMatchesReturned: Math.max(1, Math.min(searchMaxResults, AGENT_SEARCH_MAX_RESULTS)),
      perFileTimeBudgetMs: PER_FILE_SEARCH_BUDGET_MS,
      maxFileBytes: this.maxFileBytes,
    };
    const found = await this.search.execute(grant.userId, projectId, {
      query,
      limits,
      includePath: (path) => pathAllowedByPatterns(grant.pathPatterns, path),
    });
    if (!found.success) {
      // A malformed pattern is still an authorized request: the agent is working here.
      if (found.error instanceof ValidationError) await reportActivity(this.dependencies, grant, projectId, null);
      return found;
    }
    const files = found.value.groups.map((group) => ({
      fileNodeId: group.fileNodeId,
      path: group.path,
      matchCount: group.matchCount,
      matches: group.matches.map((match) => ({
        line: match.line,
        column: match.column,
        lineText: untrusted(match.lineText),
        match: untrusted(match.matchText),
      })),
    }));
    await settleRead(this.dependencies, request, grant, { projectId, file: null, operation: 'search', details: { matches: found.value.returnedMatches } });
    return { success: true, value: { files, totalMatches: found.value.totalMatches, capped: found.value.capped } };
  }
}
