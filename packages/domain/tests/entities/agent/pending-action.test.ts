import {
  AgentGrantId,
  AgentStateTransitionError,
  PendingAction,
  PendingActionId,
  ProjectId,
  UserId,
  ValidationError,
} from '../../../src';
import type { PendingActionData } from '../../../src';

const CREATED = new Date('2026-12-01T10:00:00Z');
const EXPIRES = new Date('2026-12-02T10:00:00Z');
const DECIDER = UserId.create('550e8400-e29b-41d4-a716-446655440002');
const soon = new Date('2026-12-01T11:00:00Z');

function fields(overrides: Partial<PendingActionData> = {}): PendingActionData {
  return {
    id: PendingActionId.create('550e8400-e29b-41d4-a716-446655440001'),
    projectId: ProjectId.create('550e8400-e29b-41d4-a716-446655440011'),
    grantId: AgentGrantId.create('550e8400-e29b-41d4-a716-446655440031'),
    requestedById: null,
    kind: 'DELETE',
    payload: { fileNodeId: '550e8400-e29b-41d4-a716-446655440041', version: 3 },
    effects: ['Deletes chapters/intro.adoc (2,431 characters)'],
    state: 'PENDING',
    decidedById: null,
    decidedAt: null,
    failureReason: null,
    expiresAt: EXPIRES,
    createdAt: CREATED,
    ...overrides,
  };
}

const pending = (): PendingAction => PendingAction.create(fields());

describe('PendingAction', () => {
  describe('summary', () => {
    it('is the first line of the first effect, cut to 300 characters', () => {
      expect(PendingAction.create(fields({ effects: ['Moves a.adoc\nto b.adoc', 'More'] })).summary).toBe('Moves a.adoc');
      expect(PendingAction.create(fields({ effects: ['x'.repeat(301)] })).summary).toBe('x'.repeat(300));
    });

    it('stays text a database accepts when the cut falls inside an emoji', () => {
      const { summary } = PendingAction.create(fields({ effects: [`${'x'.repeat(299)}\u{1F600} and more`] }));
      expect(summary.isWellFormed()).toBe(true);
      expect(summary.startsWith('x'.repeat(299))).toBe(true);
    });
  });

  describe('validation', () => {
    it('accepts a pending action', () => {
      const action = pending();
      expect(action.kind).toBe('DELETE');
      expect(action.isOpen()).toBe(true);
    });

    it('refuses an unknown kind or state', () => {
      expect(() => PendingAction.create(fields({ kind: 'RENAME' }))).toThrow(ValidationError);
      expect(() => PendingAction.create(fields({ state: 'DONE' }))).toThrow(ValidationError);
    });

    it('refuses an action that lists nothing it does', () => {
      expect(() => PendingAction.create(fields({ effects: [] }))).toThrow(ValidationError);
      expect(() => PendingAction.create(fields({ effects: [''] }))).toThrow(ValidationError);
    });

    it('refuses an expiry at or before creation', () => {
      expect(() => PendingAction.create(fields({ expiresAt: CREATED }))).toThrow(ValidationError);
    });

    it('refuses a decided action without its decider, and a pending one with a decider', () => {
      expect(() => PendingAction.create(fields({ state: 'APPROVED' }))).toThrow(ValidationError);
      expect(() => PendingAction.create(fields({ decidedById: DECIDER, decidedAt: soon }))).toThrow(ValidationError);
    });

    it('refuses a failed action without its reason, and a reason on any other', () => {
      expect(() =>
        PendingAction.create(fields({ state: 'FAILED', decidedById: DECIDER, decidedAt: soon })),
      ).toThrow(ValidationError);
      expect(() => PendingAction.create(fields({ failureReason: 'gone' }))).toThrow(ValidationError);
    });
  });

  describe('transitions', () => {
    it('approves, then applies', () => {
      const approved = pending().approve(DECIDER, soon);
      expect(approved.state).toBe('APPROVED');
      expect(approved.decidedById?.equals(DECIDER)).toBe(true);
      expect(approved.decidedAt).toEqual(soon);
      expect(approved.isOpen()).toBe(false);
      expect(approved.markApplied().state).toBe('APPLIED');
    });

    it('approves, then fails with a reason', () => {
      const failed = pending().approve(DECIDER, soon).markFailed('The file changed since the request');
      expect(failed.state).toBe('FAILED');
      expect(failed.failureReason).toBe('The file changed since the request');
    });

    it('rejects', () => {
      const rejected = pending().reject(DECIDER, soon);
      expect(rejected.state).toBe('REJECTED');
      expect(rejected.decidedById?.equals(DECIDER)).toBe(true);
    });

    it('cancels and expires', () => {
      expect(pending().cancel().state).toBe('CANCELLED');
      expect(pending().expire(EXPIRES).state).toBe('EXPIRED');
    });

    it('refuses to expire before its time', () => {
      expect(() => pending().expire(soon)).toThrow(AgentStateTransitionError);
    });

    it('refuses a decision once it has expired, even if no sweep has run', () => {
      expect(() => pending().approve(DECIDER, EXPIRES)).toThrow(AgentStateTransitionError);
      expect(() => pending().reject(DECIDER, EXPIRES)).toThrow(AgentStateTransitionError);
    });

    it.each([
      ['approve an approved action', (action: PendingAction) => action.approve(DECIDER, soon)],
      ['reject an approved action', (action: PendingAction) => action.reject(DECIDER, soon)],
      ['cancel an approved action', (action: PendingAction) => action.cancel()],
    ])('refuses to %s', (_case, transition) => {
      expect(() => transition(pending().approve(DECIDER, soon))).toThrow(AgentStateTransitionError);
    });

    it('refuses to apply or fail an action that was not approved', () => {
      expect(() => pending().markApplied()).toThrow(AgentStateTransitionError);
      expect(() => pending().markFailed('x')).toThrow(AgentStateTransitionError);
      expect(() => pending().reject(DECIDER, soon).markApplied()).toThrow(AgentStateTransitionError);
    });

    it('refuses an empty failure reason', () => {
      expect(() => pending().approve(DECIDER, soon).markFailed('')).toThrow(ValidationError);
    });
  });
});
