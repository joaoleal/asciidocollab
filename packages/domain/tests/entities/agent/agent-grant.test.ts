import {
  AGENT_GRANT_MAX_PATH_PATTERNS,
  AgentClientId,
  AgentGrant,
  AgentGrantId,
  AgentStateTransitionError,
  ProjectId,
  Timestamps,
  UserId,
  ValidationError,
} from '../../../src';
import type { AgentGrantData } from '../../../src';

const GRANTED = new Date('2026-12-01T10:00:00Z');
const DAY_MS = 24 * 60 * 60 * 1000;
const P1 = ProjectId.create('550e8400-e29b-41d4-a716-446655440011');
const P2 = ProjectId.create('550e8400-e29b-41d4-a716-446655440012');
const P3 = ProjectId.create('550e8400-e29b-41d4-a716-446655440013');

function fields(overrides: Partial<AgentGrantData> = {}): AgentGrantData {
  return {
    id: AgentGrantId.create('550e8400-e29b-41d4-a716-446655440001'),
    userId: UserId.create('550e8400-e29b-41d4-a716-446655440002'),
    agentClientId: AgentClientId.create('550e8400-e29b-41d4-a716-446655440003'),
    scopes: ['projects:read', 'files:read', 'files:write'],
    pathPatterns: [],
    allowRequestsFromEditors: false,
    expiresAt: new Date(GRANTED.getTime() + 30 * DAY_MS),
    lastUsedAt: GRANTED,
    state: 'ACTIVE',
    pauseReason: null,
    pausedAt: null,
    revokedReason: null,
    quotas: { editsPerDay: 2000, openSuggestionsPerProject: 500, suggestionsPerProposal: 200 },
    projects: [
      { projectId: P1, removedAt: null, removedReason: null },
      { projectId: P2, removedAt: null, removedReason: null },
    ],
    ...overrides,
  };
}

function build(overrides: Partial<AgentGrantData> = {}): AgentGrant {
  return AgentGrant.create(fields(overrides), new Timestamps(GRANTED, GRANTED));
}

const later = (ms: number): Date => new Date(GRANTED.getTime() + ms);

describe('AgentGrant', () => {
  describe('validation', () => {
    it('accepts a well-formed grant and de-duplicates its scopes', () => {
      const grant = build({ scopes: ['files:read', 'files:read'] });
      expect(grant.scopes).toEqual(['files:read']);
      expect(grant.liveProjectIds().map((id) => id.value)).toEqual([P1.value, P2.value]);
    });

    it('refuses a grant with no scope', () => {
      expect(() => build({ scopes: [] })).toThrow(ValidationError);
    });

    it('refuses an unknown scope', () => {
      expect(() => build({ scopes: ['admin'] })).toThrow(ValidationError);
    });

    it('refuses an unsafe path pattern', () => {
      expect(() => build({ pathPatterns: ['../secret/**'] })).toThrow(ValidationError);
    });

    it('refuses more path patterns than the cap, counting equal ones once', () => {
      const patterns = Array.from({ length: AGENT_GRANT_MAX_PATH_PATTERNS }, (_, index) => `docs/${index}/**`);
      expect(build({ pathPatterns: [...patterns, 'docs/0/**/**'] }).pathPatterns).toHaveLength(AGENT_GRANT_MAX_PATH_PATTERNS);
      expect(() => build({ pathPatterns: [...patterns, 'more/**'] })).toThrow(ValidationError);
    });

    it('refuses to narrow an unrestricted grant to more path patterns than the cap', () => {
      const patterns = Array.from({ length: AGENT_GRANT_MAX_PATH_PATTERNS + 1 }, (_, index) => `docs/${index}/**`);
      expect(() => build().narrow({ pathPatterns: patterns }, later(1000))).toThrow(ValidationError);
    });

    it('refuses an expiry at or before the grant was made', () => {
      expect(() => build({ expiresAt: GRANTED })).toThrow(ValidationError);
    });

    it('refuses a live grant with no live project', () => {
      expect(() =>
        build({ projects: [{ projectId: P1, removedAt: later(1000), removedReason: 'MEMBER_REMOVED' }] }),
      ).toThrow(ValidationError);
      expect(() => build({ projects: [] })).toThrow(ValidationError);
    });

    it('accepts a revoked grant with no live project', () => {
      const grant = build({
        state: 'REVOKED',
        revokedReason: 'NO_PROJECTS',
        projects: [{ projectId: P1, removedAt: later(1000), removedReason: 'MEMBER_REMOVED' }],
      });
      expect(grant.liveProjectIds()).toEqual([]);
    });

    it('refuses a project listed twice', () => {
      expect(() =>
        build({
          projects: [
            { projectId: P1, removedAt: null, removedReason: null },
            { projectId: P1, removedAt: null, removedReason: null },
          ],
        }),
      ).toThrow(ValidationError);
    });

    it('refuses a removed project row without a reason, or a live one with a reason', () => {
      expect(() => build({ projects: [{ projectId: P1, removedAt: later(1), removedReason: null }] })).toThrow(ValidationError);
      expect(() => build({ projects: [{ projectId: P1, removedAt: null, removedReason: 'USER_NARROWED' }] })).toThrow(
        ValidationError,
      );
    });

    it('requires a pause reason exactly when paused and a revocation reason exactly when revoked', () => {
      expect(() => build({ state: 'PAUSED' })).toThrow(ValidationError);
      expect(() => build({ state: 'REVOKED' })).toThrow(ValidationError);
      expect(() => build({ pauseReason: 'USER' })).toThrow(ValidationError);
      expect(() => build({ revokedReason: 'USER' })).toThrow(ValidationError);
      expect(build({ state: 'PAUSED', pauseReason: 'QUOTA', pausedAt: GRANTED }).pauseReason).toBe('QUOTA');
    });

    it('refuses quotas that are not positive whole numbers', () => {
      expect(() => build({ quotas: { editsPerDay: 0, openSuggestionsPerProject: 1, suggestionsPerProposal: 1 } })).toThrow(
        ValidationError,
      );
      expect(() => build({ quotas: { editsPerDay: 1.5, openSuggestionsPerProject: 1, suggestionsPerProposal: 1 } })).toThrow(
        ValidationError,
      );
    });
  });

  describe('issuing', () => {
    it('refuses an expiry beyond the instance maximum lifetime', () => {
      const maxLifetimeMs = 90 * DAY_MS;
      expect(() =>
        AgentGrant.issue(fields({ expiresAt: later(maxLifetimeMs + 1) }), { at: GRANTED, maxLifetimeMs }),
      ).toThrow(ValidationError);
      const grant = AgentGrant.issue(fields({ expiresAt: later(maxLifetimeMs) }), { at: GRANTED, maxLifetimeMs });
      expect(grant.createdAt).toEqual(GRANTED);
      expect(grant.state).toBe('ACTIVE');
    });

    it('refuses to issue a grant that is not active', () => {
      expect(() =>
        AgentGrant.issue(fields({ state: 'PAUSED', pauseReason: 'USER', pausedAt: GRANTED }), { at: GRANTED, maxLifetimeMs: 90 * DAY_MS }),
      ).toThrow(ValidationError);
    });
  });

  describe('use', () => {
    it('is usable while active and unexpired, on its live projects only', () => {
      const grant = build();
      expect(grant.isUsableAt(later(1000))).toBe(true);
      expect(grant.isUsableAt(grant.expiresAt)).toBe(false);
      expect(grant.coversProject(P1)).toBe(true);
      expect(grant.coversProject(P3)).toBe(false);
      expect(build({ state: 'PAUSED', pauseReason: 'USER', pausedAt: GRANTED }).isUsableAt(later(1000))).toBe(false);
    });

    it('reports whether it holds a scope', () => {
      expect(build().hasScope('files:write')).toBe(true);
      expect(build().hasScope('files:delete')).toBe(false);
    });

    it('advances the last use at most once a minute', () => {
      const grant = build();
      expect(grant.recordUse(later(59_999))).toBe(grant);
      const used = grant.recordUse(later(60_000));
      expect(used.lastUsedAt).toEqual(later(60_000));
      expect(used.recordUse(later(90_000))).toBe(used);
    });

    it('never moves the last use backwards', () => {
      const grant = build({ lastUsedAt: later(10 * 60_000) });
      expect(grant.recordUse(later(60_000))).toBe(grant);
    });
  });

  describe('pausing, resuming and revoking', () => {
    it('is paused only until it is resumed, revoked or expired', () => {
      const paused = build().pause('USER', later(1));
      expect(paused.isPausedAt(later(2))).toBe(true);
      expect(paused.isPausedAt(paused.expiresAt)).toBe(false);
      expect(paused.resume(later(2)).isPausedAt(later(3))).toBe(false);
      expect(paused.revoke('USER', later(2)).isPausedAt(later(3))).toBe(false);
      expect(build().isPausedAt(later(1))).toBe(false);
    });

    it('pauses an active grant with its reason and resumes it', () => {
      const paused = build().pause('QUOTA', later(1));
      expect(paused.state).toBe('PAUSED');
      expect(paused.pauseReason).toBe('QUOTA');
      const resumed = paused.resume(later(2));
      expect(resumed.state).toBe('ACTIVE');
      expect(resumed.pauseReason).toBeNull();
    });

    it('keeps the time it was paused through later changes, and forgets it once resumed or revoked', () => {
      const paused = build().pause('QUOTA', later(1));
      expect(paused.pausedAt).toEqual(later(1));
      const narrowed = paused.narrow({ projectIds: [P1] }, later(2)).removeProject(P2, 'MEMBER_REMOVED', later(3));
      expect(narrowed.withEditorRequests(true, later(4)).pausedAt).toEqual(later(1));
      expect(narrowed.updatedAt).toEqual(later(2));
      expect(paused.resume(later(5)).pausedAt).toBeNull();
      expect(paused.revoke('USER', later(5)).pausedAt).toBeNull();
      expect(build().pausedAt).toBeNull();
    });

    it('requires a pause time exactly when paused', () => {
      expect(() => build({ state: 'PAUSED', pauseReason: 'QUOTA', pausedAt: null })).toThrow(ValidationError);
      expect(() => build({ pausedAt: later(1) })).toThrow(ValidationError);
      expect(build({ state: 'PAUSED', pauseReason: 'QUOTA', pausedAt: later(1) }).pausedAt).toEqual(later(1));
    });

    it('refuses to pause a paused grant or resume an active one', () => {
      expect(() => build().resume(later(1))).toThrow(AgentStateTransitionError);
      expect(() => build().pause('USER', later(1)).pause('USER', later(2))).toThrow(AgentStateTransitionError);
    });

    it('revokes an active or paused grant for good, keeping the first reason', () => {
      const revoked = build().pause('USER', later(1)).revoke('REFRESH_REUSE', later(2));
      expect(revoked.state).toBe('REVOKED');
      expect(revoked.revokedReason).toBe('REFRESH_REUSE');
      expect(revoked.pauseReason).toBeNull();
      expect(revoked.revoke('USER', later(3))).toBe(revoked);
      expect(() => revoked.resume(later(3))).toThrow(AgentStateTransitionError);
      expect(() => revoked.pause('USER', later(3))).toThrow(AgentStateTransitionError);
    });
  });

  describe('project removal', () => {
    it('removes one project with its reason and keeps the row', () => {
      const grant = build().removeProject(P1, 'MEMBER_REMOVED', later(5));
      expect(grant.coversProject(P1)).toBe(false);
      expect(grant.projects).toHaveLength(2);
      expect(grant.projects[0]?.removedReason).toBe('MEMBER_REMOVED');
      expect(grant.state).toBe('ACTIVE');
    });

    it('revokes the grant when its last live project goes', () => {
      const grant = build().removeProject(P1, 'MEMBER_REMOVED', later(5)).removeProject(P2, 'OWNER_DISCONNECTED', later(6));
      expect(grant.state).toBe('REVOKED');
      expect(grant.revokedReason).toBe('NO_PROJECTS');
    });

    it('leaves a grant unchanged when the project is not live in it', () => {
      const grant = build();
      expect(grant.removeProject(P3, 'MEMBER_REMOVED', later(5))).toBe(grant);
      const removed = grant.removeProject(P1, 'MEMBER_REMOVED', later(5));
      expect(removed.removeProject(P1, 'OWNER_DISCONNECTED', later(6))).toBe(removed);
    });
  });

  describe('narrowing', () => {
    it('drops scopes, projects and editor requests and shortens the expiry', () => {
      const grant = build({ allowRequestsFromEditors: true }).narrow(
        {
          scopes: ['files:read'],
          projectIds: [P2],
          expiresAt: later(DAY_MS),
          allowRequestsFromEditors: false,
        },
        later(10),
      );
      expect(grant.scopes).toEqual(['files:read']);
      expect(grant.liveProjectIds().map((id) => id.value)).toEqual([P2.value]);
      expect(grant.projects[0]?.removedReason).toBe('USER_NARROWED');
      expect(grant.expiresAt).toEqual(later(DAY_MS));
      expect(grant.allowRequestsFromEditors).toBe(false);
    });

    it('adds path patterns to a grant that had none, and drops patterns from one that had some', () => {
      const restricted = build().narrow({ pathPatterns: ['docs/**', 'notes/*.adoc'] }, later(1));
      expect(restricted.pathPatterns.map((pattern) => pattern.value)).toEqual(['docs/**', 'notes/*.adoc']);
      const fewer = restricted.narrow({ pathPatterns: ['docs/**'] }, later(2));
      expect(fewer.pathPatterns.map((pattern) => pattern.value)).toEqual(['docs/**']);
      const deeper = fewer.narrow({ pathPatterns: ['docs/api/**'] }, later(3));
      expect(deeper.pathPatterns.map((pattern) => pattern.value)).toEqual(['docs/api/**']);
      expect(() => deeper.narrow({ pathPatterns: ['docs/**'] }, later(4))).toThrow(ValidationError);
    });

    it.each([
      ['a scope it lacks', { scopes: ['files:read', 'files:delete'] }],
      ['a project it lacks', { projectIds: [P1, P3] }],
      ['no project at all', { projectIds: [] }],
      ['no scope at all', { scopes: [] }],
      ['a later expiry', { expiresAt: later(31 * DAY_MS) }],
      ['editor requests it does not allow', { allowRequestsFromEditors: true }],
    ])('refuses to widen it with %s', (_case, change) => {
      expect(() => build().narrow(change, later(1))).toThrow(ValidationError);
    });

    it('refuses to drop every path pattern of a restricted grant, or to reach outside those it has', () => {
      const restricted = build({ pathPatterns: ['docs/**'] });
      expect(() => restricted.narrow({ pathPatterns: [] }, later(1))).toThrow(ValidationError);
      expect(() => restricted.narrow({ pathPatterns: ['docs/**', 'notes/**'] }, later(1))).toThrow(ValidationError);
    });

    it('refuses to narrow a revoked grant', () => {
      expect(() => build().revoke('USER', later(1)).narrow({ scopes: ['files:read'] }, later(2))).toThrow(
        AgentStateTransitionError,
      );
    });
  });
});
