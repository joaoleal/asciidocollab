import type { SuggestionOperation } from '@asciidocollab/primitives';
import { AUDIT_AGENT_PENDING_ACTION_REJECTED, AUDIT_AGENT_SUGGESTION_REJECTED } from '../../audit-actions';
import type { PendingAction } from '../../entities/agent/pending-action';
import type { ReviewComment } from '../../entities/review-comment';
import { AgentGrantNotFoundError } from '../../errors/agent/agent-grant-not-found';
import { AgentItemsChangedError } from '../../errors/agent/agent-items-changed';
import type { PermissionDeniedError } from '../../errors/common/permission-denied';
import type { PendingActionRepository } from '../../ports/agent/pending-action.repository';
import type { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import type { ProjectRepository } from '../../ports/project/project.repository';
import type { AgentWaitingItem, AgentWaitingItemsRepository, AgentWaitingItemVersion } from '../../ports/review/agent-waiting-items.repository';
import type { ReviewCommentRepository } from '../../ports/review/review-comment.repository';
import type { Clock } from '../../ports/time/clock';
import type { RequestContext } from '../../types/request-context';
import type { Result } from '../../types/result';
import type { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import { ReviewCommentId } from '../../value-objects/ids/review-comment-id';
import type { UserId } from '../../value-objects/ids/user-id';
import { recordAuditSuccess } from '../audit-recording';
import { describeSuggestions, type DescribeSuggestionsDependencies } from './describe-suggestions';
import { requireProjectEditor } from './review-authorization';
import { reviewNames } from './review-names';
import { auditSuggestions, type SuggestionAuditDependencies } from './suggestion-decisions';
import { announceSuggestions } from './suggestion-events';

/** Most items one list may show and one request may decline. */
export const DECLINE_ALL_MAX = 5000;

/** Most characters of a suggestion's text the list shows; enough to recognise it by. */
const EXCERPT_LENGTH = 200;

/** How many suggestions are read at a time, so that only their excerpts are held together. */
const READ_BATCH = 100;

/** What the agent is told of each suggestion. */
const DECLINED_TOGETHER = 'Declined together with everything else this agent had proposed.';

/** The stores declining all of an agent's items touches. */
export interface DeclineAllForAgentDependencies
  extends Omit<SuggestionAuditDependencies, 'grants' | 'clients'>, DescribeSuggestionsDependencies {
  /** Memberships: editors and owners decide. */
  readonly members: ProjectMemberRepository;
  /** Project names. */
  readonly projects: Pick<ProjectRepository, 'findById'>;
  /** The texts of the suggestions listed. */
  readonly reviews: Pick<ReviewCommentRepository, 'findSuggestions'>;
  /** What the listed actions do. */
  readonly pendingActions: Pick<PendingActionRepository, 'listOpenForProject'>;
  /** Everything that waits, read and declined as a whole. */
  readonly waiting: AgentWaitingItemsRepository;
  /** Time of the decision. */
  readonly clock: Clock;
}

/** Whose proposals, and where they are looked at. */
export interface AgentWaitingItemsInput {
  /** The signed-in person. */
  readonly actorId: UserId;
  /** The agent's grant. */
  readonly grantId: AgentGrantId;
  /**
   * The project whose review list the person is in, where any editor decides about any agent; or null
   * on the account page: every project of the person's own agent where they may decide.
   */
  readonly projectId: ProjectId | null;
}

/** What a person recognises an item by. */
export type AgentWaitingItemView = {
  /** Its id. */
  readonly id: string;
  /** Its version, sent back to decline it. */
  readonly updatedAt: Date;
  /** The project it would change. */
  readonly projectName: string;
} & (
  | {
      /** A suggested change. */
      readonly kind: 'suggestion';
      /** The file, or null once it is gone. */
      readonly filePath: string | null;
      /** The 1-based line it was last seen at, or null. */
      readonly line: number | null;
      /** What it does. */
      readonly operation: SuggestionOperation;
      /** The start of the text it changes, or null: untrusted plain text. */
      readonly before: string | null;
      /** The start of the new text, or null: untrusted plain text. */
      readonly after: string | null;
    }
  | {
      /** An action waiting for approval. */
      readonly kind: 'pending-action';
      /** Lines naming exactly what it does. */
      readonly effects: readonly string[];
    }
);

/** Everything an agent has waiting. */
export interface AgentWaitingItemsList {
  /** The agent's name: untrusted plain text. */
  readonly agentName: string;
  /** The member it acts for. */
  readonly userName: string;
  /** The items, at most {@link DECLINE_ALL_MAX}. */
  readonly items: readonly AgentWaitingItemView[];
  /** How many there are; more than the items shown when there are too many to decline at once. */
  readonly total: number;
}

/** The start of a text, marked when it goes on. */
function excerpt(text: string | null | undefined): string | null {
  if (!text) return null;
  return text.length > EXCERPT_LENGTH ? `${text.slice(0, EXCERPT_LENGTH)}…` : text;
}

/**
 * Finds the projects whose waiting items a person may decide about.
 *
 * @param dependencies - Grants, memberships and the audit log.
 * @param input - The person, the agent and where they look.
 * @param context - The request origin, for an audited refusal.
 * @returns The projects, or why the person may not.
 */
async function decidableProjects(
  dependencies: Pick<DeclineAllForAgentDependencies, 'grants' | 'members' | 'auditLog' | 'logger'>,
  { actorId, grantId, projectId }: AgentWaitingItemsInput,
  context?: RequestContext,
): Promise<Result<readonly ProjectId[], AgentGrantNotFoundError | PermissionDeniedError>> {
  const { grants, members, auditLog, logger } = dependencies;
  if (projectId !== null) {
    const denied = await requireProjectEditor(members, auditLog, { actorId, projectId, resourceId: grantId.value, context }, logger);
    if (denied) return { success: false, error: denied };
  }
  const grant = await grants.findById(grantId);
  if (grant === null) return { success: false, error: new AgentGrantNotFoundError() };
  // What an agent proposed outlives its access, so a project it lost counts too.
  const reached = grant.projects.map((row) => row.projectId);
  if (projectId !== null) {
    return reached.some((id) => id.equals(projectId))
      ? { success: true, value: [projectId] }
      : { success: false, error: new AgentGrantNotFoundError() };
  }
  if (!grant.userId.equals(actorId)) return { success: false, error: new AgentGrantNotFoundError() };
  const decidable: ProjectId[] = [];
  for (const id of reached) {
    const member = await members.findByCompositeKey(id, actorId);
    if (member !== null && member.role.value !== 'viewer') decidable.push(id);
  }
  return { success: true, value: decidable };
}

/** Splits items by the project they are in. */
function byProject<T extends { readonly projectId: ProjectId }>(items: readonly T[]): Map<string, { projectId: ProjectId; items: T[] }> {
  const groups = new Map<string, { projectId: ProjectId; items: T[] }>();
  for (const item of items) {
    const group = groups.get(item.projectId.value) ?? { projectId: item.projectId, items: [] };
    group.items.push(item);
    groups.set(item.projectId.value, group);
  }
  return groups;
}

/** Lists everything one agent has waiting for a decision, for a person about to decline all of it. */
export class ListAgentWaitingItemsUseCase {
  /**
   * @param dependencies - The stores the list is read from.
   */
  constructor(private readonly dependencies: DeclineAllForAgentDependencies) {}

  /**
   * Lists the items by project and file.
   *
   * @param input - The person, the agent and where they look.
   * @returns The complete list with versions; not found for an agent that is not the person's or was
   *   never in the project; or a refusal for somebody who may not decide.
   * @throws {Error} Only on a storage failure.
   */
  async execute(input: AgentWaitingItemsInput): Promise<Result<AgentWaitingItemsList, AgentGrantNotFoundError | PermissionDeniedError>> {
    const projects = await decidableProjects(this.dependencies, input);
    if (!projects.success) return projects;
    const { grantId } = input;
    const waiting = await this.dependencies.waiting.list({ grantId, projectIds: projects.value, at: this.dependencies.clock.now() });
    const items: AgentWaitingItemView[] = [];
    for (const { projectId, items: inProject } of byProject(waiting.slice(0, DECLINE_ALL_MAX)).values()) {
      items.push(...(await this.describe(projectId, inProject)));
    }
    const names = await reviewNames(this.dependencies).agent(grantId);
    return { success: true, value: { ...names, items, total: waiting.length } };
  }

  /** Describes one project's items, suggestions in file order first. */
  private async describe(projectId: ProjectId, waiting: readonly AgentWaitingItem[]): Promise<AgentWaitingItemView[]> {
    const { projects, reviews, pendingActions } = this.dependencies;
    const project = await projects.findById(projectId);
    const projectName = project?.name.value ?? '';
    const suggestionIds = waiting.flatMap(({ kind, id }) => (kind === 'suggestion' ? [ReviewCommentId.create(id)] : []));
    const suggestions: Extract<AgentWaitingItemView, { kind: 'suggestion' }>[] = [];
    for (let start = 0; start < suggestionIds.length; start += READ_BATCH) {
      const found = await reviews.findSuggestions(projectId, suggestionIds.slice(start, start + READ_BATCH));
      for (const { suggestion: item, file } of await describeSuggestions(this.dependencies, projectId, found)) {
        if (item.suggestion === null) continue;
        suggestions.push({
          kind: 'suggestion',
          id: item.id.value,
          updatedAt: item.updatedAt,
          projectName,
          filePath: file?.path ?? null,
          line: item.anchor?.lineHint ?? null,
          operation: item.suggestion.operation,
          before: excerpt(item.anchor?.quote?.exact),
          after: excerpt(item.suggestion.text),
        });
      }
    }
    const versions = new Map(waiting.flatMap(({ kind, id, updatedAt }) => (kind === 'pending-action' ? [[id, updatedAt]] : [])));
    const actions = versions.size === 0 ? [] : await pendingActions.listOpenForProject(projectId);
    return [
      ...suggestions.toSorted((a, b) => (a.filePath ?? '').localeCompare(b.filePath ?? '') || (a.line ?? 0) - (b.line ?? 0)),
      ...actions.flatMap(({ id, effects }) => {
        const updatedAt = versions.get(id.value);
        return updatedAt === undefined ? [] : [{ kind: 'pending-action' as const, id: id.value, updatedAt, projectName, effects }];
      }),
    ];
  }
}

/** What declining all asks for. */
export interface DeclineAllForAgentInput extends AgentWaitingItemsInput {
  /** Everything the person was shown, in the versions shown. */
  readonly items: readonly AgentWaitingItemVersion[];
  /** The request origin. */
  readonly context?: RequestContext;
}

/** How much was declined. */
export interface DeclineAllForAgentResult {
  /** Suggestions rejected. */
  readonly suggestions: number;
  /** Actions rejected. */
  readonly pendingActions: number;
}

/**
 * Rejects everything one agent has waiting, in one decision of an editor or owner. It acts only when the
 * list the person was shown is still all there is; no document changes.
 */
export class DeclineAllForAgentUseCase {
  /**
   * @param dependencies - The stores the decision touches.
   */
  constructor(private readonly dependencies: DeclineAllForAgentDependencies) {}

  /**
   * Rejects exactly the listed items, or nothing.
   *
   * @param input - The person, the agent, where they look and the list they were shown.
   * @returns How much was declined; not found or a refusal as for the list; or that the list is not the
   *   current one, with nothing declined.
   * @throws {Error} Only on a storage failure.
   */
  async execute(
    input: DeclineAllForAgentInput,
  ): Promise<Result<DeclineAllForAgentResult, AgentGrantNotFoundError | PermissionDeniedError | AgentItemsChangedError>> {
    const { waiting, clock } = this.dependencies;
    const { actorId, grantId, items, context } = input;
    const projects = await decidableProjects(this.dependencies, input, context);
    if (!projects.success) return projects;
    const declined = await waiting.declineListed({ grantId, projectIds: projects.value, at: clock.now() }, items, actorId);
    if (declined === null) return { success: false, error: new AgentItemsChangedError() };
    await this.closeSuggestions(declined.suggestions, actorId, context);
    await this.closeActions(declined.actions, actorId, context);
    return { success: true, value: { suggestions: declined.suggestions.length, pendingActions: declined.actions.length } };
  }

  /** Announces the rejected suggestions first, so that a slow audit keeps nobody waiting, then records them. */
  private async closeSuggestions(suggestions: readonly ReviewComment[], actorId: UserId, context: RequestContext | undefined): Promise<void> {
    const groups = [...byProject(suggestions).values()];
    for (const { projectId, items } of groups) announceSuggestions(this.dependencies.events, projectId, items, DECLINED_TOGETHER);
    for (const { projectId, items } of groups) {
      const decision = { actorId, projectId, context, action: AUDIT_AGENT_SUGGESTION_REJECTED, metadata: { declinedAll: true } };
      await auditSuggestions(this.dependencies, decision, items);
    }
  }

  /** Announces and records the rejected actions. */
  private async closeActions(actions: readonly PendingAction[], actorId: UserId, context: RequestContext | undefined): Promise<void> {
    const { events, auditLog, logger } = this.dependencies;
    for (const { id, projectId, grantId, state } of actions) {
      events.publish(projectId, { type: 'pending-action-changed', pendingActionId: id.value, state, grantId: grantId.value });
    }
    for (const { id, projectId, grantId, kind } of actions) {
      await recordAuditSuccess(
        auditLog,
        {
          actorId,
          projectId,
          action: AUDIT_AGENT_PENDING_ACTION_REJECTED,
          resourceType: 'PendingAction',
          resourceId: id.value,
          metadata: { kind, grantId: grantId.value, declinedAll: true },
          context,
        },
        logger,
      );
    }
  }
}
