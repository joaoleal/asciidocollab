import { randomUUID } from 'node:crypto';
import { CollaborativeDocumentUnavailableError } from '../../errors/content/collaborative-document-unavailable';
import type { LiveDocumentGateway } from '../../ports/live/live-document-gateway';
import type { RegionClaimStore } from '../../ports/live/region-claim-store';
import type { RevisionJournalStore } from '../../ports/live/revision-journal-store';
import type { LiveDocumentKey, RefusedClaim, RegionClaimRequest } from '../../ports/storage/collaborative-document-service';
import type { Clock } from '../../ports/time/clock';
import { rangeAfter } from '../../text/carry-over';
import type { Result } from '../../types/result';
import type { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import { RegionClaim } from '../../value-objects/live/region-claim';

/** Attempts made at finding a region in a document that is typed in during every one of them. */
const MAX_ATTEMPTS = 5;

/** The live side claims are taken in. */
export interface TakeRegionClaimsDependencies {
  /** What was written since the agent read the region. */
  readonly journal: Pick<RevisionJournalStore, 'since' | 'current'>;
  /** The live text. */
  readonly gateway: LiveDocumentGateway;
  /** The claims. */
  readonly claims: RegionClaimStore;
  /** The time of the request. */
  readonly clock: Clock;
}

/** Who asks for which regions. */
export interface TakeRegionClaimsInput {
  /** The project the documents are in. */
  readonly projectId: ProjectId;
  /** The edit session that will hold them. */
  readonly sessionId: string;
  /** The grant of its agent. */
  readonly grantId: AgentGrantId;
  /** The agent and its person, as others are told. */
  readonly holder: { readonly agentName: string; readonly onBehalfOf: string };
  /** The regions, which take the place of all the session holds. */
  readonly claims: readonly RegionClaimRequest[];
}

/** The claim to ask for, and where the claims already held are at the same moment. */
interface Placed {
  readonly claim: RegionClaim;
  readonly held: readonly RegionClaim[];
}

/**
 * Claims regions of live documents for an agent's edit session, all of them or none. Of two agents that
 * ask for the same text at once one gets it, and the other is told who has it. People are never asked.
 */
export class TakeRegionClaimsUseCase {
  /**
   * @param deps - The journal, the gateway, the claims and the clock.
   */
  constructor(private readonly deps: TakeRegionClaimsDependencies) {}

  /**
   * Takes the claims in place of those the session holds.
   *
   * @param input - The session, its agent and the regions.
   * @returns The claims refused, each with who holds the text and until when; when there is one, the session
   *   keeps what it had. "Unavailable" when a region cannot be found any more: its version is forgotten, or
   *   typing never paused long enough.
   * @throws {Error} When a document cannot be loaded, or on a storage failure.
   */
  async execute(input: TakeRegionClaimsInput): Promise<Result<readonly RefusedClaim[], CollaborativeDocumentUnavailableError>> {
    const { gateway, claims, clock } = this.deps;
    const taken: string[] = [];
    const refused: RefusedClaim[] = [];
    let lost = false;
    try {
      for (const request of input.claims) {
        const document = { projectId: input.projectId, yjsStateId: request.yjsStateId };
        await gateway.exclusive(document, async () => {
          const placed = await this.place(document, input, request);
          if (placed === null) {
            lost = true;
            return;
          }
          for (const held of placed.held) await claims.refresh(document, held, clock.now());
          const attempt = await claims.tryClaim(document, placed.claim, clock.now());
          if (attempt.kind === 'taken') taken.push(placed.claim.id);
          else refused.push({ ...request, heldBy: attempt.by.heldBy });
        });
        if (lost) return { success: false, error: new CollaborativeDocumentUnavailableError() };
      }
      if (refused.length === 0) await claims.release(input.sessionId, { except: taken.splice(0) });
      return { success: true, value: refused };
    } finally {
      // Whatever is still listed here was taken for a session that did not get all it asked for.
      if (taken.length > 0) await claims.release(input.sessionId, { only: taken });
    }
  }

  /** Finds a region in the text as it is now, and with it every claim held there; null when it cannot be found. */
  private async place(document: LiveDocumentKey, { sessionId, grantId, holder }: TakeRegionClaimsInput, request: RegionClaimRequest): Promise<Placed | null> {
    const { journal, gateway, claims, clock } = this.deps;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      const since = await journal.since(document, request.baseVersion, clock.now());
      if (since.kind === 'too_old') return null;
      const { revisions } = since;
      const live = await claims.liveFor(document, clock.now());
      const now = clock.now();
      const placed = await gateway.transact(document, null, (text) => {
        let range = { from: request.from, to: request.to };
        for (const { edits } of revisions) range = rangeAfter(range, edits);
        const anchor = text.anchorFor(range);
        const held = live.flatMap((claim) => {
          const place = text.resolve(claim.anchor);
          return place === null ? [] : [claim.movedTo(place)];
        });
        return { claim: RegionClaim.create({ id: randomUUID(), sessionId, grantId, holder, anchor, range, lastRequestAt: now }), held };
      });
      const after = await journal.current(document, clock.now());
      if (after.equals(since.version)) return placed;
    }
    return null;
  }
}
