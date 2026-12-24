/**
 * The origin of an authenticated request, threaded from the delivery layer into
 * audit metadata. Both fields are optional — background or
 * system-initiated actions legitimately lack a request origin.
 *
 * Defined in the domain (rather than `shared`) because domain use cases consume
 * it directly and the domain layer must not depend on outer layers.
 */
export interface RequestContext {
  /** Source network address of the request, when available. */
  readonly ipAddress?: string;
  /** Client identifier (user-agent) of the request, when available. */
  readonly userAgent?: string;
  /** Set when an agent's request reached the agent interface through the MCP server of this instance. */
  readonly via?: 'mcp';
  /** The agent that made the request, for every audit entry the request leads to; absent for a person. */
  readonly agent?: ActingAgent;
}

/** The agent behind a request, as the audit log names it. */
export interface ActingAgent {
  /** The grant it acts under. */
  readonly grantId: string;
  /** Its registered client's id. */
  readonly clientId: string;
  /** The name its client goes by. */
  readonly agentName: string;
}
