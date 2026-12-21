import { randomUUID } from 'node:crypto';
import type * as Domain from '@asciidocollab/domain';
import type { WaitingAgent, WaitingItemsDriver, WaitingProject } from '../../../domain/tests/ports/review/agent-waiting-items.contract';

/** What the stores under test already hold. */
export interface WaitingItemsWorld {
  /** Ids of the two projects. */
  readonly projects: Record<WaitingProject, string>;
  /** Ids of a document in each. */
  readonly documents: Record<WaitingProject, string>;
  /** Ids of the two grants. */
  readonly grants: Record<WaitingAgent, string>;
  /** A member of both projects. */
  readonly userId: string;
}

/** The store under test and those its items are put into. */
export interface WaitingItemsStores {
  /** What is tested. */
  readonly waiting: Domain.AgentWaitingItemsRepository;
  /** Suggestions. */
  readonly reviews: Domain.ReviewCommentRepository;
  /** Actions. */
  readonly pendingActions: Domain.PendingActionRepository;
}

/**
 * Drives the store through one build of the domain, so the contract itself never touches a class.
 *
 * @param domain - The build of the domain the stores are written against.
 * @param stores - The store under test, and the suggestions and actions it works on.
 * @param world - What they already hold.
 * @returns The driver.
 */
export function waitingItemsDriver(
  domain: Pick<
    typeof Domain,
    'AgentGrantId' | 'DocumentId' | 'PendingAction' | 'PendingActionId' | 'ProjectId' | 'ReviewAnchor' | 'ReviewComment' | 'ReviewCommentId' | 'Timestamps' | 'UserId'
  >,
  { waiting, reviews, pendingActions }: WaitingItemsStores,
  world: WaitingItemsWorld,
): WaitingItemsDriver {
  const projectOf = (project: WaitingProject): Domain.ProjectId => domain.ProjectId.create(world.projects[project]);
  const grantOf = (agent: WaitingAgent): Domain.AgentGrantId => domain.AgentGrantId.create(world.grants[agent]);
  const user = domain.UserId.create(world.userId);
  const scope = (projects: readonly WaitingProject[], at: Date): Domain.AgentWaitingScope => ({
    grantId: grantOf('agent'),
    projectIds: projects.map((project) => projectOf(project)),
    at,
  });

  return {
    decider: world.userId,
    suggest: async (project, agent, outcome = 'OPEN') => {
      const id = randomUUID();
      const at = new Date('2026-12-01T09:00:00Z');
      await reviews.create(
        new domain.ReviewComment(
          domain.ReviewCommentId.create(id),
          projectOf(project),
          domain.DocumentId.create(world.documents[project]),
          null,
          'suggestion',
          '',
          user,
          null,
          null,
          null,
          null,
          null,
          new domain.ReviewAnchor(new Uint8Array([1, 2]), { prefix: '', exact: 'old', suffix: '' }, 3, null),
          new domain.Timestamps(at, at),
          {
            operation: 'REPLACE',
            text: 'new',
            assetId: null,
            targetPath: null,
            targetFileNodeId: null,
            baseAssetSha256: null,
            outcome,
            rejectReason: null,
            proposalId: null,
            grantId: grantOf(agent),
            answersThreadId: null,
            requestedById: null,
          },
        ),
      );
      return id;
    },
    ask: async (project, agent, expiresAt) => {
      const id = randomUUID();
      await pendingActions.save(
        domain.PendingAction.create({
          id: domain.PendingActionId.create(id),
          projectId: projectOf(project),
          grantId: grantOf(agent),
          requestedById: null,
          kind: 'DELETE',
          payload: {},
          effects: ['Deletes old.adoc'],
          state: 'PENDING',
          decidedById: null,
          decidedAt: null,
          failureReason: null,
          expiresAt,
          createdAt: new Date('2026-12-01T09:00:00Z'),
        }),
      );
      return id;
    },
    startAccept: async (project, id) => {
      const [seen] = await reviews.findSuggestions(projectOf(project), [domain.ReviewCommentId.create(id)]);
      if (seen === undefined) return false;
      const claimed = await reviews.claimForAccept(projectOf(project), [{ id: seen.id, updatedAt: seen.updatedAt }], new Date('2026-12-01T10:00:01Z'));
      return claimed.length === 1;
    },
    suggestionState: async (project, id) => {
      const [found] = await reviews.findSuggestions(projectOf(project), [domain.ReviewCommentId.create(id)]);
      return found?.outcome ?? null;
    },
    actionState: async (project, id) => {
      const action = await pendingActions.findById(projectOf(project), domain.PendingActionId.create(id));
      if (action === null) throw new Error('the action is gone');
      return { state: action.state, decidedBy: action.decidedById?.value ?? null };
    },
    list: async (projects, at) => {
      const items = await waiting.list(scope(projects, at));
      return items.map(({ kind, id, updatedAt }) => ({ kind, id, updatedAt }));
    },
    decline: async (projects, at, listed) => {
      const declined = await waiting.declineListed(scope(projects, at), listed, user);
      if (declined === null) return null;
      return [...declined.suggestions, ...declined.actions].map(({ id }) => id.value).toSorted();
    },
  };
}
