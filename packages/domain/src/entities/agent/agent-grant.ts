import {
  isAgentGrantPauseReason,
  isAgentGrantProjectRemovedReason,
  isAgentGrantRevokedReason,
  isAgentGrantState,
} from '@asciidocollab/primitives';
import type {
  AgentGrantPauseReason,
  AgentGrantProjectRemovedReason,
  AgentGrantRevokedReason,
  AgentGrantState,
  AgentScope,
} from '@asciidocollab/primitives';
import { ValidationError } from '../../errors/common/validation-error';
import { AgentStateTransitionError } from '../../errors/agent/agent-state-transition';
import { AgentClientId } from '../../value-objects/ids/agent-client-id';
import { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import { ProjectId } from '../../value-objects/ids/project-id';
import { UserId } from '../../value-objects/ids/user-id';
import { Timestamps } from '../../value-objects/common/timestamps';
import { Scope } from '../../value-objects/agent/scope';
import { PathPattern } from '../../value-objects/agent/path-pattern';

/** Shortest gap between two recorded uses, so a busy agent does not write its grant on every request. */
export const AGENT_GRANT_USE_RECORD_INTERVAL_MS = 60_000;

/** Most path patterns one grant may hold; every listed file and search result is matched against them. */
export const AGENT_GRANT_MAX_PATH_PATTERNS = 50;

/** The per-grant limits the user accepted at consent. */
export interface AgentGrantQuotas {
  /** Applied writes a day (edits, creations, uploads, deletes, moves, commits), counted per UTC day. */
  readonly editsPerDay: number;
  /** Open suggestions the agent may hold in one project at once. */
  readonly openSuggestionsPerProject: number;
  /** Suggestions one proposal may carry. */
  readonly suggestionsPerProposal: number;
}

/** One project a grant covers, kept after removal for the audit trail. */
export interface AgentGrantProject {
  /** The covered project. */
  readonly projectId: ProjectId;
  /** When the project stopped being covered; null while it is live. */
  readonly removedAt: Date | null;
  /** Why it stopped being covered; set exactly when `removedAt` is. */
  readonly removedReason: AgentGrantProjectRemovedReason | null;
}

/** A grant's project row as loaded or proposed, with its reason unchecked. */
export interface AgentGrantProjectData {
  /** The covered project. */
  readonly projectId: ProjectId;
  /** When the project stopped being covered, or null. */
  readonly removedAt: Date | null;
  /** Why it stopped being covered, or null. */
  readonly removedReason: string | null;
}

/** The fields a grant is created or loaded from; enumerated fields arrive unchecked. */
export interface AgentGrantData {
  /** Identifier of the delegation. */
  readonly id: AgentGrantId;
  /** The user who delegated. */
  readonly userId: UserId;
  /** The client the user delegated to. */
  readonly agentClientId: AgentClientId;
  /** Delegated scopes. */
  readonly scopes: readonly string[];
  /** Project-relative globs limiting the paths the agent reaches; empty means the whole project. */
  readonly pathPatterns: readonly string[];
  /** Whether editors of the covered projects may send the agent requests. */
  readonly allowRequestsFromEditors: boolean;
  /** When the delegation ends on its own. */
  readonly expiresAt: Date;
  /** When the agent last used the grant, recorded at most once a minute. */
  readonly lastUsedAt: Date;
  /** Lifecycle state. */
  readonly state: string;
  /** Why the grant is paused, when it is. */
  readonly pauseReason: string | null;
  /** When the grant was paused, while it is; null otherwise. */
  readonly pausedAt: Date | null;
  /** Why the grant was revoked, when it was. */
  readonly revokedReason: string | null;
  /** Limits accepted at consent. */
  readonly quotas: AgentGrantQuotas;
  /** Every project the grant covers or once covered. */
  readonly projects: readonly AgentGrantProjectData[];
}

/** What a user may change on a grant without a new consent: every field only ever narrows. */
export interface AgentGrantNarrowing {
  /** The scopes to keep; a subset of the current ones. */
  readonly scopes?: readonly string[];
  /** The projects to keep; a subset of the live ones. */
  readonly projectIds?: readonly ProjectId[];
  /** The path patterns to keep; any list for an unrestricted grant, a subset of the current ones otherwise. */
  readonly pathPatterns?: readonly string[];
  /** A new expiry no later than the current one. */
  readonly expiresAt?: Date;
  /** Only `false` narrows. */
  readonly allowRequestsFromEditors?: boolean;
}

/** The moment a grant is issued and the instance's longest allowed lifetime at that moment. */
export interface AgentGrantIssue {
  /** When consent was given. */
  readonly at: Date;
  /** The instance's maximum grant lifetime, in ms. */
  readonly maxLifetimeMs: number;
}

/** The fields of a validated grant, used to build the next instance on every change. */
interface GrantFields {
  readonly id: AgentGrantId;
  readonly userId: UserId;
  readonly agentClientId: AgentClientId;
  readonly scopes: readonly AgentScope[];
  readonly pathPatterns: readonly PathPattern[];
  readonly allowRequestsFromEditors: boolean;
  readonly expiresAt: Date;
  readonly lastUsedAt: Date;
  readonly state: AgentGrantState;
  readonly pauseReason: AgentGrantPauseReason | null;
  readonly pausedAt: Date | null;
  readonly revokedReason: AgentGrantRevokedReason | null;
  readonly quotas: AgentGrantQuotas;
  readonly projects: readonly AgentGrantProject[];
}

/**
 * Validates scopes and drops duplicates.
 *
 * @param values - Scopes as stored or requested.
 * @returns The scopes in first-seen order.
 */
function toScopes(values: readonly string[]): AgentScope[] {
  const scopes: AgentScope[] = [];
  for (const value of values) {
    const scope = Scope.create(value).value;
    if (!scopes.includes(scope)) scopes.push(scope);
  }
  return scopes;
}

/**
 * Validates the path patterns of a grant, or of a request for one, and drops duplicates.
 *
 * @param values - Patterns as stored or requested.
 * @returns The patterns in first-seen order.
 * @throws {ValidationError} If one is malformed or there are more than the cap.
 */
export function grantPathPatterns(values: readonly string[]): PathPattern[] {
  const patterns: PathPattern[] = [];
  for (const value of values) {
    const candidate = PathPattern.create(value);
    if (!patterns.some((pattern) => pattern.equals(candidate))) patterns.push(candidate);
    if (patterns.length > AGENT_GRANT_MAX_PATH_PATTERNS) {
      throw new ValidationError(`An agent grant holds at most ${AGENT_GRANT_MAX_PATH_PATTERNS} path patterns`);
    }
  }
  return patterns;
}

/**
 * Validates one project row.
 *
 * @param row - The row as stored or proposed.
 * @returns The row with its reason narrowed.
 */
function toProjectRow(row: AgentGrantProjectData): AgentGrantProject {
  if ((row.removedAt === null) !== (row.removedReason === null)) {
    throw new ValidationError('A removed grant project needs both a removal time and a reason');
  }
  if (row.removedReason === null) return { projectId: row.projectId, removedAt: null, removedReason: null };
  if (!isAgentGrantProjectRemovedReason(row.removedReason)) {
    throw new ValidationError(`Unknown grant project removal reason: ${row.removedReason}`);
  }
  return { projectId: row.projectId, removedAt: row.removedAt, removedReason: row.removedReason };
}

/**
 * Validates one quota.
 *
 * @param name - The quota's field name, for the error message.
 * @param value - The limit to check.
 */
function assertQuota(name: string, value: number): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new ValidationError(`Agent grant quota ${name} must be a positive whole number`);
  }
}

/**
 * One user's delegation to one agent client: which scopes, on which projects and paths, until when.
 * The user's current project role is never stored here; it is intersected on every request. Instances
 * are immutable; every change returns a new instance.
 *
 * @invariant `scopes` is non-empty and holds no duplicate.
 * @invariant `pathPatterns` holds no duplicate and at most `AGENT_GRANT_MAX_PATH_PATTERNS`.
 * @invariant `expiresAt` is after the grant's creation.
 * @invariant A grant that is not `REVOKED` has at least one live project.
 * @invariant No project appears twice; a removed project row carries its removal reason.
 * @invariant `pauseReason` and `pausedAt` are set exactly when `PAUSED`; `revokedReason` exactly when `REVOKED`.
 * @invariant `REVOKED` is terminal.
 * @invariant Narrowing is the only change to scopes, projects, paths, expiry and editor requests; widening
 *   needs a new consent, that is, a new grant.
 */
export class AgentGrant {
  /** Identifier of the delegation. */
  public readonly id: AgentGrantId;
  /** The user who delegated. */
  public readonly userId: UserId;
  /** The client the user delegated to. */
  public readonly agentClientId: AgentClientId;
  /** Delegated scopes, without duplicates. */
  public readonly scopes: readonly AgentScope[];
  /** Path patterns limiting the paths the agent reaches; empty means the whole project. */
  public readonly pathPatterns: readonly PathPattern[];
  /** Whether editors of the covered projects may send the agent requests. */
  public readonly allowRequestsFromEditors: boolean;
  /** When the delegation ends on its own. */
  public readonly expiresAt: Date;
  /** When the agent last used the grant, recorded at most once a minute. */
  public readonly lastUsedAt: Date;
  /** Lifecycle state. */
  public readonly state: AgentGrantState;
  /** Why the grant is paused, or null. */
  public readonly pauseReason: AgentGrantPauseReason | null;
  /**
   * When the grant was paused, or null. Kept apart from `updatedAt`, which other changes to a paused grant
   * move, so the day a quota pause belongs to is never lost.
   */
  public readonly pausedAt: Date | null;
  /** Why the grant was revoked, or null. */
  public readonly revokedReason: AgentGrantRevokedReason | null;
  /** Limits accepted at consent. */
  public readonly quotas: AgentGrantQuotas;
  /** Every project the grant covers or once covered, in the order they were granted. */
  public readonly projects: readonly AgentGrantProject[];
  private readonly timestamps: Timestamps;

  private constructor(fields: GrantFields, timestamps: Timestamps) {
    this.id = fields.id;
    this.userId = fields.userId;
    this.agentClientId = fields.agentClientId;
    this.scopes = fields.scopes;
    this.pathPatterns = fields.pathPatterns;
    this.allowRequestsFromEditors = fields.allowRequestsFromEditors;
    this.expiresAt = new Date(fields.expiresAt);
    this.lastUsedAt = new Date(fields.lastUsedAt);
    this.state = fields.state;
    this.pauseReason = fields.pauseReason;
    this.pausedAt = fields.pausedAt === null ? null : new Date(fields.pausedAt);
    this.revokedReason = fields.revokedReason;
    this.quotas = fields.quotas;
    this.projects = fields.projects;
    this.timestamps = timestamps;
  }

  /**
   * Validates the fields and builds a grant, for loading a stored one; a new grant goes through
   * {@link AgentGrant.issue}, which also checks the instance's maximum lifetime.
   *
   * @param data - The grant's fields; enumerated ones are checked against their closed sets.
   * @param timestamps - Creation and last-change times; defaults to now.
   * @returns The validated grant.
   * @throws {ValidationError} If any field breaks an invariant listed on the class.
   */
  static create(data: AgentGrantData, timestamps: Timestamps = new Timestamps()): AgentGrant {
    if (!isAgentGrantState(data.state)) throw new ValidationError(`Unknown agent grant state: ${data.state}`);
    const pauseReason = data.pauseReason;
    if (pauseReason !== null && !isAgentGrantPauseReason(pauseReason)) {
      throw new ValidationError(`Unknown agent grant pause reason: ${pauseReason}`);
    }
    const revokedReason = data.revokedReason;
    if (revokedReason !== null && !isAgentGrantRevokedReason(revokedReason)) {
      throw new ValidationError(`Unknown agent grant revocation reason: ${revokedReason}`);
    }
    return AgentGrant.validated(
      {
        id: data.id,
        userId: data.userId,
        agentClientId: data.agentClientId,
        scopes: toScopes(data.scopes),
        pathPatterns: grantPathPatterns(data.pathPatterns),
        allowRequestsFromEditors: data.allowRequestsFromEditors,
        expiresAt: data.expiresAt,
        lastUsedAt: data.lastUsedAt,
        state: data.state,
        pauseReason,
        pausedAt: data.pausedAt,
        revokedReason,
        quotas: data.quotas,
        projects: data.projects.map((row) => toProjectRow(row)),
      },
      timestamps,
    );
  }

  /**
   * Builds the grant a consent produces: active, created at the consent, and ending within the
   * instance's maximum lifetime.
   *
   * @param data - The grant as consented to.
   * @param issue - When consent was given and the instance's maximum lifetime.
   * @returns The new grant.
   * @throws {ValidationError} If the grant is not active, outlives the maximum, or breaks another invariant.
   */
  static issue(data: AgentGrantData, issue: AgentGrantIssue): AgentGrant {
    if (data.state !== 'ACTIVE') throw new ValidationError('A new agent grant is active');
    if (data.expiresAt.getTime() > issue.at.getTime() + issue.maxLifetimeMs) {
      throw new ValidationError("An agent grant cannot outlive the instance's maximum grant lifetime");
    }
    return AgentGrant.create(data, new Timestamps(issue.at, issue.at));
  }

  private static validated(fields: GrantFields, timestamps: Timestamps): AgentGrant {
    if (fields.scopes.length === 0) throw new ValidationError('An agent grant needs at least one scope');
    if (fields.expiresAt.getTime() <= timestamps.createdAt.getTime()) {
      throw new ValidationError('An agent grant must expire after it was made');
    }
    const seen = new Set<string>();
    for (const row of fields.projects) {
      if (seen.has(row.projectId.value)) throw new ValidationError('An agent grant lists a project twice');
      seen.add(row.projectId.value);
    }
    if (fields.state !== 'REVOKED' && !fields.projects.some((row) => row.removedAt === null)) {
      throw new ValidationError('An agent grant that is not revoked needs at least one live project');
    }
    if ((fields.state === 'PAUSED') !== (fields.pauseReason !== null)) {
      throw new ValidationError('An agent grant has a pause reason exactly when it is paused');
    }
    if ((fields.state === 'PAUSED') !== (fields.pausedAt !== null)) {
      throw new ValidationError('An agent grant has a pause time exactly when it is paused');
    }
    if ((fields.state === 'REVOKED') !== (fields.revokedReason !== null)) {
      throw new ValidationError('An agent grant has a revocation reason exactly when it is revoked');
    }
    assertQuota('editsPerDay', fields.quotas.editsPerDay);
    assertQuota('openSuggestionsPerProject', fields.quotas.openSuggestionsPerProject);
    assertQuota('suggestionsPerProposal', fields.quotas.suggestionsPerProposal);
    return new AgentGrant(fields, timestamps);
  }

  /** @returns When consent was given (a defensive copy). */
  get createdAt(): Date {
    return this.timestamps.createdAt;
  }

  /** @returns When the grant last changed (a defensive copy). */
  get updatedAt(): Date {
    return this.timestamps.updatedAt;
  }

  /**
   * Lists the projects the grant still covers.
   *
   * @returns The ids of the live project rows, in grant order.
   */
  liveProjectIds(): ProjectId[] {
    return this.projects.filter((row) => row.removedAt === null).map((row) => row.projectId);
  }

  /**
   * Tells whether the grant still covers a project; the agent sees nothing of any other.
   *
   * @param projectId - The project the agent asks about.
   * @returns True when the project has a live row.
   */
  coversProject(projectId: ProjectId): boolean {
    return this.projects.some((row) => row.removedAt === null && row.projectId.equals(projectId));
  }

  /**
   * Tells whether the user delegated a scope.
   *
   * @param scope - The scope a request needs.
   * @returns True when the grant holds it.
   */
  hasScope(scope: AgentScope): boolean {
    return this.scopes.includes(scope);
  }

  /**
   * Tells whether the grant lets an agent act at all at a moment, before scopes, roles and policy.
   *
   * @param at - The moment of the request.
   * @returns True while `ACTIVE` and before `expiresAt`.
   */
  isUsableAt(at: Date): boolean {
    return this.state === 'ACTIVE' && at.getTime() < this.expiresAt.getTime();
  }

  /**
   * Tells whether the grant is only paused, so that it can work again.
   *
   * @param at - The moment of the request.
   * @returns True while `PAUSED` and before `expiresAt`.
   */
  isPausedAt(at: Date): boolean {
    return this.state === 'PAUSED' && at.getTime() < this.expiresAt.getTime();
  }

  /**
   * Records that the agent used the grant, at most once a minute so a busy agent does not write the
   * grant on every request.
   *
   * @param at - When the agent made a request.
   * @returns The grant with `lastUsedAt` at `at`, or this same instance when the last record is under a
   *   minute old (or later than `at`); compare by identity to know whether to save.
   */
  recordUse(at: Date): AgentGrant {
    if (at.getTime() - this.lastUsedAt.getTime() < AGENT_GRANT_USE_RECORD_INTERVAL_MS) return this;
    return this.next({ lastUsedAt: at }, this.updatedAt);
  }

  /**
   * Stops the agent until the grant is resumed.
   *
   * @param reason - `USER` from the account page, `QUOTA` when the daily allowance ran out.
   * @param at - When the grant was paused.
   * @returns The grant, `PAUSED`.
   * @throws {AgentStateTransitionError} Unless the grant is `ACTIVE`.
   */
  pause(reason: AgentGrantPauseReason, at: Date): AgentGrant {
    this.assertState(['ACTIVE'], 'PAUSED');
    return this.next({ state: 'PAUSED', pauseReason: reason, pausedAt: at }, at);
  }

  /**
   * Lets a paused agent act again.
   *
   * @param at - When the grant was resumed.
   * @returns The grant, `ACTIVE`.
   * @throws {AgentStateTransitionError} Unless the grant is `PAUSED`.
   */
  resume(at: Date): AgentGrant {
    this.assertState(['PAUSED'], 'ACTIVE');
    return this.next({ state: 'ACTIVE', pauseReason: null, pausedAt: null }, at);
  }

  /**
   * Ends the grant for good. Revoking an already revoked grant is a no-op that keeps the first reason,
   * so two triggers racing to end the same grant both succeed.
   *
   * @param reason - Why the grant ends.
   * @param at - When it ended.
   * @returns The grant, `REVOKED`; this same instance when it already was.
   * @throws {AgentStateTransitionError} Never; listed because every transition shares the contract.
   */
  revoke(reason: AgentGrantRevokedReason, at: Date): AgentGrant {
    if (this.state === 'REVOKED') return this;
    return this.next({ state: 'REVOKED', pauseReason: null, pausedAt: null, revokedReason: reason }, at);
  }

  /**
   * Stops covering one project, keeping the row for the audit trail. Removing the last live project
   * revokes the grant with `NO_PROJECTS`.
   *
   * @param projectId - The project that leaves the grant.
   * @param reason - Why it leaves.
   * @param at - When it left.
   * @returns The changed grant, or this same instance when the project was not live in it.
   * @throws {AgentStateTransitionError} Never; a revoked grant has no live project to remove.
   */
  removeProject(projectId: ProjectId, reason: AgentGrantProjectRemovedReason, at: Date): AgentGrant {
    if (!this.coversProject(projectId)) return this;
    const projects = this.projects.map((row) =>
      row.projectId.equals(projectId) ? { projectId: row.projectId, removedAt: at, removedReason: reason } : row,
    );
    if (projects.some((row) => row.removedAt === null)) return this.next({ projects }, at);
    return this.next({ projects, state: 'REVOKED', pauseReason: null, pausedAt: null, revokedReason: 'NO_PROJECTS' }, at);
  }

  /**
   * Applies a change the user makes without a new consent. Every field may only narrow: fewer scopes or
   * projects, a subset of path patterns (or any patterns on an unrestricted grant), an earlier expiry,
   * editor requests turned off.
   *
   * @param change - The fields to narrow; omitted ones stay.
   * @param at - When the user narrowed the grant.
   * @returns The narrowed grant.
   * @throws {ValidationError} If any field would widen the grant, or leave it with no scope or project.
   * @throws {AgentStateTransitionError} If the grant is revoked.
   */
  narrow(change: AgentGrantNarrowing, at: Date): AgentGrant {
    this.assertState(['ACTIVE', 'PAUSED'], 'narrowed');
    const scopes = change.scopes === undefined ? this.scopes : toScopes(change.scopes);
    if (scopes.some((scope) => !this.scopes.includes(scope))) {
      throw new ValidationError('Narrowing cannot add a scope; that needs a new consent');
    }
    const patterns = change.pathPatterns === undefined ? this.pathPatterns : grantPathPatterns(change.pathPatterns);
    if (this.pathPatterns.length > 0) {
      if (patterns.length === 0) throw new ValidationError('Narrowing cannot lift a path restriction');
      if (patterns.some((pattern) => !this.pathPatterns.some((kept) => kept.equals(pattern)))) {
        throw new ValidationError('Narrowing cannot add a path pattern to a restricted grant');
      }
    }
    const expiresAt = change.expiresAt ?? this.expiresAt;
    if (expiresAt.getTime() > this.expiresAt.getTime()) {
      throw new ValidationError('Narrowing cannot extend a grant');
    }
    const allowRequestsFromEditors = change.allowRequestsFromEditors ?? this.allowRequestsFromEditors;
    if (allowRequestsFromEditors && !this.allowRequestsFromEditors) {
      throw new ValidationError('Narrowing cannot allow requests from editors');
    }
    let projects = this.projects;
    if (change.projectIds !== undefined) {
      const keep = change.projectIds;
      if (keep.some((projectId) => !this.coversProject(projectId))) {
        throw new ValidationError('Narrowing cannot add a project');
      }
      if (keep.length === 0) throw new ValidationError('Narrowing cannot remove every project; revoke the grant instead');
      projects = this.projects.map((row) =>
        row.removedAt === null && !keep.some((projectId) => projectId.equals(row.projectId))
          ? { projectId: row.projectId, removedAt: at, removedReason: 'USER_NARROWED' }
          : row,
      );
    }
    return this.next({ scopes, pathPatterns: patterns, expiresAt, allowRequestsFromEditors, projects }, at);
  }

  /**
   * Sets who may ask the agent for work: only its user, or other editors of its projects too. It changes
   * nothing about what the agent may do, so both ways need no new consent.
   *
   * @param allowed - Whether other editors may ask.
   * @param at - When its user decided.
   * @returns The changed grant.
   * @throws {AgentStateTransitionError} If the grant is revoked.
   */
  withEditorRequests(allowed: boolean, at: Date): AgentGrant {
    this.assertState(['ACTIVE', 'PAUSED'], 'changed');
    return this.next({ allowRequestsFromEditors: allowed }, at);
  }

  private assertState(from: readonly AgentGrantState[], to: string): void {
    if (!from.includes(this.state)) {
      throw new AgentStateTransitionError(`An agent grant that is ${this.state} cannot be ${to}`);
    }
  }

  private next(change: Partial<GrantFields>, at: Date): AgentGrant {
    const fields: GrantFields = {
      id: this.id,
      userId: this.userId,
      agentClientId: this.agentClientId,
      scopes: this.scopes,
      pathPatterns: this.pathPatterns,
      allowRequestsFromEditors: this.allowRequestsFromEditors,
      expiresAt: this.expiresAt,
      lastUsedAt: this.lastUsedAt,
      state: this.state,
      pauseReason: this.pauseReason,
      pausedAt: this.pausedAt,
      revokedReason: this.revokedReason,
      quotas: this.quotas,
      projects: this.projects,
      ...change,
    };
    return AgentGrant.validated(fields, new Timestamps(this.createdAt, at));
  }
}
