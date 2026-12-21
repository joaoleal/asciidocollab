import { PrismaClient } from '@prisma/client';
import type { PendingAction as PendingActionRow } from '@prisma/client';
import { AgentGrantId, PendingAction, PendingActionId, ProjectId, UserId } from '@asciidocollab/domain';
import type { PendingActionDecision, PendingActionRepository } from '@asciidocollab/domain';
import { fromJsonColumn, fromJsonObjectColumn } from './json-column';

/**
 * Reads the stored list of effect lines.
 *
 * @param row - The stored row.
 * @returns The lines.
 * @throws {Error} When the column is not an array of strings.
 */
function toEffects(row: PendingActionRow): string[] {
  const effects = fromJsonColumn(row.effects);
  if (!Array.isArray(effects)) throw new Error('Pending action effects must be an array');
  return effects.map((line) => {
    if (typeof line !== 'string') throw new Error('Pending action effects must be lines of text');
    return line;
  });
}

/**
 * Rebuilds an action from its row, through the entity's own validation.
 *
 * @param row - The stored row.
 * @returns The pending action it holds, as the domain knows it.
 */
export function toDomainPendingAction(row: PendingActionRow): PendingAction {
  return PendingAction.create({
    id: PendingActionId.create(row.id),
    projectId: ProjectId.create(row.projectId),
    grantId: AgentGrantId.create(row.grantId),
    requestedById: row.requestedById === null ? null : UserId.create(row.requestedById),
    kind: row.kind,
    payload: fromJsonObjectColumn(row.payload, 'Pending action payload'),
    effects: toEffects(row),
    state: row.state,
    decidedById: row.decidedById === null ? null : UserId.create(row.decidedById),
    decidedAt: row.decidedAt,
    failureReason: row.failureReason,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
  });
}

/**
 * Stores pending actions in `pending_actions`. Every racing state change is one conditional
 * `UPDATE … WHERE state = 'PENDING'`, which Postgres serialises on the row, so of a decision racing a
 * cancellation, an expiry or another decision exactly one matches.
 */
export class PrismaPendingActionRepository implements PendingActionRepository {
  /** Wraps the shared Prisma client. */
  constructor(
    /** Client for the instance database. */
    private readonly prisma: PrismaClient,
  ) {}

  /**
   * @param action - The action as it should now be stored.
   * @returns Resolves once stored.
   * @throws {Error} Only on a storage failure.
   */
  async save(action: PendingAction): Promise<void> {
    const data = {
      requestedById: action.requestedById?.value ?? null,
      kind: action.kind,
      payload: action.payload,
      effects: [...action.effects],
      state: action.state,
      decidedById: action.decidedById?.value ?? null,
      decidedAt: action.decidedAt,
      failureReason: action.failureReason,
      expiresAt: action.expiresAt,
    };
    await this.prisma.pendingAction.upsert({
      where: { id: action.id.value },
      create: {
        id: action.id.value,
        projectId: action.projectId.value,
        grantId: action.grantId.value,
        createdAt: action.createdAt,
        ...data,
      },
      update: data,
    });
  }

  /**
   * @param projectId - The project the caller acts in.
   * @param id - The action the caller names.
   * @returns The action, or null when missing or in another project.
   * @throws {Error} Only on a storage failure.
   */
  async findById(projectId: ProjectId, id: PendingActionId): Promise<PendingAction | null> {
    const row = await this.prisma.pendingAction.findFirst({ where: { id: id.value, projectId: projectId.value } });
    return row === null ? null : toDomainPendingAction(row);
  }

  /**
   * @param projectId - The project whose review list is built.
   * @returns The pending actions, oldest first.
   * @throws {Error} Only on a storage failure.
   */
  async listOpenForProject(projectId: ProjectId): Promise<PendingAction[]> {
    const rows = await this.prisma.pendingAction.findMany({
      where: { projectId: projectId.value, state: 'PENDING' },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => toDomainPendingAction(row));
  }

  /**
   * @param projectId - The project the decider acts in.
   * @param id - The action the caller names.
   * @param decision - The target state, the decider and the time.
   * @returns The decided action, or null when another change got there first or it expired.
   * @throws {Error} Only on a storage failure.
   */
  async claimForDecision(
    projectId: ProjectId,
    id: PendingActionId,
    decision: PendingActionDecision,
  ): Promise<PendingAction | null> {
    const claimed = await this.prisma.pendingAction.updateMany({
      where: { id: id.value, projectId: projectId.value, state: 'PENDING', expiresAt: { gt: decision.at } },
      data: { state: decision.state, decidedById: decision.by.value, decidedAt: decision.at },
    });
    if (claimed.count === 0) return null;
    return this.findById(projectId, id);
  }

  /**
   * @param projectId - The project that went disabled.
   * @returns The actions this call cancelled.
   * @throws {Error} Only on a storage failure.
   */
  async cancelPendingForProject(projectId: ProjectId): Promise<PendingAction[]> {
    const rows = await this.prisma.pendingAction.updateManyAndReturn({
      where: { projectId: projectId.value, state: 'PENDING' },
      data: { state: 'CANCELLED' },
    });
    return rows.map((row) => toDomainPendingAction(row));
  }

  /**
   * @param at - The sweep's current time.
   * @returns The actions this call expired.
   * @throws {Error} Only on a storage failure.
   */
  async expireBefore(at: Date): Promise<PendingAction[]> {
    const rows = await this.prisma.pendingAction.updateManyAndReturn({
      where: { state: 'PENDING', expiresAt: { lte: at } },
      data: { state: 'EXPIRED' },
    });
    return rows.map((row) => toDomainPendingAction(row));
  }
}
