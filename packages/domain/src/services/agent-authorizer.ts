import type { AgentCapability, AgentRefusalReason, AgentScope } from '@asciidocollab/primitives';
import { AgentGrant } from '../entities/agent/agent-grant';
import { ProjectAgentPolicy } from '../entities/agent/project-agent-policy';
import { AgentRefusal } from '../value-objects/agent/agent-refusal';
import type { AgentDenialReason } from '../value-objects/agent/agent-refusal';
import { Capability, SCOPE_CAPABILITIES } from '../value-objects/agent/capability';
import { roleMeets } from '../value-objects/agent/scope';
import { pathAllowedByPatterns } from '../value-objects/agent/path-pattern';
import { AgentGrantId } from '../value-objects/ids/agent-grant-id';
import { ProjectId } from '../value-objects/ids/project-id';
import type { AgentClientRepository } from '../ports/agent/agent-client.repository';
import type { AgentGrantRepository } from '../ports/agent/agent-grant.repository';
import type { ProjectAgentPolicyRepository } from '../ports/agent/project-agent-policy.repository';
import type { AuditLogRepository } from '../ports/admin/audit-log.repository';
import type { GitRepositoryRepository } from '../ports/project/git-repository.repository';
import type { ProjectMemberRepository } from '../ports/project/project-member.repository';
import type { Logger } from '../ports/observability/logger';
import type { Clock } from '../ports/time/clock';
import type { RequestContext } from '../types/request-context';
import { recordAuthorizationDenial } from '../use-cases/audit-recording';
import type { InstanceAgentSettings } from './instance-agent-settings';

/** Who is acting: the grant an agent's credential carries. Nothing else from the credential is trusted. */
export interface AgentPrincipal {
  /** The grant the credential was issued under. */
  readonly grantId: AgentGrantId;
}

/** An allowed decision, with what was read to reach it. */
export interface AgentAuthorizationAllowed {
  /** Marks the decision as allowed. */
  readonly allowed: true;
  /** True when the action must become a pending action a person approves. */
  readonly needsApproval: boolean;
  /** The grant as read for this decision. */
  readonly grant: AgentGrant;
  /** The user's current project role. */
  readonly role: string;
  /** The project's policy as read for this decision (the default when none is stored). */
  readonly policy: ProjectAgentPolicy;
}

/** What `evaluate` decided. */
export type AgentAuthorization =
  | AgentAuthorizationAllowed
  | {
      readonly allowed: false;
      /** Why, in a form the agent can show its user; `not_in_grant` is answered as a missing resource. */
      readonly refusal: AgentRefusal;
    };

/** Optional refinements of one evaluation. */
export interface AgentAuthorizationOptions {
  /**
   * The exact scope the request needs, when the capability alone does not say: the three read scopes
   * all carry `read`, so a file read names `files:read` and a review read `review:read`. `any` is for an
   * agent asking about its own request, which takes no scope in particular.
   */
  readonly scope?: AgentScope | 'any';
  /** Request origin, recorded with a refusal. */
  readonly context?: RequestContext;
}

/** The stores and services the authorizer reads on every evaluation. */
export interface AgentAuthorizerDependencies {
  /** Grants, read afresh each time. */
  readonly grants: AgentGrantRepository;
  /** Clients, for their approval state. */
  readonly clients: AgentClientRepository;
  /** Memberships, for the user's current role. */
  readonly members: ProjectMemberRepository;
  /** Project policies. */
  readonly policies: ProjectAgentPolicyRepository;
  /** Git links, whose absence turns the unreviewed choices off. */
  readonly gitRepositories: GitRepositoryRepository;
  /** The instance mode and default thresholds. */
  readonly settings: InstanceAgentSettings;
  /** Where refusals are recorded. */
  readonly auditLog: AuditLogRepository;
  /** The current time, for expiry. */
  readonly clock: Clock;
  /** Sink for a refusal record that could not be written. */
  readonly logger?: Logger;
}

/** Capabilities a suggest-only project allows: reading and review activity. */
const SUGGEST_ONLY_CAPABILITIES: ReadonlySet<AgentCapability> = new Set<AgentCapability>(['read', 'review.write', 'git.read']);

/** Capabilities the instance's approval-required mode turns into pending actions: every direct write, creation and commit. */
const APPROVAL_REQUIRED_CAPABILITIES: ReadonlySet<AgentCapability> = new Set<AgentCapability>(['edit', 'create', 'delete_move', 'git.commit']);

/** What every layer together decided, before a refusal is recorded. */
type Decision =
  | AgentAuthorizationAllowed
  | { readonly allowed: false; readonly grant: AgentGrant | null; readonly reason: AgentDenialReason };

/** An intermediate verdict of one layer. */
type LayerVerdict = { readonly refused: AgentRefusalReason } | { readonly needsApproval: boolean };

/**
 * Tells whether the grant's scopes carry what the request needs.
 *
 * @param grant - The agent's grant.
 * @param capability - What it asks to do.
 * @param scope - The exact scope needed, `any`, or undefined when the capability says enough.
 * @returns True when they do; a grant always has at least one scope.
 */
function scopeHeld(grant: AgentGrant, capability: AgentCapability, scope: AgentAuthorizationOptions['scope']): boolean {
  if (scope === 'any') return true;
  if (scope === undefined) return grant.scopes.some((held) => SCOPE_CAPABILITIES[held].includes(capability));
  return grant.hasScope(scope) && SCOPE_CAPABILITIES[scope].includes(capability);
}

/**
 * Applies a project's policy and switches to one capability.
 *
 * @param policy - The project's policy.
 * @param capability - What the agent asks to do.
 * @param gitConnected - Whether the project has a git repository connected now.
 * @returns A refusal reason, or whether approval is needed.
 */
function policyVerdict(policy: ProjectAgentPolicy, capability: AgentCapability, gitConnected: boolean): LayerVerdict {
  if (policy.mode === 'DISABLED') return { refused: 'project_policy' };
  if (policy.mode === 'SUGGEST_ONLY') {
    return SUGGEST_ONLY_CAPABILITIES.has(capability) ? { needsApproval: false } : { refused: 'project_policy' };
  }
  switch (capability) {
    case 'edit': {
      return policy.effectiveDirectEdits(gitConnected) ? { needsApproval: false } : { refused: 'project_switch' };
    }
    case 'create': {
      return policy.allowNewFiles ? { needsApproval: false } : { refused: 'project_switch' };
    }
    case 'delete_move': {
      const choice = policy.effectiveDeleteMove(gitConnected);
      if (choice === 'NEVER') return { refused: 'project_switch' };
      return { needsApproval: choice === 'WITH_APPROVAL' };
    }
    case 'git.commit': {
      return policy.allowGitCommits ? { needsApproval: false } : { refused: 'project_switch' };
    }
    case 'git.push_request': {
      return policy.allowPushRequests ? { needsApproval: true } : { refused: 'project_switch' };
    }
    default: {
      return { needsApproval: false };
    }
  }
}

/**
 * The one place that decides what an agent may do in a project. Every evaluation reads the grant, its
 * client, the user's current membership, the project policy, the git link and the instance setting
 * afresh and intersects them; global administrator rights never enter. Every agent use case calls it
 * when a request starts and again immediately before handing a write over.
 */
export class AgentAuthorizer {
  /**
   * @param dependencies - The stores and services read on every evaluation.
   */
  constructor(private readonly dependencies: AgentAuthorizerDependencies) {}

  /**
   * Decides whether the grant's agent may do something in a project, on every path it touches.
   *
   * @param principal - The grant the credential carries.
   * @param projectId - The project the request is about.
   * @param capability - What the agent asks to do.
   * @param paths - Every project path the operation touches (both ends of a move); empty for none.
   * @param options - The exact scope a read needs, and the request origin for a refusal record.
   * @returns An allowed decision, possibly needing approval, or a typed refusal that has been recorded.
   * @throws {Error} Only on a storage failure.
   */
  async evaluate(
    principal: AgentPrincipal,
    projectId: ProjectId,
    capability: AgentCapability,
    paths: readonly string[],
    options: AgentAuthorizationOptions = {},
  ): Promise<AgentAuthorization> {
    const decision = await this.decide(principal, projectId, capability, paths, options.scope);
    return decision.allowed ? decision : this.refuse(decision.grant, projectId, decision.reason, options);
  }

  /**
   * Tells whether an agent could read reviews on the given files now. Records nothing: it answers for a
   * person who wants to address the agent, not for the agent.
   *
   * @param grantId - The grant of the agent.
   * @param projectId - Where the review is.
   * @param paths - The files the review is on.
   * @returns True when a review read by the agent would be allowed.
   * @throws {Error} Only on a storage failure.
   */
  async canReadReview(grantId: AgentGrantId, projectId: ProjectId, paths: readonly string[]): Promise<boolean> {
    const decision = await this.decide({ grantId }, projectId, 'read', paths, 'review:read');
    return decision.allowed;
  }

  /**
   * Lists what an allowed grant can do in the project right now: its scopes' capabilities that the
   * user's role reaches and the project policy permits. Records nothing, so listings stay quiet.
   *
   * @param allowed - The grant, role and policy an allowed evaluation returned.
   * @param projectId - The project the evaluation was for.
   * @returns The capabilities, in the order the scopes grant them, each once.
   * @throws {Error} Only on a storage failure.
   */
  async effectiveCapabilities(
    allowed: { readonly grant: AgentGrant; readonly role: string; readonly policy: ProjectAgentPolicy },
    projectId: ProjectId,
  ): Promise<AgentCapability[]> {
    if ((await this.dependencies.settings.mode()) === 'off') return [];
    const gitConnected = (await this.dependencies.gitRepositories.findByProjectId(projectId)) !== null;
    const capabilities: AgentCapability[] = [];
    for (const scope of allowed.grant.scopes) {
      for (const capability of SCOPE_CAPABILITIES[scope]) {
        if (capabilities.includes(capability)) continue;
        if (!roleMeets(allowed.role, Capability.create(capability).minimumRole)) continue;
        if ('refused' in policyVerdict(allowed.policy, capability, gitConnected)) continue;
        capabilities.push(capability);
      }
    }
    return capabilities;
  }

  /** Intersects every layer, reading each afresh. */
  private async decide(
    principal: AgentPrincipal,
    projectId: ProjectId,
    capability: AgentCapability,
    paths: readonly string[],
    scope: AgentAuthorizationOptions['scope'],
  ): Promise<Decision> {
    const { grants, clients, members, policies, gitRepositories, settings, clock } = this.dependencies;
    const grant = await grants.findById(principal.grantId);
    if (grant === null || !grant.isUsableAt(clock.now())) {
      return { allowed: false, grant, reason: 'grant_state' };
    }
    const mode = await settings.mode();
    if (mode === 'off') return { allowed: false, grant, reason: 'instance_setting' };
    const client = await clients.findById(grant.agentClientId);
    if (client === null || !client.isUsable()) return { allowed: false, grant, reason: 'client_not_allowed' };
    if (!grant.coversProject(projectId)) return { allowed: false, grant, reason: 'not_in_grant' };
    const member = await members.findByCompositeKey(projectId, grant.userId);
    if (member === null) return { allowed: false, grant, reason: 'not_in_grant' };
    if (!scopeHeld(grant, capability, scope)) return { allowed: false, grant, reason: 'scope' };
    const role = member.role.value;
    if (!roleMeets(role, Capability.create(capability).minimumRole)) return { allowed: false, grant, reason: 'role' };
    const policy =
      (await policies.findByProject(projectId)) ?? ProjectAgentPolicy.defaultFor(projectId, await settings.defaults());
    if (!policy.allowsClient(grant.agentClientId)) return { allowed: false, grant, reason: 'client_not_allowed' };
    const gitConnected = (await gitRepositories.findByProjectId(projectId)) !== null;
    const verdict = policyVerdict(policy, capability, gitConnected);
    if ('refused' in verdict) return { allowed: false, grant, reason: verdict.refused };
    // Paths come last: a scope, role or policy refusal must read the same for a hidden file as for a
    // missing one, or the answer would tell the agent which files exist.
    if (paths.some((path) => !pathAllowedByPatterns(grant.pathPatterns, path))) {
      return { allowed: false, grant, reason: 'not_in_grant' };
    }
    const needsApproval =
      verdict.needsApproval || (mode === 'approval_required' && APPROVAL_REQUIRED_CAPABILITIES.has(capability));
    return { allowed: true, needsApproval, grant, role, policy };
  }

  private async refuse(
    grant: AgentGrant | null,
    projectId: ProjectId,
    reason: AgentDenialReason,
    options: AgentAuthorizationOptions,
  ): Promise<AgentAuthorization> {
    if (grant !== null) {
      await recordAuthorizationDenial(
        this.dependencies.auditLog,
        {
          actorId: grant.userId,
          projectId: grant.coversProject(projectId) ? projectId : null,
          resourceType: 'AgentGrant',
          resourceId: grant.id.value,
          reason,
          context: options.context,
        },
        this.dependencies.logger,
      );
    }
    return { allowed: false, refusal: AgentRefusal.create(reason) };
  }
}
