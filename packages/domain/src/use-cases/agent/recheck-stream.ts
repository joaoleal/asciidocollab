import type { AgentRefusalReason } from '@asciidocollab/primitives';
import type { AgentGrant } from '../../entities/agent/agent-grant';
import { AgentRefusedError } from '../../errors/agent/agent-refused';
import type { AgentStreamEntry, StreamRegistry } from '../../ports/events/stream-registry';
import type { AgentAuthorizer, AgentPrincipal } from '../../services/agent-authorizer';
import type { RequestContext } from '../../types/request-context';
import type { Result } from '../../types/result';
import type { AgentRefusal } from '../../value-objects/agent/agent-refusal';
import type { ProjectId } from '../../value-objects/ids/project-id';

/**
 * What an open stream may carry, as its last authorization found: the grant (for its path patterns
 * and its id) and which kinds of event its scopes reach. Refreshed by every re-check.
 */
export interface AgentStreamAccess {
  /** The grant as read by the authorization. */
  readonly grant: AgentGrant;
  /** Whether the grant reads files, so file changes reach it. */
  readonly files: boolean;
  /** Whether the grant reads review items, so review changes reach it. */
  readonly review: boolean;
}

/**
 * Runs the authorization a stream needs: the grant reaches the project with `projects:read`, every
 * layer of the authorizer included (grant state and expiry, the grant's project row, membership,
 * project policy, instance mode, client state).
 *
 * @param authorizer - Decides afresh.
 * @param principal - The grant the stream's credential carries.
 * @param projectId - The project the stream watches.
 * @param context - Request origin, recorded with a refusal.
 * @returns What the stream may carry, or the refusal.
 * @throws {Error} Only on a storage failure.
 */
export async function authorizeAgentStream(
  authorizer: AgentAuthorizer,
  principal: AgentPrincipal,
  projectId: ProjectId,
  context?: RequestContext,
): Promise<Result<AgentStreamAccess, AgentRefusedError>> {
  const decision = await authorizer.evaluate(principal, projectId, 'read', [], { scope: 'projects:read', context });
  if (!decision.allowed) return { success: false, error: new AgentRefusedError(decision.refusal) };
  const { grant } = decision;
  return { success: true, value: { grant, files: grant.hasScope('files:read'), review: grant.hasScope('review:read') } };
}

/**
 * The reason an agent is told when its stream closes for a refusal. A project that left the grant is
 * answered, as everywhere, like a missing one; on a stream that already watched it, that means the
 * access the user granted changed.
 *
 * @param refusal - The authorizer's refusal.
 * @returns A reason the agent may be told.
 */
export function streamClosingReason(refusal: AgentRefusal): AgentRefusalReason {
  return refusal.reason === 'not_in_grant' ? 'grant_state' : refusal.reason;
}

/** One open stream as the re-check sees it. */
export interface RecheckedStream {
  /** The registered entry, closed on a refusal. */
  readonly entry: AgentStreamEntry;
  /** The grant the stream's credential carries. */
  readonly principal: AgentPrincipal;
  /** Request origin of the stream, recorded with a refusal. */
  readonly context?: RequestContext;
}

/**
 * Re-runs an open stream's authorization. Its server closes a stream at once when access ends there;
 * this periodic re-check is what closes a stream held by another server, within one period.
 */
export class RecheckStreamUseCase {
  /**
   * @param dependencies - The authorizer and the stream registry.
   * @param dependencies.authorizer - Decides afresh on every re-check.
   * @param dependencies.streams - The registry the stream is removed from when refused.
   */
  constructor(private readonly dependencies: { readonly authorizer: AgentAuthorizer; readonly streams: StreamRegistry }) {}

  /**
   * Re-checks one stream; on a refusal the stream leaves the registry and is closed with the reason,
   * so the agent receives `access-revoked`.
   *
   * @param stream - The entry, the grant and the request origin.
   * @returns What the stream may carry from now on, or null when it was closed.
   * @throws {Error} Only on a storage failure.
   */
  async execute(stream: RecheckedStream): Promise<AgentStreamAccess | null> {
    const access = await authorizeAgentStream(
      this.dependencies.authorizer,
      stream.principal,
      stream.entry.projectId,
      stream.context,
    );
    if (access.success) return access.value;
    this.dependencies.streams.unregister(stream.entry.id);
    stream.entry.close(streamClosingReason(access.error.refusal));
    return null;
  }
}
