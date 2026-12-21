import { GitWriteGuard, ProjectMember, Role, UserId } from '../../../src';
import type { AcceptSuggestionsDependencies, FileNodeId, RejectSuggestionsDependencies, ReviewComment, SuggestionDetails, SweepSuggestionsDependencies } from '../../../src';
import { InMemoryGitOperationRepository } from '../../ports/git/in-memory-git-operation-repository';
import { InMemoryProjectContentWrites } from '../../ports/git/in-memory-project-content-writes';
import { fakeFollowingRange } from '../../ports/storage/in-memory-collaborative-document-service';
import { GRANT, NOW, PROJECT, USER, type ReadWorldSetup } from '../agent/agent-read-world';
import { reviewWorld, type ReviewWorld } from '../agent/agent-review-world';
import { makeSuggestion } from './suggestion-factory';

export const EDITOR = UserId.create('550e8400-e29b-41d4-a716-446655440002');
export const VIEWER = UserId.create('550e8400-e29b-41d4-a716-446655440003');

/** The review world with an editor and a viewer, and all that deciding suggestions touches. */
export interface DecisionWorld extends ReviewWorld {
  readonly gitOperations: InMemoryGitOperationRepository;
  readonly decide: AcceptSuggestionsDependencies & RejectSuggestionsDependencies & SweepSuggestionsDependencies;
  /**
   * Stores an open replacement of a passage of a text file, as the agent would have made it.
   *
   * @param file - The file.
   * @param exact - The passage; its first occurrence is meant.
   * @param text - The new text.
   * @param details - Anything else that differs from an agent's open suggestion.
   * @returns The stored suggestion.
   */
  suggest(file: FileNodeId, exact: string, text: string, details?: Partial<SuggestionDetails>): Promise<ReviewComment>;
  /**
   * Reads the live text of a file.
   *
   * @param file - The file.
   * @returns The text.
   */
  text(file: FileNodeId): Promise<string>;
}

/**
 * Builds the world.
 *
 * @param setup - Overrides for the grant, the role and the policy.
 * @returns The stores, dependencies and helpers.
 */
export async function decisionWorld(setup: ReadWorldSetup = {}): Promise<DecisionWorld> {
  const world = await reviewWorld(setup);
  await world.members.addMember(new ProjectMember(PROJECT, EDITOR, Role.create('editor')));
  await world.members.addMember(new ProjectMember(PROJECT, VIEWER, Role.create('viewer')));
  const gitOperations = new InMemoryGitOperationRepository();
  const keyOf = async (file: FileNodeId) => {
    const document = await world.documents.findByFileNodeId(file);
    if (document === null) throw new Error('no live document');
    return document;
  };
  const text = async (file: FileNodeId): Promise<string> => {
    const { yjsStateId } = await keyOf(file);
    return world.collaboration.contentOf({ projectId: PROJECT, yjsStateId }) ?? '';
  };
  return {
    ...world,
    gitOperations,
    decide: {
      members: world.members,
      auditLog: world.audit,
      reviews: world.reviews,
      documents: world.documents,
      collaboration: world.collaboration,
      gitWriteGuard: new GitWriteGuard(new InMemoryProjectContentWrites(), gitOperations),
      grants: world.grants,
      clients: world.clients,
      events: world.events,
      clock: world.clock,
      collabDeadlineMs: 5000,
    },
    async suggest(file, exact, replacement, details = {}) {
      const content = await text(file);
      const at = content.indexOf(exact);
      if (at === -1) throw new Error(`"${exact}" is not in the file`);
      const document = await keyOf(file);
      const suggestion = makeSuggestion({
        projectId: PROJECT,
        documentId: document.id,
        exact,
        text: replacement,
        relPos: fakeFollowingRange(at, at + exact.length),
        authorId: USER,
        grantId: GRANT,
        at: NOW,
        ...details,
      });
      await world.reviews.create(suggestion);
      return suggestion;
    },
    text,
  };
}

/**
 * Lists suggestions the way a reviewer's click sends them.
 *
 * @param suggestions - What the reviewer saw.
 * @returns Their ids and versions.
 */
export function asSeen(...suggestions: ReviewComment[]) {
  return suggestions.map(({ id, updatedAt }) => ({ id, updatedAt }));
}
