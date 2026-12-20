import { isAgentRefusalReason } from '@asciidocollab/primitives';
import type { AgentRefusalReason } from '@asciidocollab/primitives';
import { ValidationError } from '../../errors/common/validation-error';

/**
 * Why the domain refused an agent: every reason an agent may be told, plus `not_in_grant`, which is
 * never told: it is answered exactly as a missing resource.
 */
export type AgentDenialReason = AgentRefusalReason | 'not_in_grant';

/** Longest detail accepted, in characters. */
export const AGENT_REFUSAL_DETAIL_MAX_LENGTH = 500;

/** Any control character (C0, DEL or C1), which has no place in a one-line detail. */
const CONTROL_CHARACTERS = /\p{Cc}/u;

const DEFAULT_DETAILS: Readonly<Record<AgentDenialReason, string>> = {
  role: "The user's current role in this project does not allow this.",
  scope: 'The access the user granted this agent does not include this.',
  project_policy: "The project's owners do not allow agents to do this here.",
  project_switch: "The project's agent settings turn this kind of change off.",
  client_not_allowed: 'This agent is not allowed in this project or on this instance.',
  instance_setting: "The instance's agent setting does not allow this.",
  grant_state: 'The access the user granted this agent is paused, expired or revoked.',
  claimed: 'Another agent is working on this part of the file.',
  quota: "This agent has used up today's allowance.",
  limit: 'The request is larger than the limit.',
  not_in_grant: 'Not found.',
};

/** A typed refusal of an agent request, with a detail the agent can show its user. */
export class AgentRefusal {
  private constructor(
    /** Why the request was refused. */
    public readonly reason: AgentDenialReason,
    /** What the agent can tell its user, in plain words. */
    public readonly detail: string,
  ) {}

  /**
   * Builds a refusal.
   *
   * @param reason - One of the closed refusal reasons, or `not_in_grant`.
   * @param detail - Optional plain-language detail; each reason has a default.
   * @returns A refusal carrying the given or the reason's default detail.
   * @throws {ValidationError} If the reason is unknown, or the detail is empty, over-long or holds control characters.
   */
  static create(reason: string, detail?: string): AgentRefusal {
    if (reason !== 'not_in_grant' && !isAgentRefusalReason(reason)) {
      throw new ValidationError(`Invalid agent refusal reason: ${reason}`);
    }
    const text = detail ?? DEFAULT_DETAILS[reason];
    if (text.length === 0 || text.length > AGENT_REFUSAL_DETAIL_MAX_LENGTH || CONTROL_CHARACTERS.test(text)) {
      throw new ValidationError('Invalid agent refusal detail');
    }
    return new AgentRefusal(reason, text);
  }

  /**
   * Builds the refusal for a resource outside the grant.
   *
   * @returns A `not_in_grant` refusal.
   */
  static notInGrant(): AgentRefusal {
    return AgentRefusal.create('not_in_grant');
  }

  /** @returns True for the out-of-grant refusal, which callers answer as a missing resource. */
  isNotInGrant(): boolean {
    return this.reason === 'not_in_grant';
  }

  /**
   * Compares by reason and detail.
   *
   * @param other - Any value; only an AgentRefusal can be equal.
   * @returns True for a refusal with the same reason and detail.
   */
  equals(other: unknown): boolean {
    return other instanceof AgentRefusal && other.reason === this.reason && other.detail === this.detail;
  }
}
