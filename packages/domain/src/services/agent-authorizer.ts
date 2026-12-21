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
   * all carry `read`, so a file read names `files:read` and a review read `review:read`.
   */
  readonly scope?: AgentScope;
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

/** Capabilities the instance's approval-required mode turns into pending actions: every direct write and creation. */
const APPROVAL_REQUIRED_CAPABILITIES: ReadonlySet<AgentCapability> = new Set<AgentCapability>(['edit', 'create', 'delete_move']);

/** An intermediate verdict of one layer. */
type LayerVerdict = { readonly refused: AgentRefusalReason } | { readonly needsApproval: boolean };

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
    const { grants, clients, members, policies, gitRepositories, settings, clock } = this.dependencies;
    const grant = await grants.findById(principal.grantId);
    if (grant === null || !grant.isUsableAt(clock.now())) {
      return this.refuse(grant, projectId, 'grant_state', options);
    }
    const mode = await settings.mode();
    if (mode === 'off') return this.refuse(grant, projectId, 'instance_setting', options);
    const client = await clients.findById(grant.agentClientId);
    if (client === null || !client.isUsable()) return this.refuse(grant, projectId, 'client_not_allowed', options);
    if (!grant.coversProject(projectId)) return this.refuse(grant, projectId, 'not_in_grant', options);
    const member = await members.findByCompositeKey(projectId, grant.userId);
    if (member === null) return this.refuse(grant, projectId, 'not_in_grant', options);
    const scopeHeld =
      options.scope === undefined
        ? grant.scopes.some((scope) => SCOPE_CAPABILITIES[scope].includes(capability))
        : grant.hasScope(options.scope) && SCOPE_CAPABILITIES[options.scope].includes(capability);
    if (!scopeHeld) return this.refuse(grant, projectId, 'scope', options);
    const role = member.role.value;
    if (!roleMeets(role, Capability.create(capability).minimumRole)) return this.refuse(grant, projectId, 'role', options);
    const policy =
      (await policies.findByProject(projectId)) ?? ProjectAgentPolicy.defaultFor(projectId, await settings.defaults());
    if (!policy.allowsClient(grant.agentClientId)) return this.refuse(grant, projectId, 'client_not_allowed', options);
    const gitConnected = (await gitRepositories.findByProjectId(projectId)) !== null;
    const verdict = policyVerdict(policy, capability, gitConnected);
    if ('refused' in verdict) return this.refuse(grant, projectId, verdict.refused, options);
    // Paths come last: a scope, role or policy refusal must read the same for a hidden file as for a
    // missing one, or the answer would tell the agent which files exist.
    if (paths.some((path) => !pathAllowedByPatterns(grant.pathPatterns, path))) {
      return this.refuse(grant, projectId, 'not_in_grant', options);
    }
    const needsApproval =
      verdict.needsApproval || (mode === 'approval_required' && APPROVAL_REQUIRED_CAPABILITIES.has(capability));
    return { allowed: true, needsApproval, grant, role, policy };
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
