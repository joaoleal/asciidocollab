/** @file A project's agent policy on the wire: the owner's form and the header every member sees. */
import { z } from 'zod';
import {
  AGENT_INSTANCE_DEFAULT_KEYS,
  AGENT_INSTANCE_MODES,
  AGENT_LIMIT_MAX,
  PROJECT_AGENT_DELETE_MOVE_CHOICES,
  PROJECT_AGENT_POLICY_MODES,
  type AgentActivity,
  type AgentGrantState,
  type AgentInstanceDefaultKey,
  type AgentInstanceMode,
  type ProjectAgentDeleteMoveChoice,
  type ProjectAgentPolicyMode,
} from '@asciidocollab/primitives';

/** An agent an administrator approved, which a project's owner may let connect. */
export interface ConnectableAgentDto {
  /** Its registration, as `allowedClientIds` lists it. */
  id: string;
  /** The name it registered. */
  name: string;
}

/** What agents may do in one project, as stored and as the header shows it. */
export interface ProjectAgentPolicyDto {
  /** Whether agents are off, may only suggest, or may act within the switches. */
  mode: ProjectAgentPolicyMode;
  /** Agents may edit text directly (needs a git repository). */
  allowDirectEdits: boolean;
  /** Agents may create files. */
  allowNewFiles: boolean;
  /** Agents may commit. */
  allowGitCommits: boolean;
  /** Agents may ask for a push, which a person always approves. */
  allowPushRequests: boolean;
  /** Whether agents may delete and move files, and with whose approval. */
  deleteMove: ProjectAgentDeleteMoveChoice;
  /** An edit removing more than this share of a file waits for approval. */
  deletionThresholdPercent: number;
  /** An edit removing more than this many characters waits for approval. */
  deletionThresholdChars: number;
  /** Client ids allowed in the project, or null for every approved client. */
  allowedClientIds: string[] | null;
  /** Whether the project has a git repository, without which review-free choices are off. */
  gitConnected: boolean;
  /** ISO time of the last change, or null for the default policy. */
  updatedAt: string | null;
}

/** Body of `PUT /projects/:projectId/agent-policy`: any subset of the owner's choices. */
export const updateProjectAgentPolicySchema = z
  .object({
    mode: z.enum(PROJECT_AGENT_POLICY_MODES).optional(),
    allowDirectEdits: z.boolean().optional(),
    allowNewFiles: z.boolean().optional(),
    allowGitCommits: z.boolean().optional(),
    allowPushRequests: z.boolean().optional(),
    deleteMove: z.enum(PROJECT_AGENT_DELETE_MOVE_CHOICES).optional(),
    deletionThresholdPercent: z.number().int().min(1).max(100).optional(),
    deletionThresholdChars: z.number().int().min(0).max(AGENT_LIMIT_MAX).optional(),
    allowedClientIds: z.array(z.string().min(1).max(128)).max(100).nullable().optional(),
  })
  .strict();
/** A parsed policy change. */
export type UpdateProjectAgentPolicyInput = z.infer<typeof updateProjectAgentPolicySchema>;

/** What a member may do with one agent connected to a project. */
export type ProjectAgentActionDto = 'disconnect';

/** One agent connected to a project, as its AI agents section lists it. */
export interface ProjectAgentDto {
  /** The grant's id. */
  id: string;
  /** The agent client's name. */
  agentName: string;
  /** The agent client's id, which the policy's allowed-clients list names. */
  agentClientId: string;
  /** The member who connected it. */
  userName: string;
  /** Whether the viewer connected it. */
  own: boolean;
  /** Active, paused, or revoked. */
  state: AgentGrantState;
  /** Why a paused grant is paused, or null. */
  pauseReason: string | null;
  /** What the grant allows. */
  scopes: string[];
  /** The paths it is confined to; empty for the whole project. */
  pathPatterns: string[];
  /** ISO time the grant ends. */
  expiresAt: string;
  /** ISO time the agent last used it. */
  lastUsedAt: string;
  /** What the viewer may do with it; the page shows only these. */
  allowedActions: ProjectAgentActionDto[];
}

/** What a viewer may do with an agent active now, from the project header's list. */
export type ActiveProjectAgentActionDto = 'disconnect' | 'pause' | 'resume' | 'activity';

/** One agent active in the project now: `GET /projects/:projectId/agents?active=true`. */
export interface ActiveProjectAgentDto {
  /** The grant the agent acts under. */
  grantId: string;
  /** The agent's registered name: untrusted plain text. */
  agentName: string;
  /** The member it acts for. */
  userName: string;
  /** Whether the viewer is that member. */
  own: boolean;
  /** Active, or paused by its user or its quota. */
  state: 'ACTIVE' | 'PAUSED';
  /** What it is doing. */
  activity: AgentActivity;
  /** The project files it used recently, most recent first. */
  files: { fileNodeId: string; path: string }[];
  /** ISO time of its last request in the project, or null when it only holds a live stream. */
  lastActivityAt: string | null;
  /** ISO time it stops counting as active without another request, or null while it holds a live stream. */
  activeUntil: string | null;
  /** What the viewer may do with it; the list shows only these. */
  allowedActions: ActiveProjectAgentActionDto[];
}

/** The project's active agents, and whether the list is complete (false when the live side did not answer). */
export interface ActiveProjectAgentsDto {
  /** The agents, most recently active first. */
  data: ActiveProjectAgentDto[];
  /** False when only the agents holding a live stream could be listed. */
  complete: boolean;
}

/** A project's agent policy and its active agents, as its card shows them. */
export interface ProjectAgentsSummaryDto {
  /** The project's agent policy. */
  policyMode: ProjectAgentPolicyMode;
  /**
   * One entry per agent active now: the ISO time it stops counting as active without another request, or
   * null while it holds a live stream. Empty while agents are off.
   */
  activeUntil: (string | null)[];
}

/**
 * One event of `GET /auth/me/project-agent-events`: the agents or the agent policy of one of the
 * person's projects changed, with what its card shows now.
 */
export interface ProjectAgentsChangeDto {
  /** The project that changed. */
  projectId: string;
  /** Its agent policy and active agents, read after the change. */
  agents: ProjectAgentsSummaryDto;
}

/** The instance's agent settings, as the administration page shows and changes them. */
export interface InstanceAgentSettingsDto {
  /** Off, approval required, or on. */
  mode: AgentInstanceMode;
  /** Whether a client may register itself, to wait for an administrator's approval. */
  clientSelfRegistration: boolean;
  /** The instance-wide limits. */
  defaults: Record<AgentInstanceDefaultKey, number>;
}

/** Body of `PATCH /admin/agents/settings`: any subset of the settings, any subset of the limits. */
export const updateInstanceAgentSettingsSchema = z
  .object({
    mode: z.enum(AGENT_INSTANCE_MODES).optional(),
    clientSelfRegistration: z.boolean().optional(),
    defaults: z
      .partialRecord(z.enum(AGENT_INSTANCE_DEFAULT_KEYS), z.number().int().min(0).max(AGENT_LIMIT_MAX))
      .optional(),
  })
  .strict();
/** A parsed instance settings change. */
export type UpdateInstanceAgentSettingsInput = z.infer<typeof updateInstanceAgentSettingsSchema>;
