import { AgentRefusedError } from '../../errors/agent/agent-refused';
import type { AgentStreamEntry, StreamRegistry } from '../../ports/events/stream-registry';
import type { Clock } from '../../ports/time/clock';
import type { AgentAuthorizer, AgentPrincipal } from '../../services/agent-authorizer';
import type { RequestContext } from '../../types/request-context';
import type { Result } from '../../types/result';
import { AgentRefusal } from '../../value-objects/agent/agent-refusal';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { AgentRefusalReason } from '@asciidocollab/primitives';
import { reportActivity, type ActivityReportDependencies } from './agent-read-support';
import { authorizeAgentStream } from './recheck-stream';
import type { AgentStreamAccess } from './recheck-stream';

/** The limits every agent stream obeys, from configuration. */
export interface AgentStreamLimits {
  /** Streams one grant may hold open at once. */
  readonly perGrantCap: number;
  /** Longest a stream stays open, in milliseconds, before the agent must reconnect. */
  readonly maxAgeMs: number;
}

/** What opening a stream needs from the delivery code. */
export interface OpenAgentStreamInput {
  /** The grant the credential carries. */
  readonly principal: AgentPrincipal;
  /** The project to watch. */
  readonly projectId: ProjectId;
  /** A fresh id for the stream. */
  readonly streamId: string;
  /**
   * Tells the agent its access ended and ends the response; the registry calls it at most once.
   *
   * @param reason - What the agent is told.
   */
  readonly close: (reason: AgentRefusalReason) => void;
  /** Request origin, recorded with a refusal. */
  readonly context?: RequestContext;
}

/** An open, registered stream. */
export interface OpenedAgentStream {
  /** The registry entry; every revocation trigger on this server closes it through the registry. */
  readonly entry: AgentStreamEntry;
  /** What the stream may carry until its next re-check. */
  readonly access: AgentStreamAccess;
  /** When the stream must end: two hours after opening at most, and never after the grant expires. */
  readonly deadline: Date;
}

/** The detail an agent gets when its grant already holds every stream it may. */
const CAP_DETAIL = 'This agent already holds as many open event streams as its grant allows; close one first.';

/**
 * Opens an agent's event stream on a project: authorizes it, then registers it in the one stream
 * registry, within the grant's cap, so every revocation trigger can close it at once. The stream's
 * deadline is the earlier of its maximum age and the grant's expiry.
 */
export class OpenAgentStreamUseCase {
  /**
   * @param dependencies - The authorizer, the registry, the clock, the limits and the activity report.
   * @param dependencies.authorizer - Decides whether the grant may watch the project.
   * @param dependencies.streams - The registry the stream joins.
   * @param dependencies.clock - The opening time, from which the deadline counts.
   * @param dependencies.limits - The per-grant cap and the maximum age.
   * @param dependencies.activity - Where the opening counts as the agent's request in the project.
   */
  constructor(
    private readonly dependencies: {
      readonly authorizer: AgentAuthorizer;
      readonly streams: StreamRegistry;
      readonly clock: Clock;
      readonly limits: AgentStreamLimits;
      readonly activity: ActivityReportDependencies;
    },
  ) {}

  /**
   * Opens one stream.
   *
   * @param input - The grant, the project, the stream id and how to close it.
   * @returns The registered stream with its deadline, or a refusal: the authorizer's, or `limit` when
   *   the grant already holds its cap of streams.
   * @throws {Error} Only on a storage failure.
   */
  async execute(input: OpenAgentStreamInput): Promise<Result<OpenedAgentStream, AgentRefusedError>> {
    const { authorizer, streams, clock, limits, activity } = this.dependencies;
    const access = await authorizeAgentStream(authorizer, input.principal, input.projectId, input.context);
    if (!access.success) return access;
    const { grant } = access.value;
    const entry: AgentStreamEntry = {
      id: input.streamId,
      grantId: grant.id,
      userId: grant.userId,
      projectId: input.projectId,
      agentClientId: grant.agentClientId,
      close: input.close,
    };
    if (!streams.tryRegister(entry, limits.perGrantCap)) {
      return { success: false, error: new AgentRefusedError(AgentRefusal.create('limit', CAP_DETAIL)) };
    }
    // Not awaited: a registered stream can be closed at any moment, so its response must start at once.
    void reportActivity(activity, grant, input.projectId, null).catch((error: unknown) => {
      activity.logger?.warn("could not report an agent's activity", { error });
    });
    const oldest = clock.now().getTime() + limits.maxAgeMs;
    const deadline = new Date(Math.min(oldest, grant.expiresAt.getTime()));
    return { success: true, value: { entry, access: access.value, deadline } };
  }
}
