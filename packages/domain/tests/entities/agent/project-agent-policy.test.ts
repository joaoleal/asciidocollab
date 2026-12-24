import { AgentClientId, AgentPolicyNeedsGitError, ProjectAgentPolicy, ProjectId, UserId, ValidationError } from '../../../src';
import type { ProjectAgentPolicyData } from '../../../src';

const PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440011');
const OWNER = UserId.create('550e8400-e29b-41d4-a716-446655440002');
const CLIENT_A = AgentClientId.create('550e8400-e29b-41d4-a716-446655440021');
const CLIENT_B = AgentClientId.create('550e8400-e29b-41d4-a716-446655440022');
const AT = new Date('2026-12-01T10:00:00Z');
const THRESHOLDS = { deletionThresholdPercent: 20, deletionThresholdChars: 2000 };

function fields(overrides: Partial<ProjectAgentPolicyData> = {}): ProjectAgentPolicyData {
  return {
    projectId: PROJECT,
    mode: 'ALLOWED',
    allowDirectEdits: false,
    allowNewFiles: true,
    allowGitCommits: false,
    allowPushRequests: false,
    deleteMove: 'WITH_APPROVAL',
    deletionThresholdPercent: 20,
    deletionThresholdChars: 2000,
    allowedClientIds: null,
    updatedById: OWNER,
    updatedAt: AT,
    ...overrides,
  };
}

describe('ProjectAgentPolicy', () => {
  it('reads a missing row as the disabled default with the instance thresholds', () => {
    const policy = ProjectAgentPolicy.defaultFor(PROJECT, { deletionThresholdPercent: 30, deletionThresholdChars: 500 });
    expect(policy.mode).toBe('DISABLED');
    expect(policy.allowDirectEdits).toBe(false);
    expect(policy.allowNewFiles).toBe(true);
    expect(policy.allowGitCommits).toBe(false);
    expect(policy.allowPushRequests).toBe(false);
    expect(policy.deleteMove).toBe('WITH_APPROVAL');
    expect(policy.deletionThresholdPercent).toBe(30);
    expect(policy.deletionThresholdChars).toBe(500);
    expect(policy.allowedClientIds).toBeNull();
    expect(policy.updatedById).toBeNull();
  });

  describe('validation', () => {
    it('refuses an unknown mode or delete-and-move choice', () => {
      expect(() => ProjectAgentPolicy.create(fields({ mode: 'ON' }))).toThrow(ValidationError);
      expect(() => ProjectAgentPolicy.create(fields({ deleteMove: 'ALWAYS' }))).toThrow(ValidationError);
    });

    it.each([0, 101, 12.5])('refuses the deletion threshold percentage %s', (deletionThresholdPercent) => {
      expect(() => ProjectAgentPolicy.create(fields({ deletionThresholdPercent }))).toThrow(ValidationError);
    });

    it.each([-1, 1.5])('refuses the deletion threshold character count %s', (deletionThresholdChars) => {
      expect(() => ProjectAgentPolicy.create(fields({ deletionThresholdChars }))).toThrow(ValidationError);
    });

    it('drops a client listed twice', () => {
      const policy = ProjectAgentPolicy.create(fields({ allowedClientIds: [CLIENT_A, CLIENT_A] }));
      expect(policy.allowedClientIds).toEqual([CLIENT_A]);
    });
  });

  describe('allowed clients', () => {
    it('lets every client in when the list is unset', () => {
      expect(ProjectAgentPolicy.create(fields()).allowsClient(CLIENT_A)).toBe(true);
    });

    it('lets only listed clients in when the list is set', () => {
      const policy = ProjectAgentPolicy.create(fields({ allowedClientIds: [CLIENT_A] }));
      expect(policy.allowsClient(CLIENT_A)).toBe(true);
      expect(policy.allowsClient(CLIENT_B)).toBe(false);
      expect(ProjectAgentPolicy.create(fields({ allowedClientIds: [] })).allowsClient(CLIENT_A)).toBe(false);
    });
  });

  describe('changes', () => {
    const later = new Date('2026-12-02T10:00:00Z');

    it('applies a change and records who made it and when', () => {
      const policy = ProjectAgentPolicy.defaultFor(PROJECT, THRESHOLDS).change(
        { mode: 'SUGGEST_ONLY', allowedClientIds: [CLIENT_B] },
        { gitConnected: false, by: OWNER, at: later },
      );
      expect(policy.mode).toBe('SUGGEST_ONLY');
      expect(policy.allowedClientIds).toEqual([CLIENT_B]);
      expect(policy.updatedById?.equals(OWNER)).toBe(true);
      expect(policy.updatedAt).toEqual(later);
    });

    it('refuses direct edits or unreviewed deletes while no git repository is connected', () => {
      const policy = ProjectAgentPolicy.create(fields());
      expect(() => policy.change({ allowDirectEdits: true }, { gitConnected: false, by: OWNER, at: later })).toThrow(
        AgentPolicyNeedsGitError,
      );
      expect(() =>
        policy.change({ deleteMove: 'WITHOUT_APPROVAL' }, { gitConnected: false, by: OWNER, at: later }),
      ).toThrow(AgentPolicyNeedsGitError);
    });

    it('allows direct edits and unreviewed deletes while a git repository is connected', () => {
      const policy = ProjectAgentPolicy.create(fields()).change(
        { allowDirectEdits: true, deleteMove: 'WITHOUT_APPROVAL' },
        { gitConnected: true, by: OWNER, at: later },
      );
      expect(policy.allowDirectEdits).toBe(true);
      expect(policy.deleteMove).toBe('WITHOUT_APPROVAL');
    });

    it('validates the changed thresholds', () => {
      expect(() =>
        ProjectAgentPolicy.create(fields()).change({ deletionThresholdPercent: 0 }, { gitConnected: true, by: OWNER, at: later }),
      ).toThrow(ValidationError);
    });
  });

  describe('without git', () => {
    it('falls back to the reviewed equivalents', () => {
      const policy = ProjectAgentPolicy.create(fields({ allowDirectEdits: true, deleteMove: 'WITHOUT_APPROVAL' }));
      const reset = policy.resetForNoGit(new Date('2026-12-03T10:00:00Z'));
      expect(reset.allowDirectEdits).toBe(false);
      expect(reset.deleteMove).toBe('WITH_APPROVAL');
      expect(reset.mode).toBe('ALLOWED');
      expect(reset.updatedAt).toEqual(new Date('2026-12-03T10:00:00Z'));
    });

    it('is unchanged when nothing relied on git', () => {
      const policy = ProjectAgentPolicy.create(fields({ deleteMove: 'NEVER' }));
      expect(policy.resetForNoGit(new Date('2026-12-03T10:00:00Z'))).toBe(policy);
    });

    it('reads the unreviewed choices as off while no git repository is connected', () => {
      const policy = ProjectAgentPolicy.create(fields({ allowDirectEdits: true, deleteMove: 'WITHOUT_APPROVAL' }));
      expect(policy.effectiveDirectEdits(true)).toBe(true);
      expect(policy.effectiveDirectEdits(false)).toBe(false);
      expect(policy.effectiveDeleteMove(true)).toBe('WITHOUT_APPROVAL');
      expect(policy.effectiveDeleteMove(false)).toBe('WITH_APPROVAL');
      expect(ProjectAgentPolicy.create(fields({ deleteMove: 'NEVER' })).effectiveDeleteMove(false)).toBe('NEVER');
    });
  });
});
