import { randomUUID } from 'node:crypto';
import type { AgentScope, AgentTokenAudience } from '@asciidocollab/primitives';
import { AUDIT_AGENT_CONSENT_DENIED, AUDIT_AGENT_GRANT_CREATED } from '../../audit-actions';
import type { AgentClient } from '../../entities/agent/agent-client';
import { AgentGrant, grantPathPatterns } from '../../entities/agent/agent-grant';
import { PathPattern } from '../../value-objects/agent/path-pattern';
import type { AgentOAuthError } from '../../errors/agent/agent-oauth-error';
import { AgentRefusedError } from '../../errors/agent/agent-refused';
import type { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import type { AgentAuthorizationCodeRepository } from '../../ports/agent/agent-authorization-code.repository';
import type { AgentClientRepository } from '../../ports/agent/agent-client.repository';
import type { AgentConsentDecisions } from '../../ports/agent/agent-consent-decisions';
import type { AgentConsentRequests } from '../../ports/agent/agent-consent-requests';
import type { AgentDeviceAuthorizationRepository } from '../../ports/agent/agent-device-authorization.repository';
import type { AgentGrantRepository } from '../../ports/agent/agent-grant.repository';
import type { ProjectAgentPolicyRepository } from '../../ports/agent/project-agent-policy.repository';
import type { Logger } from '../../ports/observability/logger';
import type { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import type { Clock } from '../../ports/time/clock';
import type { EndAgentGrant } from '../../services/end-agent-grant';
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
import { oauthFailure, refuseUnauthorizedClient, refuseWhileAgentsOff } from './oauth-request';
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
  /** For a code flow, the client's redirect with `code` (or `error`), `state` and `iss`; for a device, the device page. */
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
  /** Device authorizations, for the device flow. */
  readonly devices: AgentDeviceAuthorizationRepository;
  /** Registered clients. */
  readonly clients: AgentClientRepository;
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
  /** Ends a grant whose device authorization was decided elsewhere first. */
  readonly endAgentGrant: EndAgentGrant;
  /** The audit log. */
  readonly auditLogs: AuditLogRepository;
  /** The time of the decision. */
  readonly clock: Clock;
  /** Public addresses: the issuer and the device page. */
  readonly addresses: AgentServerAddresses;
  /** Authorization code lifetime. */
  readonly lifetimes: { readonly authorizationCodeTtlMs: number };
  /** Sink for an audit write that failed. */
  readonly logger?: Logger;
}

/** What was requested, in the shape both flows share. */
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
  /** Whether the tokens are for the agent interface or the MCP server. */
  readonly audience: AgentTokenAudience;
}

type DecisionError = AgentOAuthError | AgentRefusedError;

/** What a consent page shows: the flow and the access the agent asked for. */
export interface ConsentRequestDetails extends RequestedAccess {
  /** Whether the agent is waiting on a browser redirect or on a device code. */
  readonly kind: 'authorize' | 'device';
}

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
 * disabled, creates the grant with at least one project, and then either issues a 60-second single-use
 * authorization code bound to the request's PKCE challenge and DPoP key, or approves the device
 * authorization once. Everything the request carried is validated again here.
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
    if (pending.kind === 'authorize') {
      const validated = await this.deps.startAuthorization.validate(pending.query);
      if (!validated.success) return validated;
      const request = validated.value;
      const answer = (query: Record<string, string | null>): string =>
        withQuery(request.redirectUri, { ...query, state: request.state, iss: this.deps.addresses.issuer });
      if (!decision.approve) {
        if (!(await this.decideOnce(decision.requestId, now))) return alreadyDecided();
        await this.recordDenial(decision, request, 'authorize');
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
        dpopJkt: request.dpopJkt,
        resource: request.audience,
        expiresAt: new Date(now.getTime() + this.deps.lifetimes.authorizationCodeTtlMs),
        usedAt: null,
      });
      return { success: true, value: { redirectTo: answer({ code }) } };
    }
    return this.decideDevice(decision, pending.deviceAuthorizationId);
  }

  /**
   * Reads what an open consent request asks for, so the page can show it before the user decides.
   * Validates exactly as the decision will, so a page never offers what the decision would refuse.
   *
   * @param requestId - The id the page carries.
   * @param userId - The signed-in user the request was opened for.
   * @returns The client and the requested scopes, projects, paths and latest expiry, or why the request
   *   cannot be decided.
   * @throws {Error} Only on a storage failure.
   */
  async describe(requestId: string, userId: UserId): Promise<Result<ConsentRequestDetails, DecisionError>> {
    const off = await refuseWhileAgentsOff(this.deps.settings);
    if (off !== null) return { success: false, error: off };
    const now = this.deps.clock.now();
    const pending = await this.deps.consentRequests.find(requestId, userId, now);
    if (pending === null) return oauthFailure('invalid_request', 'The consent request is unknown or has expired.');
    if (pending.kind === 'authorize') {
      const validated = await this.deps.startAuthorization.validate(pending.query);
      if (!validated.success) return validated;
      const { client, scopes, projectIds, pathPatterns, latestExpiry, audience } = validated.value;
      return { success: true, value: { kind: 'authorize', client, scopes, projectIds, pathPatterns, latestExpiry, audience } };
    }
    const access = await this.pendingDeviceAccess(pending.deviceAuthorizationId, now);
    if (!access.success) return access;
    return { success: true, value: { kind: 'device', ...access.value.access } };
  }

  /**
   * Reads a device authorization still waiting for a decision and what it asks for.
   *
   * @param deviceAuthorizationId - The device authorization the entered code opened.
   * @param now - The time of the lookup.
   * @returns The authorization's id and requested access, or why it cannot be decided.
   */
  private async pendingDeviceAccess(
    deviceAuthorizationId: string,
    now: Date,
  ): Promise<Result<{ readonly deviceId: string; readonly access: RequestedAccess }, DecisionError>> {
    const device = await this.deps.devices.findById(deviceAuthorizationId);
    if (device === null || device.state !== 'PENDING' || device.expiresAt.getTime() <= now.getTime()) {
      return oauthFailure('invalid_request', 'The device request is no longer waiting for a decision.');
    }
    const client = await this.deps.clients.findById(device.agentClientId);
    if (client === null) return oauthFailure('invalid_client', 'The client is unknown.');
    const unauthorized = refuseUnauthorizedClient(client, 'device_code');
    if (unauthorized !== null) return { success: false, error: unauthorized };
    const defaults = await this.deps.settings.defaults();
    const maxLifetimeMs = defaults.maxGrantLifetimeDays * DAY_MS;
    const requestedMs = device.requested.expiresInSeconds === null ? maxLifetimeMs : device.requested.expiresInSeconds * 1000;
    return {
      success: true,
      value: {
        deviceId: device.id,
        access: {
          client,
          scopes: device.requested.scopes,
          projectIds: device.requested.projectIds,
          pathPatterns: device.requested.pathPatterns,
          latestExpiry: new Date(now.getTime() + Math.min(requestedMs, maxLifetimeMs)),
          audience: device.requested.resource,
        },
      },
    };
  }

  /**
   * Decides a device authorization: denies it, or creates the grant and approves it once.
   *
   * @param decision - The user's answer.
   * @param deviceAuthorizationId - The device authorization being decided.
   * @returns The device page to show next, or why the decision cannot be recorded.
   */
  private async decideDevice(
    decision: ConsentDecision,
    deviceAuthorizationId: string,
  ): Promise<Result<ConsentOutcome, DecisionError>> {
    const now = this.deps.clock.now();
    const pending = await this.pendingDeviceAccess(deviceAuthorizationId, now);
    if (!pending.success) return pending;
    const { deviceId, access } = pending.value;
    const done = (status: string): string => withQuery(this.deps.addresses.verificationUri, { status });
    if (!decision.approve) {
      // Approved in another tab after the read above: the agent keeps that grant, so the page must not say denied.
      if (!(await this.deps.devices.deny(deviceId, now))) {
        return oauthFailure('invalid_request', 'The device request is no longer waiting for a decision.');
      }
      await this.recordDenial(decision, access, 'device');
      return { success: true, value: { redirectTo: done('denied') } };
    }
    const grant = await this.createGrant(decision, access);
    if (!grant.success) return grant;
    if (!(await this.deps.devices.approveOnce(deviceId, grant.value.id, now))) {
      // Decided in another tab first: the grant made here must not stay usable.
      await this.deps.endAgentGrant.revoke(grant.value.id, 'USER', { actorId: decision.userId });
      return oauthFailure('invalid_request', 'The device request is no longer waiting for a decision.');
    }
    return { success: true, value: { redirectTo: done('approved') } };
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
   * Checks that the decision only narrows the request, then creates and audits the grant.
   *
   * @param decision - The user's answer.
   * @param requested - What the client asked for.
   * @returns The new grant, or why it cannot be created.
   */
  private async createGrant(decision: ConsentDecision, requested: RequestedAccess): Promise<Result<AgentGrant, DecisionError>> {
    const prepared = await this.prepareGrant(decision, requested);
    if (!prepared.success) return prepared;
    return { success: true, value: await this.storeGrant(decision, requested, prepared.value) };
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
   * @param flow - Whether the agent waited on a browser redirect or on a device code.
   * @returns Resolves once the entry is written, or its failure logged.
   */
  private async recordDenial(decision: ConsentDecision, requested: RequestedAccess, flow: 'authorize' | 'device'): Promise<void> {
    await recordAuditSuccess(
      this.deps.auditLogs,
      {
        actorId: decision.userId,
        projectId: null,
        action: AUDIT_AGENT_CONSENT_DENIED,
        resourceType: 'AgentClient',
        resourceId: requested.client.id.value,
        metadata: {
          flow,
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
