import { randomUUID } from 'node:crypto';
import type { AgentScope, AgentTokenAudience } from '@asciidocollab/primitives';
import { AUDIT_AGENT_CONSENT_DENIED, AUDIT_AGENT_GRANT_CREATED } from '../../audit-actions';
import type { AgentClient } from '../../entities/agent/agent-client';
import { AgentGrant, grantPathPatterns } from '../../entities/agent/agent-grant';
import { PathPattern } from '../../value-objects/agent/path-pattern';
import { returnDestination } from '../../value-objects/agent/return-address';
import type { ReturnDestination } from '../../value-objects/agent/return-address';
import type { AgentOAuthError } from '../../errors/agent/agent-oauth-error';
import { AgentRefusedError } from '../../errors/agent/agent-refused';
import type { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import type { AgentAuthorizationCodeRepository } from '../../ports/agent/agent-authorization-code.repository';
import type { AgentConsentDecisions } from '../../ports/agent/agent-consent-decisions';
import type { AgentConsentRequests } from '../../ports/agent/agent-consent-requests';
import type { AgentGrantRepository } from '../../ports/agent/agent-grant.repository';
import type { ProjectAgentPolicyRepository } from '../../ports/agent/project-agent-policy.repository';
import type { Logger } from '../../ports/observability/logger';
import type { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import type { Clock } from '../../ports/time/clock';
import { hashCredential, newCredential } from '../../services/agent-credentials';
import type { InstanceAgentSettings } from '../../services/instance-agent-settings';
import type { Result } from '../../types/result';
import type { RequestContext } from '../../types/request-context';
import { AgentRefusal } from '../../value-objects/agent/agent-refusal';
import { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import { ProjectId } from '../../value-objects/ids/project-id';
import type { UserId } from '../../value-objects/ids/user-id';
import { ValidationError } from '../../errors/common/validation-error';
import { recordAuditSuccess } from '../audit-recording';
import { oauthFailure, refuseWhileAgentsOff } from './oauth-request';
import type { AgentServerAddresses } from './oauth-request';
import { CONSENT_REQUEST_TTL_MS } from './start-authorization';
import type { StartAuthorizationUseCase } from './start-authorization';

/** Milliseconds in a day. */
const DAY_MS = 86_400_000;

/** The user's answer on the consent page; on approval, everything only narrows what was requested. */
export interface ConsentDecision {
  /** The id the consent page carries. */
  readonly requestId: string;
  /** The signed-in user deciding. */
  readonly userId: UserId;
  /** Allow or deny. */
  readonly approve: boolean;
  /** The scopes allowed; a non-empty subset of those requested. */
  readonly scopes: readonly string[];
  /** The projects allowed; at least one, within those requested when the request named any. */
  readonly projectIds: readonly string[];
  /** The path patterns allowed; within those requested when the request named any. */
  readonly pathPatterns: readonly string[];
  /** When the grant ends; no later than the request allowed. */
  readonly expiresAt: Date;
  /** Whether editors of the covered projects may send the agent requests. */
  readonly allowRequestsFromEditors: boolean;
  /** Request origin, for the audit. */
  readonly context?: RequestContext;
}

/** Where the consent page sends the browser next. */
export interface ConsentOutcome {
  /** The client's redirect with `code` (or `error`), `state` and `iss`. */
  readonly redirectTo: string;
}

/** The stores and services a consent decision touches. */
export interface DecideConsentDependencies {
  /** Re-validates an authorization request at decision time. */
  readonly startAuthorization: StartAuthorizationUseCase;
  /** Open consent requests. */
  readonly consentRequests: AgentConsentRequests;
  /** The consent requests already decided, so each is decided once. */
  readonly consentDecisions: AgentConsentDecisions;
  /** Grants, created here. */
  readonly grants: AgentGrantRepository;
  /** Project agent policies; a project without one has agents disabled. */
  readonly policies: ProjectAgentPolicyRepository;
  /** Project memberships; a grant only covers projects the user belongs to. */
  readonly members: ProjectMemberRepository;
  /** Authorization codes, issued here. */
  readonly codes: AgentAuthorizationCodeRepository;
  /** Instance mode, quotas and maximum lifetime. */
  readonly settings: InstanceAgentSettings;
  /** The audit log. */
  readonly auditLogs: AuditLogRepository;
  /** The time of the decision. */
  readonly clock: Clock;
  /** Public addresses, for the issuer. */
  readonly addresses: AgentServerAddresses;
  /** Authorization code lifetime. */
  readonly lifetimes: { readonly authorizationCodeTtlMs: number };
  /** Sink for an audit write that failed. */
  readonly logger?: Logger;
}

/** What an agent asked for, as the consent page shows it and the decision may narrow it. */
export interface RequestedAccess {
  /** The agent's registered client. */
  readonly client: AgentClient;
  /** The scopes asked for. */
  readonly scopes: readonly AgentScope[];
  /** The projects asked for; empty when the agent let the user choose. */
  readonly projectIds: readonly ProjectId[];
  /** The path patterns asked for; empty for whole projects. */
  readonly pathPatterns: readonly string[];
  /** The latest expiry the user may choose. */
  readonly latestExpiry: Date;
  /** What the tokens will be valid for. */
  readonly audience: AgentTokenAudience;
}

/** What the consent page shows: the access asked for and where it would be sent. */
export interface ConsentRequestDetails extends RequestedAccess {
  /** The website, or this computer, that receives the access. */
  readonly returnsTo: ReturnDestination;
}

type DecisionError = AgentOAuthError | AgentRefusedError;

/**
 * Answers a decision of a consent request that was decided before, in this tab or another.
 *
 * @returns The refusal to show on the page.
 */
function alreadyDecided(): Result<never, AgentOAuthError> {
  return oauthFailure('invalid_request', 'The consent request was already decided.');
}

/**
 * Appends query parameters to a redirect URI that may already carry some.
 *
 * @param base - The registered redirect URI.
 * @param query - The parameters to add; null values are left out.
 * @returns The redirect URL.
 */
function withQuery(base: string, query: Record<string, string | null>): string {
  const url = new URL(base);
  for (const [name, value] of Object.entries(query)) if (value !== null) url.searchParams.append(name, value);
  return url.href;
}

/**
 * Records the user's consent decision. A denial answers the client with `access_denied` and is audited
 * once it stands. An approval may
 * only narrow what was requested; it refuses projects the user does not belong to or whose agent policy is
 * disabled, creates the grant with at least one project, and then issues a 60-second single-use
 * authorization code bound to the request's PKCE challenge. Everything the request carried is validated again here.
 */
export class DecideConsentUseCase {
  /**
   * @param deps - The stores and services the decision touches.
   */
  constructor(private readonly deps: DecideConsentDependencies) {}

  /**
   * Records the decision.
   *
   * @param decision - The user's answer.
   * @returns Where to send the browser, or an OAuth error or refusal to show on the page.
   * @throws {Error} Only on a storage failure.
   */
  async execute(decision: ConsentDecision): Promise<Result<ConsentOutcome, DecisionError>> {
    const off = await refuseWhileAgentsOff(this.deps.settings);
    if (off !== null) return { success: false, error: off };
    const now = this.deps.clock.now();
    const pending = await this.deps.consentRequests.find(decision.requestId, decision.userId, now);
    if (pending === null) return oauthFailure('invalid_request', 'The consent request is unknown or has expired.');
    const validated = await this.deps.startAuthorization.validate(pending);
    if (!validated.success) return validated;
    const request = validated.value;
    const answer = (query: Record<string, string | null>): string =>
      withQuery(request.redirectUri, { ...query, state: request.state, iss: this.deps.addresses.issuer });
    if (!decision.approve) {
      if (!(await this.decideOnce(decision.requestId, now))) return alreadyDecided();
      await this.recordDenial(decision, request);
      return { success: true, value: { redirectTo: answer({ error: 'access_denied' }) } };
    }
    const prepared = await this.prepareGrant(decision, request);
    if (!prepared.success) return prepared;
    // Checked first, so a refused choice can be corrected on the same page; claimed before anything is stored.
    if (!(await this.decideOnce(decision.requestId, now))) return alreadyDecided();
    const grant = await this.storeGrant(decision, request, prepared.value);
    const code = newCredential();
    await this.deps.codes.save({
      id: randomUUID(),
      codeHash: hashCredential(code),
      agentClientId: request.client.id,
      userId: decision.userId,
      grantId: grant.id,
      requested: {
        scopes: grant.scopes,
        projectIds: grant.liveProjectIds(),
        pathPatterns: grant.pathPatterns.map((pattern) => pattern.value),
        expiresAt: grant.expiresAt,
      },
      redirectUri: request.redirectUri,
      codeChallenge: request.codeChallenge,
      resource: request.audience,
      expiresAt: new Date(now.getTime() + this.deps.lifetimes.authorizationCodeTtlMs),
      usedAt: null,
    });
    return { success: true, value: { redirectTo: answer({ code }) } };
  }

  /**
   * Reads what an open consent request asks for, so the page can show it before the user decides.
   * Validates exactly as the decision will, so a page never offers what the decision would refuse.
   *
   * @param requestId - The id the page carries.
   * @param userId - The signed-in user the request was opened for.
   * @returns The client, what it asks for and where access would be sent, or why the request
   *   cannot be decided.
   * @throws {Error} Only on a storage failure.
   */
  async describe(requestId: string, userId: UserId): Promise<Result<ConsentRequestDetails, DecisionError>> {
    const off = await refuseWhileAgentsOff(this.deps.settings);
    if (off !== null) return { success: false, error: off };
    const now = this.deps.clock.now();
    const pending = await this.deps.consentRequests.find(requestId, userId, now);
    if (pending === null) return oauthFailure('invalid_request', 'The consent request is unknown or has expired.');
    const validated = await this.deps.startAuthorization.validate(pending);
    if (!validated.success) return validated;
    const { client, scopes, projectIds, pathPatterns, latestExpiry, audience, redirectUri } = validated.value;
    return { success: true, value: { client, scopes, projectIds, pathPatterns, latestExpiry, audience, returnsTo: returnDestination(redirectUri) } };
  }

  /**
   * Records an authorization request as decided, unless it already was.
   *
   * @param requestId - The id the consent page carries.
   * @param now - The time of the decision; the record lives as long as the request could.
   * @returns True when this decision is the request's one.
   */
  private async decideOnce(requestId: string, now: Date): Promise<boolean> {
    return this.deps.consentDecisions.decideOnce(hashCredential(requestId), new Date(now.getTime() + CONSENT_REQUEST_TTL_MS));
  }

  /**
   * Checks that the decision only narrows the request and that every chosen project allows agents, and
   * builds the grant without storing it.
   *
   * @param decision - The user's answer.
   * @param requested - What the client asked for.
   * @returns The grant to store, or why it cannot be created.
   */
  private async prepareGrant(decision: ConsentDecision, requested: RequestedAccess): Promise<Result<AgentGrant, DecisionError>> {
    const now = this.deps.clock.now();
    const narrowing = this.checkNarrowing(decision, requested, now);
    if (!narrowing.success) return narrowing;
    const { scopes, projectIds, pathPatterns } = narrowing.value;
    for (const projectId of projectIds) {
      const member = await this.deps.members.findByCompositeKey(projectId, decision.userId);
      if (member === null) return oauthFailure('invalid_request', 'A chosen project is not one of yours.');
      const policy = await this.deps.policies.findByProject(projectId);
      if (policy === null || policy.mode === 'DISABLED') {
        return {
          success: false,
          error: new AgentRefusedError(AgentRefusal.create('project_policy', 'Agents are disabled in a chosen project.')),
        };
      }
    }
    const defaults = await this.deps.settings.defaults();
    const grant = AgentGrant.issue(
      {
        id: AgentGrantId.create(randomUUID()),
        userId: decision.userId,
        agentClientId: requested.client.id,
        scopes,
        pathPatterns,
        allowRequestsFromEditors: decision.allowRequestsFromEditors,
        expiresAt: decision.expiresAt,
        lastUsedAt: now,
        state: 'ACTIVE',
        pauseReason: null,
        pausedAt: null,
        revokedReason: null,
        quotas: {
          editsPerDay: defaults.editsPerDay,
          openSuggestionsPerProject: defaults.openSuggestionsPerProject,
          suggestionsPerProposal: defaults.suggestionsPerProposal,
        },
        projects: projectIds.map((projectId) => ({ projectId, removedAt: null, removedReason: null })),
      },
      { at: now, maxLifetimeMs: defaults.maxGrantLifetimeDays * DAY_MS },
    );
    return { success: true, value: grant };
  }

  /**
   * Stores and audits a prepared grant.
   *
   * @param decision - The user's answer.
   * @param requested - What the client asked for.
   * @param grant - The grant the decision allows.
   * @returns The stored grant.
   */
  private async storeGrant(decision: ConsentDecision, requested: RequestedAccess, grant: AgentGrant): Promise<AgentGrant> {
    await this.deps.grants.save(grant);
    await recordAuditSuccess(
      this.deps.auditLogs,
      {
        actorId: decision.userId,
        projectId: null,
        action: AUDIT_AGENT_GRANT_CREATED,
        resourceType: 'AgentGrant',
        resourceId: grant.id.value,
        metadata: {
          grantId: grant.id.value,
          agentClientId: requested.client.id.value,
          agentName: requested.client.name,
          scopes: [...grant.scopes],
          projectIds: grant.liveProjectIds().map((projectId) => projectId.value),
          pathPatterns: grant.pathPatterns.map((pattern) => pattern.value),
          expiresAt: grant.expiresAt.toISOString(),
        },
        ...(decision.context === undefined ? {} : { context: decision.context }),
      },
      this.deps.logger,
    );
    return grant;
  }

  /**
   * Audits a denial that was recorded as the request's one decision. Called only after the denial won,
   * so a denial refused because the request was decided elsewhere first leaves no entry.
   *
   * @param decision - The user's answer.
   * @param requested - What the client asked for.
   * @returns Resolves once the entry is written, or its failure logged.
   */
  private async recordDenial(decision: ConsentDecision, requested: RequestedAccess): Promise<void> {
    await recordAuditSuccess(
      this.deps.auditLogs,
      {
        actorId: decision.userId,
        projectId: null,
        action: AUDIT_AGENT_CONSENT_DENIED,
        resourceType: 'AgentClient',
        resourceId: requested.client.id.value,
        metadata: {
          agentClientId: requested.client.id.value,
          agentName: requested.client.name,
          scopes: [...requested.scopes],
          projectIds: requested.projectIds.map((projectId) => projectId.value),
        },
        ...(decision.context === undefined ? {} : { context: decision.context }),
      },
      this.deps.logger,
    );
  }

  /**
   * Checks that every chosen value narrows what was requested.
   *
   * @param decision - The user's answer.
   * @param requested - What the client asked for.
   * @param now - The time of the decision.
   * @returns The chosen scopes, projects and paths, or `invalid_request` when one widens the request.
   */
  private checkNarrowing(
    decision: ConsentDecision,
    requested: RequestedAccess,
    now: Date,
  ): Result<{ scopes: AgentScope[]; projectIds: ProjectId[]; pathPatterns: string[] }, AgentOAuthError> {
    const widened = oauthFailure<{ scopes: AgentScope[]; projectIds: ProjectId[]; pathPatterns: string[] }>(
      'invalid_request',
      'The decision may only narrow what the agent asked for.',
    );
    const scopes = requested.scopes.filter((scope) => decision.scopes.includes(scope));
    if (scopes.length === 0 || scopes.length !== new Set(decision.scopes).size) return widened;
    let projectIds: ProjectId[];
    let chosen: PathPattern[];
    let asked: PathPattern[];
    try {
      projectIds = [...new Set(decision.projectIds)].map((id) => ProjectId.create(id));
      chosen = grantPathPatterns(decision.pathPatterns);
      asked = requested.pathPatterns.map((pattern) => PathPattern.create(pattern));
    } catch (error) {
      if (error instanceof ValidationError) return widened;
      throw error;
    }
    if (projectIds.length === 0) return oauthFailure('invalid_request', 'Choose at least one project.');
    if (requested.projectIds.length > 0 && !projectIds.every((id) => requested.projectIds.some((asked) => asked.equals(id)))) {
      return widened;
    }
    const within = chosen.length > 0 && chosen.every((pattern) => asked.some((wider) => wider.covers(pattern)));
    if (asked.length > 0 && !within) return widened;
    const expiry = decision.expiresAt.getTime();
    if (Number.isNaN(expiry) || expiry <= now.getTime() || expiry > requested.latestExpiry.getTime()) return widened;
    return { success: true, value: { scopes, projectIds, pathPatterns: chosen.map((pattern) => pattern.value) } };
  }
}
