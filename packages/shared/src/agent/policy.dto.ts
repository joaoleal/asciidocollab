/** @file A project's agent policy on the wire: the owner's form and the header every member sees. */
import { z } from 'zod';
import {
  PROJECT_AGENT_DELETE_MOVE_CHOICES,
  PROJECT_AGENT_POLICY_MODES,
  type ProjectAgentDeleteMoveChoice,
  type ProjectAgentPolicyMode,
} from '@asciidocollab/primitives';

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
    deletionThresholdChars: z.number().int().min(0).optional(),
    allowedClientIds: z.array(z.string().min(1).max(128)).max(100).nullable().optional(),
  })
  .strict();
/** A parsed policy change. */
export type UpdateProjectAgentPolicyInput = z.infer<typeof updateProjectAgentPolicySchema>;
