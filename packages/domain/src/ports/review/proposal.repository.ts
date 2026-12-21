import type { Proposal } from '../../entities/proposal';
import type { ReviewComment } from '../../entities/review-comment';
import type { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { ProposalId } from '../../value-objects/ids/proposal-id';
import type { SuggestionVersion } from './review-comment.repository';

/** How storing suggestions against the open-suggestion limit ended. */
export type ProposalWrite =
  | {
      /** Everything was stored. */
      readonly kind: 'stored';
    }
  | {
      /** Nothing was stored: the grant would have more open suggestions in the project than it may. */
      readonly kind: 'limit';
      /** How many it has open there. */
      readonly open: number;
    }
  | {
      /** Nothing was stored: the suggestion to replace changed, was decided or is not that grant's. */
      readonly kind: 'gone';
    };

/** Corrected suggestions to put in place of an outdated one. */
export interface SuggestionReplacement {
  /** The project. */
  readonly projectId: ProjectId;
  /** The grant that made the outdated suggestion and makes the corrected ones. */
  readonly grantId: AgentGrantId;
  /** The outdated suggestion, in the version that was read. */
  readonly outdated: SuggestionVersion;
  /** What takes its place. */
  readonly suggestions: readonly ReviewComment[];
  /** How many open suggestions the grant may have in the project. */
  readonly openLimit: number;
}

/**
 * Persistence for proposals and the suggestions that come with them. The open-suggestion limit is
 * checked in the same atomic step as the insert, so agents working side by side under one grant never
 * end up above it together.
 */
export interface ProposalRepository {
  /**
   * Stores a proposal with all its suggestions, or nothing.
   *
   * @param proposal - The proposal; it was sent under a grant.
   * @param suggestions - Its suggestions.
   * @param openLimit - How many open suggestions its grant may have in the project.
   * @returns Whether it was stored, or that the limit stands in the way.
   * @throws {Error} Only on a storage failure.
   */
  create(proposal: Proposal, suggestions: readonly ReviewComment[], openLimit: number): Promise<ProposalWrite>;

  /**
   * Deletes an outdated suggestion and stores the corrected ones, or does nothing.
   *
   * @param replacement - What to replace with what.
   * @returns Whether it was done, or what stands in the way.
   * @throws {Error} Only on a storage failure.
   */
  replaceSuggestion(replacement: SuggestionReplacement): Promise<ProposalWrite>;

  /**
   * Loads proposals by id within a project.
   *
   * @param projectId - The tenant scope.
   * @param ids - The proposals to load.
   * @returns Those found, in no particular order.
   * @throws {Error} Only on a storage failure.
   */
  findByIds(projectId: ProjectId, ids: readonly ProposalId[]): Promise<Proposal[]>;
}
