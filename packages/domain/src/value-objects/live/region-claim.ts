import { ValidationError } from '../../errors/common/validation-error';
import type { AgentGrantId } from '../ids/agent-grant-id';

/** How long a claim outlives its agent's last request. */
export const REGION_CLAIM_LIFETIME_MS = 5 * 60 * 1000;

/** A stretch of a live text, in character offsets. */
interface ClaimedRange {
  /** First character. */
  readonly from: number;
  /** Just past the last character. */
  readonly to: number;
}

/** What a claim is made of. */
export interface RegionClaimProperties {
  /** Tells the claims of one session apart. */
  readonly id: string;
  /** The edit session that holds it; closing the session releases it. */
  readonly sessionId: string;
  /** The grant whose edits it lets through. */
  readonly grantId: AgentGrantId;
  /** The agent and its person, as others are told. */
  readonly holder: { readonly agentName: string; readonly onBehalfOf: string };
  /** Follows the claimed text through later edits; opaque here. */
  readonly anchor: Uint8Array;
  /** Where the claimed text was when the claim was made or last looked up. */
  readonly range: ClaimedRange;
  /** The holder's last request. */
  readonly lastRequestAt: Date;
}

/**
 * A region of a live document one agent has asked other agents to leave alone. It lapses five minutes
 * after its agent's last request, so an agent that went away blocks nobody. People are never held up by
 * it.
 */
export class RegionClaim {
  private constructor(private readonly properties: RegionClaimProperties) {}

  /**
   * Makes a claim.
   *
   * @param properties - Who holds which place, and when they last asked.
   * @returns Who may edit the place until it lapses.
   * @throws {ValidationError} When the range is not two whole offsets in order.
   */
  static create(properties: RegionClaimProperties): RegionClaim {
    const { from, to } = properties.range;
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to < from) {
      throw new ValidationError('A claimed range is two whole offsets in order');
    }
    return new RegionClaim({ ...properties, range: { from, to }, lastRequestAt: new Date(properties.lastRequestAt) });
  }

  /** @returns What tells the claims of one session apart. */
  get id(): string {
    return this.properties.id;
  }

  /** @returns The edit session that holds it. */
  get sessionId(): string {
    return this.properties.sessionId;
  }

  /** @returns The grant that holds it. */
  get grantId(): AgentGrantId {
    return this.properties.grantId;
  }

  /** @returns The agent and its person, as others are told. */
  get holder(): RegionClaimProperties['holder'] {
    return this.properties.holder;
  }

  /** @returns The holder with the time the claim lapses, as whoever is in its way is told. */
  get heldBy(): RegionClaimProperties['holder'] & { readonly until: Date } {
    return { ...this.properties.holder, until: this.expiresAt };
  }

  /** @returns The anchor that follows the claimed text. */
  get anchor(): Uint8Array {
    return this.properties.anchor;
  }

  /** @returns Where the claimed text was last known to be. */
  get range(): ClaimedRange {
    return this.properties.range;
  }

  /** @returns When it lapses unless its agent makes another request. */
  get expiresAt(): Date {
    return new Date(this.properties.lastRequestAt.getTime() + REGION_CLAIM_LIFETIME_MS);
  }

  /**
   * Tells whether the claim still counts.
   *
   * @param now - The current time.
   * @returns False from the moment it lapses.
   */
  isLive(now: Date): boolean {
    return now.getTime() < this.expiresAt.getTime();
  }

  /**
   * Tells whether an edit or another claim reaches into this one. Next to it is not into it.
   *
   * @param range - A range in the same text this claim's range is in.
   * @returns True when they share a character, one is a place inside the other, or both are the same
   *   empty place.
   */
  overlaps(range: ClaimedRange): boolean {
    const own = this.properties.range;
    if (own.from === own.to && range.from === range.to) return own.from === range.from;
    return own.from < range.to && range.from < own.to;
  }

  /**
   * Tells whether a grant holds the claim.
   *
   * @param grantId - The grant acting, or null for a person.
   * @returns True for the holder's own grant.
   */
  isHeldBy(grantId: AgentGrantId | null): boolean {
    return grantId !== null && this.properties.grantId.equals(grantId);
  }

  /**
   * Starts the claim's lifetime again.
   *
   * @param at - The holder's latest request.
   * @returns The renewed claim; one that arrives late never shortens it.
   */
  renewed(at: Date): RegionClaim {
    const last = this.properties.lastRequestAt;
    return RegionClaim.create({ ...this.properties, lastRequestAt: at.getTime() > last.getTime() ? at : last });
  }

  /**
   * Notes where the claimed text is now.
   *
   * @param range - Its place in the current text.
   * @returns The claim over that place.
   * @throws {ValidationError} When the range is not two whole offsets in order.
   */
  movedTo(range: ClaimedRange): RegionClaim {
    return RegionClaim.create({ ...this.properties, range });
  }
}
