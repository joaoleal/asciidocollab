import { PendingAction } from '../../../src/entities/agent/pending-action';
import type { AgentGrantId } from '../../../src/value-objects/ids/agent-grant-id';
import type { UserId } from '../../../src/value-objects/ids/user-id';
import { PendingActionId } from '../../../src/value-objects/ids/pending-action-id';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { pendingActionFiles } from '../../../src/use-cases/agent/pending-action-files';
import type {
  OpenActionFilter,
  PendingActionDecision,
  PendingActionKey,
  PendingActionRepository,
  PendingActionSummary,
  WaitingLimits,
} from '../../../src/ports/agent/pending-action.repository';

/**
 * In-memory `PendingActionRepository`. Every compare-and-set runs without an `await` between its read
 * and its write, so on one event loop it is atomic, as the port requires.
 */
export class InMemoryPendingActionRepository implements PendingActionRepository {
  private readonly storage = new Map<string, PendingAction>();

  async save(action: PendingAction): Promise<void> {
    this.storage.set(action.id.value, action);
  }

  async create(action: PendingAction, { count, bytes }: WaitingLimits): Promise<boolean> {
    const waiting = this.waitingOf(action.grantId, action.createdAt);
    const taken = waiting.reduce((sum, { storedBytes }) => sum + storedBytes, 0);
    if (waiting.length >= count || (waiting.length > 0 && taken + action.storedBytes > bytes)) return false;
    this.storage.set(action.id.value, action);
    return true;
  }

  async findById(projectId: ProjectId, id: PendingActionId): Promise<PendingAction | null> {
    const action = this.storage.get(id.value);
    return action?.projectId.equals(projectId) === true ? action : null;
  }

  async countOpenForProject(projectId: ProjectId): Promise<number> {
    return this.openIn(projectId).length;
  }

  async listOpenKeys(projectId: ProjectId, { grantId, fileNodeId }: OpenActionFilter): Promise<PendingActionKey[]> {
    return this.openIn(projectId)
      .filter((action) => grantId === null || action.grantId.equals(grantId))
      .filter((action) => fileNodeId === null || pendingActionFiles(action).some((named) => named.equals(fileNodeId)))
      .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .map(({ id, grantId: asker, createdAt }) => ({ id, grantId: asker, createdAt }));
  }

  async findSummaries(projectId: ProjectId, ids: readonly PendingActionId[]): Promise<PendingActionSummary[]> {
    const found = ids.flatMap(({ value }) => this.storage.get(value) ?? []);
    return found
      .filter((action) => action.projectId.equals(projectId))
      .map(({ id, grantId, requestedById, kind, effects, state, failureReason, createdAt, expiresAt }) => ({
        id, projectId, grantId, requestedById, kind, effects, state, failureReason, createdAt, expiresAt,
      }));
  }

  async claimForDecision(
    projectId: ProjectId,
    id: PendingActionId,
    decision: PendingActionDecision,
  ): Promise<PendingAction | null> {
    const action = this.storage.get(id.value);
    if (action === undefined || !action.projectId.equals(projectId) || !action.isOpen()) return null;
    if (action.expiresAt.getTime() <= decision.at.getTime()) return null;
    const decided =
      decision.state === 'APPROVED' ? action.approve(decision.by, decision.at) : action.reject(decision.by, decision.at);
    this.storage.set(decided.id.value, decided);
    return decided;
  }

  async cancelPendingForProject(projectId: ProjectId): Promise<PendingAction[]> {
    return this.changeEach(
      (action) => action.projectId.equals(projectId) && action.isOpen(),
      (action) => action.cancel(),
    );
  }

  async expireBefore(at: Date): Promise<PendingAction[]> {
    return this.changeEach(
      (action) => action.isOpen() && action.expiresAt.getTime() <= at.getTime(),
      (action) => action.expire(at),
    );
  }

  async failUnsettled(approvedBefore: Date, reason: string): Promise<PendingAction[]> {
    return this.changeEach(
      ({ state, decidedAt }) => state === 'APPROVED' && decidedAt !== null && decidedAt.getTime() <= approvedBefore.getTime(),
      (action) => action.markFailed(reason),
    );
  }

  /**
   * Reads, in one step, the actions of an agent that wait for a decision.
   *
   * @param grantId - The agent's grant.
   * @param at - Now.
   * @returns The undecided, unexpired ones, in every project.
   */
  waitingOf(grantId: AgentGrantId, at: Date): PendingAction[] {
    return [...this.storage.values()].filter(
      (action) => action.grantId.equals(grantId) && action.isOpen() && action.expiresAt.getTime() > at.getTime(),
    );
  }

  /**
   * Rejects actions in one step.
   *
   * @param actions - Undecided actions.
   * @param by - Who rejects.
   * @param at - When.
   * @returns The actions as decided.
   */
  rejectAll(actions: readonly PendingAction[], by: UserId, at: Date): PendingAction[] {
    return actions.map((action) => {
      const rejected = action.reject(by, at);
      this.storage.set(rejected.id.value, rejected);
      return rejected;
    });
  }

  private openIn(projectId: ProjectId): PendingAction[] {
    return [...this.storage.values()].filter((action) => action.projectId.equals(projectId) && action.isOpen());
  }

  private changeEach(
    select: (action: PendingAction) => boolean,
    change: (action: PendingAction) => PendingAction,
  ): PendingAction[] {
    const changed: PendingAction[] = [];
    for (const action of this.storage.values()) {
      if (!select(action)) continue;
      const next = change(action);
      this.storage.set(next.id.value, next);
      changed.push(next);
    }
    return changed;
  }
}
