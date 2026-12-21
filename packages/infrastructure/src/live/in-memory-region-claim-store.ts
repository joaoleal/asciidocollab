import { selectsClaim } from '@asciidocollab/domain';
import type { ClaimAttempt, ClaimSelection, LiveDocumentKey, RegionClaim, RegionClaimStore } from '@asciidocollab/domain';

/**
 * Builds the key of a document.
 *
 * @param document - The live document.
 * @returns `<projectId>/<yjsStateId>`.
 */
function documentKey(document: LiveDocumentKey): string {
  return `${document.projectId.value}/${document.yjsStateId.value}`;
}

/**
 * Region claims in this collaboration process's memory, per document. Lost on restart, after which
 * agents claim again. No method awaits anything, so checking and taking a claim are one step.
 */
export class InMemoryRegionClaimStore implements RegionClaimStore {
  private readonly claims = new Map<string, readonly RegionClaim[]>();

  /**
   * Takes a claim unless another grant's live claim is in the way, and forgets every claim that lapsed,
   * in any document, so that agents that went away leave nothing behind.
   *
   * @param document - The live document.
   * @param claim - The region asked for, and who asks.
   * @param now - The current time.
   * @returns Whether it was taken, or which claim is in the way.
   * @throws {Error} Never in practice.
   */
  async tryClaim(document: LiveDocumentKey, claim: RegionClaim, now: Date): Promise<ClaimAttempt> {
    this.keepOnly((held) => held.isLive(now));
    const key = documentKey(document);
    const held = this.claims.get(key) ?? [];
    const inTheWay = held.find((other) => !other.isHeldBy(claim.grantId) && other.overlaps(claim.range));
    if (inTheWay !== undefined) return { kind: 'refused', by: inTheWay };
    this.claims.set(key, [...held, claim]);
    return { kind: 'taken' };
  }

  /**
   * Replaces a live claim, matched by its id.
   *
   * @param document - The live document.
   * @param claim - The claim as it should be from now on.
   * @param now - The current time.
   * @returns False when the claim lapsed or was released.
   * @throws {Error} Never in practice.
   */
  async refresh(document: LiveDocumentKey, claim: RegionClaim, now: Date): Promise<boolean> {
    const key = documentKey(document);
    const held = this.claims.get(key) ?? [];
    const index = held.findIndex((other) => other.id === claim.id && other.isLive(now));
    if (index === -1) return false;
    this.claims.set(key, held.with(index, claim));
    return true;
  }

  /**
   * Gives up claims of an edit session.
   *
   * @param sessionId - Whose claims are given up.
   * @param claims - Which of them; all when left out.
   * @throws {Error} Never in practice.
   */
  async release(sessionId: string, claims?: ClaimSelection): Promise<void> {
    this.keepOnly((held) => held.sessionId !== sessionId || !selectsClaim(claims, held.id));
  }

  /**
   * Lists the live claims in a document.
   *
   * @param document - Which document's claims are listed.
   * @param now - The current time.
   * @returns The claims in the order they were taken.
   * @throws {Error} Never in practice.
   */
  async liveFor(document: LiveDocumentKey, now: Date): Promise<readonly RegionClaim[]> {
    return (this.claims.get(documentKey(document)) ?? []).filter((claim) => claim.isLive(now));
  }

  /** Drops the claims that do not pass, and the documents left without any. */
  private keepOnly(passes: (claim: RegionClaim) => boolean): void {
    for (const [key, held] of this.claims) {
      const kept = held.filter((claim) => passes(claim));
      if (kept.length === 0) this.claims.delete(key);
      else if (kept.length < held.length) this.claims.set(key, kept);
    }
  }
}
