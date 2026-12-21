import { AGENT_EDIT_SESSION_LIFETIME_MS } from '../../entities/agent/agent-edit-session';
import type { CollaborativeDocumentUnavailableError } from '../../errors/content/collaborative-document-unavailable';
import { DeadlineExceededError } from '../../errors/content/deadline-exceeded';
import type { AgentPresenceEntry, AgentPresencePublisher, PublishedClaim } from '../../ports/live/agent-presence-publisher';
import type { RegionClaimStore } from '../../ports/live/region-claim-store';
import type { AgentPresenceRequest, AgentPresenceResult, AgentSessionPresence } from '../../ports/storage/collaborative-document-service';
import type { Clock } from '../../ports/time/clock';
import type { Result } from '../../types/result';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { TakeRegionClaimsUseCase } from './take-region-claims';

/** What showing an agent's edit sessions uses. */
export interface UpdateAgentPresenceDependencies {
  /** What people see of agents. */
  readonly publisher: AgentPresencePublisher;
  /** The regions agents have claimed. */
  readonly claims: RegionClaimStore;
  /** Claims the regions a session asks for. */
  readonly takeRegionClaims: Pick<TakeRegionClaimsUseCase, 'execute'>;
  /** Decides how long entries and claims stand. */
  readonly clock: Clock;
}

/** What one expiry run took away. */
export interface ExpiredPresence {
  /** Sessions whose agent made no request for ten minutes. */
  readonly sessions: number;
  /** Claims that lapsed in sessions that go on. */
  readonly claims: number;
}

/**
 * Keeps what people see of agents' edit sessions true: a session shows from its first request, with the
 * regions it claimed, until it is removed or its agent has been silent for ten minutes. A claim that lapsed
 * is never shown.
 */
export class UpdateAgentPresenceUseCase {
  /**
   * @param deps - The publisher, the claims, the claiming use case and the clock.
   */
  constructor(private readonly deps: UpdateAgentPresenceDependencies) {}

  /**
   * Shows, renews or removes one session.
   *
   * @param request - The session, what it shows and claims, and the deadline.
   * @returns The claims refused, in which case the session is as it was; that the deadline passed; or
   *   "unavailable" when a claimed region could not be found.
   * @throws {Error} When a document cannot be loaded, or on a storage failure.
   */
  async execute({
    projectId,
    sessionId,
    upsert,
    remove,
    deadline,
  }: AgentPresenceRequest): Promise<Result<AgentPresenceResult, DeadlineExceededError | CollaborativeDocumentUnavailableError>> {
    if (this.deps.clock.now().getTime() > deadline.getTime()) return { success: false, error: new DeadlineExceededError() };
    if (sessionId !== null && remove) await this.remove(sessionId);
    if (sessionId === null || remove || upsert === null) return { success: true, value: { refused: [] } };
    const { claims, ...presence } = upsert;
    if (claims === null) {
      await this.renew(projectId, sessionId, presence, true);
      return { success: true, value: { refused: [] } };
    }
    const { grantId, agentName, onBehalfOf } = presence;
    const asked = await this.deps.takeRegionClaims.execute({ projectId, sessionId, grantId, holder: { agentName, onBehalfOf }, claims });
    if (!asked.success) return asked;
    if (asked.value.length === 0) await this.renew(projectId, sessionId, presence, true);
    return { success: true, value: { refused: asked.value } };
  }

  /**
   * Shows a session after a request of its agent, with the claims it holds, which start their time again;
   * an agent that may not claim any more gives them up.
   *
   * @param projectId - The project the session is in.
   * @param sessionId - Which one of the agent's.
   * @param presence - What it shows.
   * @param mayClaim - Whether its agent may still claim regions.
   * @returns Once shown.
   * @throws {Error} Only on a storage failure.
   */
  async renew(projectId: ProjectId, sessionId: string, presence: AgentSessionPresence, mayClaim: boolean): Promise<void> {
    const { publisher, claims, clock } = this.deps;
    const now = clock.now();
    if (!mayClaim) await claims.release(sessionId);
    for (const { yjsStateId } of presence.files) {
      const document = { projectId, yjsStateId };
      for (const claim of await claims.liveFor(document, now)) {
        if (claim.sessionId === sessionId) await claims.refresh(document, claim.renewed(now), now);
      }
    }
    const shown = await this.claimsOf(projectId, sessionId, presence, now);
    const entries = await publisher.entries();
    const cursor = entries.find((entry) => entry.sessionId === sessionId)?.cursor ?? null;
    await publisher.publish({ ...presence, sessionId, projectId, claims: shown, cursor, lastRequestAt: now });
  }

  /**
   * Takes away the sessions of agents that went silent, and from the others the claims that lapsed. Run on
   * a timer by the collaboration server.
   *
   * @returns How many of each went.
   * @throws {Error} Only on a storage failure.
   */
  async expire(): Promise<ExpiredPresence> {
    const { publisher, clock } = this.deps;
    const now = clock.now();
    let sessions = 0;
    let lapsed = 0;
    for (const entry of await publisher.entries()) {
      if (now.getTime() - entry.lastRequestAt.getTime() >= AGENT_EDIT_SESSION_LIFETIME_MS) {
        await this.remove(entry.sessionId);
        sessions += 1;
        continue;
      }
      const claims = await this.claimsOf(entry.projectId, entry.sessionId, entry, now);
      if (claims.length === entry.claims.length) continue;
      lapsed += entry.claims.length - claims.length;
      await publisher.publish({ ...entry, claims });
    }
    return { sessions, claims: lapsed };
  }

  /** Lists the live claims of a session in its documents. */
  private async claimsOf(projectId: ProjectId, sessionId: string, { files }: Pick<AgentPresenceEntry, 'files'>, now: Date): Promise<PublishedClaim[]> {
    const own: PublishedClaim[] = [];
    for (const { yjsStateId } of files) {
      for (const claim of await this.deps.claims.liveFor({ projectId, yjsStateId }, now)) {
        if (claim.sessionId === sessionId) own.push({ id: claim.id, yjsStateId, anchor: claim.anchor });
      }
    }
    return own;
  }

  private async remove(sessionId: string): Promise<void> {
    await this.deps.claims.release(sessionId);
    await this.deps.publisher.clear(sessionId);
  }
}
