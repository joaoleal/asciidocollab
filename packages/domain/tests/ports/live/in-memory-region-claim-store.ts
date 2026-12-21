import { selectsClaim, type ClaimAttempt, type ClaimSelection, type RegionClaimStore } from '../../../src/ports/live/region-claim-store';
import type { LiveDocumentKey } from '../../../src/ports/storage/collaborative-document-service';
import type { RegionClaim } from '../../../src/value-objects/live/region-claim';

function keyOf(document: LiveDocumentKey): string {
  return `${document.projectId.value}/${document.yjsStateId.value}`;
}

/** Region claims in a `Map` keyed by document, for domain tests. */
export class InMemoryRegionClaimStore implements RegionClaimStore {
  private readonly claims = new Map<string, readonly RegionClaim[]>();

  async tryClaim(document: LiveDocumentKey, claim: RegionClaim, now: Date): Promise<ClaimAttempt> {
    const held = this.held(document, now);
    const inTheWay = held.find((other) => !other.isHeldBy(claim.grantId) && other.overlaps(claim.range));
    if (inTheWay !== undefined) return { kind: 'refused', by: inTheWay };
    this.claims.set(keyOf(document), [...held, claim]);
    return { kind: 'taken' };
  }

  async refresh(document: LiveDocumentKey, claim: RegionClaim, now: Date): Promise<boolean> {
    const held = this.held(document, now);
    this.claims.set(keyOf(document), held.map((other) => (other.id === claim.id ? claim : other)));
    return held.some((other) => other.id === claim.id);
  }

  async release(sessionId: string, claims?: ClaimSelection): Promise<void> {
    for (const [key, held] of this.claims) {
      this.claims.set(key, held.filter((claim) => claim.sessionId !== sessionId || !selectsClaim(claims, claim.id)));
    }
  }

  async liveFor(document: LiveDocumentKey, now: Date): Promise<readonly RegionClaim[]> {
    return this.held(document, now);
  }

  /** Reads the live claims without awaiting, so that checking and taking a claim are one step. */
  private held(document: LiveDocumentKey, now: Date): readonly RegionClaim[] {
    return (this.claims.get(keyOf(document)) ?? []).filter((claim) => claim.isLive(now));
  }
}
