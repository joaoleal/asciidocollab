import { AGENT_LIMIT_MAX, isProjectAgentDeleteMoveChoice, isProjectAgentPolicyMode } from '@asciidocollab/primitives';
import type { ProjectAgentDeleteMoveChoice, ProjectAgentPolicyMode } from '@asciidocollab/primitives';
import { ValidationError } from '../../errors/common/validation-error';
import { AgentPolicyNeedsGitError } from '../../errors/agent/agent-policy-needs-git';
import { AgentClientId } from '../../value-objects/ids/agent-client-id';
import { ProjectId } from '../../value-objects/ids/project-id';
import { UserId } from '../../value-objects/ids/user-id';

/** The instance's deletion thresholds, which a project starts from. */
export interface AgentDeletionThresholds {
  /** Share of a file's text, in whole percent (1 to 100), whose removal in one change needs approval. */
  readonly deletionThresholdPercent: number;
  /** Characters whose removal in one change needs approval, whatever the share. */
  readonly deletionThresholdChars: number;
}

/** The fields a policy is loaded from; enumerated fields arrive unchecked. */
export interface ProjectAgentPolicyData extends AgentDeletionThresholds {
  /** The project the policy governs. */
  readonly projectId: ProjectId;
  /** Whether agents may work in the project, and how. */
  readonly mode: string;
  /** Whether agents may edit files directly instead of suggesting. */
  readonly allowDirectEdits: boolean;
  /** Whether agents may create files. */
  readonly allowNewFiles: boolean;
  /** Whether agents may commit. */
  readonly allowGitCommits: boolean;
  /** Whether agents may ask for a push. */
  readonly allowPushRequests: boolean;
  /** Whether agents may delete and move files, and with whose approval. */
  readonly deleteMove: string;
  /** The only clients allowed in the project; null lets every approved client in. */
  readonly allowedClientIds: readonly AgentClientId[] | null;
  /** The owner who last changed the policy; null for the default. */
  readonly updatedById: UserId | null;
  /** When the policy last changed; null for the default. */
  readonly updatedAt: Date | null;
}

/** What an owner may change; omitted fields stay. */
export interface ProjectAgentPolicyChange {
  /** New mode. */
  readonly mode?: string;
  /** Direct edits on or off. */
  readonly allowDirectEdits?: boolean;
  /** New files on or off. */
  readonly allowNewFiles?: boolean;
  /** Commits on or off. */
  readonly allowGitCommits?: boolean;
  /** Push requests on or off. */
  readonly allowPushRequests?: boolean;
  /** New delete-and-move choice. */
  readonly deleteMove?: string;
  /** New share threshold. */
  readonly deletionThresholdPercent?: number;
  /** New character threshold. */
  readonly deletionThresholdChars?: number;
  /** New client list; null lets every approved client in. */
  readonly allowedClientIds?: readonly AgentClientId[] | null;
}

/** The circumstances of an owner's change. */
export interface ProjectAgentPolicyChangeContext {
  /** Whether the project has a git repository connected now. */
  readonly gitConnected: boolean;
  /** The owner making the change. */
  readonly by: UserId;
  /** When the change is made. */
  readonly at: Date;
}

/**
 * Validates the deletion thresholds.
 *
 * @param thresholds - The share and character thresholds.
 */
function assertThresholds(thresholds: AgentDeletionThresholds): void {
  const percent = thresholds.deletionThresholdPercent;
  if (!Number.isInteger(percent) || percent < 1 || percent > 100) {
    throw new ValidationError('The deletion threshold percentage must be a whole number from 1 to 100');
  }
  const chars = thresholds.deletionThresholdChars;
  if (!Number.isInteger(chars) || chars < 0 || chars > AGENT_LIMIT_MAX) {
    throw new ValidationError(`The deletion threshold must be a whole number of characters, at most ${AGENT_LIMIT_MAX}`);
  }
}

/**
 * Drops repeated client ids, keeping first-seen order.
 *
 * @param ids - The owner's list, or null.
 * @returns The list without repeats, or null.
 */
function uniqueClients(ids: readonly AgentClientId[] | null): readonly AgentClientId[] | null {
  if (ids === null) return null;
  const kept: AgentClientId[] = [];
  for (const id of ids) {
    if (!kept.some((other) => other.equals(id))) kept.push(id);
  }
  return kept;
}

/**
 * A project owner's choices for agents in one project. A project without a stored row has the
 * default: disabled. Instances are immutable; every change returns a new instance.
 *
 * @invariant `deletionThresholdPercent` is a whole number from 1 to 100; `deletionThresholdChars` a
 *   non-negative whole number.
 * @invariant `allowedClientIds` holds no repeated client.
 * @invariant Direct edits and deletes or moves without approval are turned on only while the project has
 *   a git repository connected; this is checked when they are set, and readers treat them as off
 *   whenever the repository is gone.
 */
export class ProjectAgentPolicy {
  private constructor(
    /** The project the policy governs. */
    public readonly projectId: ProjectId,
    /** Whether agents may work in the project, and how. */
    public readonly mode: ProjectAgentPolicyMode,
    /** Whether agents may edit files directly instead of suggesting, as stored. */
    public readonly allowDirectEdits: boolean,
    /** Whether agents may create files. */
    public readonly allowNewFiles: boolean,
    /** Whether agents may commit. */
    public readonly allowGitCommits: boolean,
    /** Whether agents may ask for a push. */
    public readonly allowPushRequests: boolean,
    /** Whether agents may delete and move files, and with whose approval, as stored. */
    public readonly deleteMove: ProjectAgentDeleteMoveChoice,
    /** Share of a file's text whose removal in one change needs approval, in whole percent. */
    public readonly deletionThresholdPercent: number,
    /** Characters whose removal in one change needs approval. */
    public readonly deletionThresholdChars: number,
    /** The only clients allowed in the project; null lets every approved client in. */
    public readonly allowedClientIds: readonly AgentClientId[] | null,
    /** The owner who last changed the policy; null for the default. */
    public readonly updatedById: UserId | null,
    /** When the policy last changed; null for the default. */
    public readonly updatedAt: Date | null,
  ) {}

  /**
   * The policy a project has before any owner chose one, and when this feature ships.
   *
   * @param projectId - The project that has no stored policy row.
   * @param thresholds - The instance's deletion thresholds.
   * @returns A disabled policy with every other choice at its default.
   * @throws {ValidationError} If the instance thresholds are out of range.
   */
  static defaultFor(projectId: ProjectId, thresholds: AgentDeletionThresholds): ProjectAgentPolicy {
    return ProjectAgentPolicy.create({
      projectId,
      mode: 'DISABLED',
      allowDirectEdits: false,
      allowNewFiles: true,
      allowGitCommits: false,
      allowPushRequests: false,
      deleteMove: 'WITH_APPROVAL',
      deletionThresholdPercent: thresholds.deletionThresholdPercent,
      deletionThresholdChars: thresholds.deletionThresholdChars,
      allowedClientIds: null,
      updatedById: null,
      updatedAt: null,
    });
  }

  /**
   * Validates the fields and builds a policy, for loading a stored row.
   *
   * @param data - The policy's fields; enumerated ones are checked against their closed sets.
   * @returns The validated policy.
   * @throws {ValidationError} If the mode, the delete-and-move choice or a threshold is invalid.
   */
  static create(data: ProjectAgentPolicyData): ProjectAgentPolicy {
    if (!isProjectAgentPolicyMode(data.mode)) throw new ValidationError(`Unknown project agent mode: ${data.mode}`);
    if (!isProjectAgentDeleteMoveChoice(data.deleteMove)) {
      throw new ValidationError(`Unknown delete and move choice: ${data.deleteMove}`);
    }
    assertThresholds(data);
    return new ProjectAgentPolicy(
      data.projectId,
      data.mode,
      data.allowDirectEdits,
      data.allowNewFiles,
      data.allowGitCommits,
      data.allowPushRequests,
      data.deleteMove,
      data.deletionThresholdPercent,
      data.deletionThresholdChars,
      uniqueClients(data.allowedClientIds),
      data.updatedById,
      data.updatedAt === null ? null : new Date(data.updatedAt),
    );
  }

  /**
   * Tells whether a client may work in the project at all.
   *
   * @param clientId - The internal id of the grant's client.
   * @returns True when no list is set, or the client is on it.
   */
  allowsClient(clientId: AgentClientId): boolean {
    return this.allowedClientIds === null || this.allowedClientIds.some((id) => id.equals(clientId));
  }

  /**
   * Reads the direct-edit switch as it applies now.
   *
   * @param gitConnected - Whether the project has a git repository connected.
   * @returns The stored switch with a repository, false without one.
   */
  effectiveDirectEdits(gitConnected: boolean): boolean {
    return gitConnected && this.allowDirectEdits;
  }

  /**
   * Reads the delete-and-move choice as it applies now.
   *
   * @param gitConnected - Whether the project has a git repository connected.
   * @returns The stored choice, with `WITHOUT_APPROVAL` read as `WITH_APPROVAL` without a repository.
   */
  effectiveDeleteMove(gitConnected: boolean): ProjectAgentDeleteMoveChoice {
    return !gitConnected && this.deleteMove === 'WITHOUT_APPROVAL' ? 'WITH_APPROVAL' : this.deleteMove;
  }

  /**
   * Applies an owner's change.
   *
   * @param change - The fields to change.
   * @param context - Whether git is connected, who changes the policy, and when.
   * @returns The changed policy.
   * @throws {AgentPolicyNeedsGitError} If the change turns on direct edits or deletes without approval
   *   while no git repository is connected.
   * @throws {ValidationError} If a changed field is invalid.
   */
  change(change: ProjectAgentPolicyChange, context: ProjectAgentPolicyChangeContext): ProjectAgentPolicy {
    if (!context.gitConnected && (change.allowDirectEdits === true || change.deleteMove === 'WITHOUT_APPROVAL')) {
      throw new AgentPolicyNeedsGitError();
    }
    return ProjectAgentPolicy.create({
      projectId: this.projectId,
      mode: change.mode ?? this.mode,
      allowDirectEdits: change.allowDirectEdits ?? this.allowDirectEdits,
      allowNewFiles: change.allowNewFiles ?? this.allowNewFiles,
      allowGitCommits: change.allowGitCommits ?? this.allowGitCommits,
      allowPushRequests: change.allowPushRequests ?? this.allowPushRequests,
      deleteMove: change.deleteMove ?? this.deleteMove,
      deletionThresholdPercent: change.deletionThresholdPercent ?? this.deletionThresholdPercent,
      deletionThresholdChars: change.deletionThresholdChars ?? this.deletionThresholdChars,
      allowedClientIds: change.allowedClientIds === undefined ? this.allowedClientIds : change.allowedClientIds,
      updatedById: context.by,
      updatedAt: context.at,
    });
  }

  /**
   * The policy after the project's git repository goes: the choices that applied changes without
   * review fall back to their reviewed equivalents.
   *
   * @param at - When the repository was disconnected.
   * @returns The policy with direct edits off and deletes and moves needing approval, or this same
   *   instance when neither was on.
   * @throws {ValidationError} Never for a policy that was itself valid.
   */
  resetForNoGit(at: Date): ProjectAgentPolicy {
    if (!this.allowDirectEdits && this.deleteMove !== 'WITHOUT_APPROVAL') return this;
    return new ProjectAgentPolicy(
      this.projectId,
      this.mode,
      false,
      this.allowNewFiles,
      this.allowGitCommits,
      this.allowPushRequests,
      this.effectiveDeleteMove(false),
      this.deletionThresholdPercent,
      this.deletionThresholdChars,
      this.allowedClientIds,
      this.updatedById,
      new Date(at),
    );
  }
}
