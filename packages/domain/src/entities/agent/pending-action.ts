import { isPendingActionKind, isPendingActionState } from '@asciidocollab/primitives';
import type { PendingActionKind, PendingActionState } from '@asciidocollab/primitives';
import { ValidationError } from '../../errors/common/validation-error';
import { AgentStateTransitionError } from '../../errors/agent/agent-state-transition';
import { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import { PendingActionId } from '../../value-objects/ids/pending-action-id';
import { ProjectId } from '../../value-objects/ids/project-id';
import { UserId } from '../../value-objects/ids/user-id';
import type { JsonObject } from '../../types/json';

/** How long an undecided action waits before it expires: 24 hours. */
export const PENDING_ACTION_LIFETIME_MS = 24 * 60 * 60 * 1000;

/** Most characters of {@link PendingAction.summary}. */
const SUMMARY_MAX_LEN = 300;

/** States after which nothing more happens to an action. */
const FINAL_STATES: ReadonlySet<PendingActionState> = new Set<PendingActionState>([
  'APPLIED',
  'FAILED',
  'REJECTED',
  'EXPIRED',
  'CANCELLED',
]);

/** States that carry the person who decided. */
const DECIDED_STATES: ReadonlySet<PendingActionState> = new Set<PendingActionState>([
  'APPROVED',
  'APPLIED',
  'FAILED',
  'REJECTED',
]);

/** The fields an action is created or loaded from; enumerated fields arrive unchecked. */
export interface PendingActionData {
  /** Identifier of the action. */
  readonly id: PendingActionId;
  /** The project the action changes. */
  readonly projectId: ProjectId;
  /** The grant the agent acted under. */
  readonly grantId: AgentGrantId;
  /** The editor who asked the agent for the work, when it was asked by someone other than the grant's user. */
  readonly requestedById: UserId | null;
  /** What the agent wants to do. */
  readonly kind: string;
  /** The exact request, replayed on approval: file ids, versions, edits, target path, staged asset. */
  readonly payload: JsonObject;
  /** Human-readable lines naming exactly what the action removes or sends. */
  readonly effects: readonly string[];
  /** Where the action stands. */
  readonly state: string;
  /** Who approved or rejected it. */
  readonly decidedById: UserId | null;
  /** When it was approved or rejected. */
  readonly decidedAt: Date | null;
  /** Why an approved action could not be applied. */
  readonly failureReason: string | null;
  /** When an undecided action expires. */
  readonly expiresAt: Date;
  /** When the agent asked. */
  readonly createdAt: Date;
}

/**
 * An agent change that waits for a person's decision: a delete or move, an oversize edit, a binary
 * replacement, a push, or any direct write while the instance requires approval. Approval does not
 * apply it: the caller re-authorizes, re-checks the preconditions, then records `APPLIED` or `FAILED`.
 * Instances are immutable; every transition returns a new instance.
 *
 * @invariant `effects` is a non-empty list of non-empty lines.
 * @invariant `expiresAt` is after `createdAt`.
 * @invariant `decidedById` and `decidedAt` are set exactly in `APPROVED`, `APPLIED`, `FAILED` and `REJECTED`.
 * @invariant `failureReason` is set exactly in `FAILED`.
 * @invariant Transitions: `PENDING` to `APPROVED`, `REJECTED`, `EXPIRED` or `CANCELLED`; `APPROVED` to
 *   `APPLIED` or `FAILED`; every other state is final.
 */
export class PendingAction {
  private constructor(
    /** Identifier of the action. */
    public readonly id: PendingActionId,
    /** The project the action changes. */
    public readonly projectId: ProjectId,
    /** The grant the agent acted under. */
    public readonly grantId: AgentGrantId,
    /** The editor who asked the agent for the work, or null. */
    public readonly requestedById: UserId | null,
    /** What the agent wants to do. */
    public readonly kind: PendingActionKind,
    /** The exact request, replayed on approval. */
    public readonly payload: JsonObject,
    /** Lines naming exactly what the action removes or sends. */
    public readonly effects: readonly string[],
    /** Where the action stands. */
    public readonly state: PendingActionState,
    /** Who approved or rejected it, or null. */
    public readonly decidedById: UserId | null,
    /** When it was approved or rejected, or null. */
    public readonly decidedAt: Date | null,
    /** Why an approved action could not be applied, or null. */
    public readonly failureReason: string | null,
    /** When an undecided action expires. */
    public readonly expiresAt: Date,
    /** When the agent asked. */
    public readonly createdAt: Date,
  ) {}

  /**
   * Validates the fields and builds an action, both for a new request and when loading a stored one.
   *
   * @param data - The action's fields; enumerated ones are checked against their closed sets.
   * @returns The validated action.
   * @throws {ValidationError} If any field breaks an invariant listed on the class.
   */
  static create(data: PendingActionData): PendingAction {
    if (!isPendingActionKind(data.kind)) throw new ValidationError(`Unknown pending action kind: ${data.kind}`);
    if (!isPendingActionState(data.state)) throw new ValidationError(`Unknown pending action state: ${data.state}`);
    if (data.effects.length === 0 || data.effects.some((line) => line.trim().length === 0)) {
      throw new ValidationError('A pending action lists what it removes or sends');
    }
    if (data.expiresAt.getTime() <= data.createdAt.getTime()) {
      throw new ValidationError('A pending action must expire after it was requested');
    }
    const decided = data.decidedById !== null && data.decidedAt !== null;
    const undecided = data.decidedById === null && data.decidedAt === null;
    if (DECIDED_STATES.has(data.state) ? !decided : !undecided) {
      throw new ValidationError(`A ${data.state} pending action has a decider exactly when it was decided`);
    }
    if ((data.state === 'FAILED') !== (data.failureReason !== null)) {
      throw new ValidationError('A pending action has a failure reason exactly when it failed');
    }
    if (data.failureReason?.trim().length === 0) {
      throw new ValidationError('A failed pending action needs a reason');
    }
    return new PendingAction(
      data.id,
      data.projectId,
      data.grantId,
      data.requestedById,
      data.kind,
      data.payload,
      [...data.effects],
      data.state,
      data.decidedById,
      data.decidedAt === null ? null : new Date(data.decidedAt),
      data.failureReason,
      new Date(data.expiresAt),
      new Date(data.createdAt),
    );
  }

  /**
   * Tells whether the action still waits for a decision.
   *
   * @returns True while `PENDING`.
   */
  isOpen(): boolean {
    return this.state === 'PENDING';
  }

  /**
   * Says in one line what the action does, for records that outlive it. Half an emoji left by the cut is
   * replaced, since PostgreSQL refuses it in JSON.
   *
   * @returns The first line of its first effect, cut to {@link SUMMARY_MAX_LEN} characters.
   */
  get summary(): string {
    return this.effects[0].split('\n', 1)[0].slice(0, SUMMARY_MAX_LEN).toWellFormed();
  }

  /**
   * Measures what keeping the action takes: its request and its lines, which may both carry whole texts.
   *
   * @returns The bytes of both as JSON.
   */
  get storedBytes(): number {
    return Buffer.byteLength(JSON.stringify([this.payload, this.effects]), 'utf8');
  }

  /**
   * Tells whether nothing more can happen to the action.
   *
   * @returns True in `APPLIED`, `FAILED`, `REJECTED`, `EXPIRED` and `CANCELLED`.
   */
  isFinal(): boolean {
    return FINAL_STATES.has(this.state);
  }

  /**
   * Records a person's approval; the caller then re-authorizes and applies the action.
   *
   * @param by - Who approved.
   * @param at - When; must be before the expiry.
   * @returns The action, `APPROVED`.
   * @throws {AgentStateTransitionError} Unless the action is `PENDING` and unexpired at `at`.
   */
  approve(by: UserId, at: Date): PendingAction {
    this.assertDecidable(at);
    return this.next('APPROVED', { decidedById: by, decidedAt: at });
  }

  /**
   * Records a person's rejection.
   *
   * @param by - Who rejected.
   * @param at - When; must be before the expiry.
   * @returns The action, `REJECTED`.
   * @throws {AgentStateTransitionError} Unless the action is `PENDING` and unexpired at `at`.
   */
  reject(by: UserId, at: Date): PendingAction {
    this.assertDecidable(at);
    return this.next('REJECTED', { decidedById: by, decidedAt: at });
  }

  /**
   * Ends an undecided action whose time ran out.
   *
   * @param at - The sweep's current time.
   * @returns The action, `EXPIRED`.
   * @throws {AgentStateTransitionError} Unless the action is `PENDING` and its expiry has passed.
   */
  expire(at: Date): PendingAction {
    this.assertState('PENDING', 'EXPIRED');
    if (at.getTime() < this.expiresAt.getTime()) {
      throw new AgentStateTransitionError('A pending action cannot expire before its expiry');
    }
    return this.next('EXPIRED', {});
  }

  /**
   * Ends an undecided action because its project stopped allowing agents.
   *
   * @returns The action, `CANCELLED`.
   * @throws {AgentStateTransitionError} Unless the action is `PENDING`.
   */
  cancel(): PendingAction {
    this.assertState('PENDING', 'CANCELLED');
    return this.next('CANCELLED', {});
  }

  /**
   * Records that an approved action took effect.
   *
   * @returns A copy in the final state that says the change took effect.
   * @throws {AgentStateTransitionError} Unless the action is `APPROVED`.
   */
  markApplied(): PendingAction {
    this.assertState('APPROVED', 'APPLIED');
    return this.next('APPLIED', {});
  }

  /**
   * Records that an approved action could not take effect, for instance because the file changed.
   *
   * @param reason - What stopped it, in words the approver understands.
   * @returns A copy in the final state that carries the reason.
   * @throws {AgentStateTransitionError} Unless the action is `APPROVED`.
   * @throws {ValidationError} If the reason is empty.
   */
  markFailed(reason: string): PendingAction {
    this.assertState('APPROVED', 'FAILED');
    return this.next('FAILED', { failureReason: reason });
  }

  private assertDecidable(at: Date): void {
    this.assertState('PENDING', 'decided');
    if (at.getTime() >= this.expiresAt.getTime()) {
      throw new AgentStateTransitionError('A pending action cannot be decided after it expired');
    }
  }

  private assertState(from: PendingActionState, to: string): void {
    if (this.state !== from) {
      throw new AgentStateTransitionError(`A pending action that is ${this.state} cannot be ${to}`);
    }
  }

  private next(
    state: PendingActionState,
    change: Partial<Pick<PendingActionData, 'decidedById' | 'decidedAt' | 'failureReason'>>,
  ): PendingAction {
    return PendingAction.create({
      id: this.id,
      projectId: this.projectId,
      grantId: this.grantId,
      requestedById: this.requestedById,
      kind: this.kind,
      payload: this.payload,
      effects: this.effects,
      state,
      decidedById: this.decidedById,
      decidedAt: this.decidedAt,
      failureReason: this.failureReason,
      expiresAt: this.expiresAt,
      createdAt: this.createdAt,
      ...change,
    });
  }
}
