import { RequestContext } from '../types/request-context';

/**
 * Folds request origin (IP / user-agent) into audit metadata under a stable
 * `origin` key, without mutating the input. A request an agent made names the
 * agent on every entry it leads to, whatever use case writes it: `via`, its
 * `grantId`, `clientId` and `agentName`; facts the use case wrote itself, such as
 * who asked for the work, stay. A request an agent made through the MCP server
 * records `via: 'mcp'`, in place of the `via: 'agent'` its use case wrote, so the
 * record says which way the agent came. Omits `origin` entirely when no context
 * (or an empty context) is provided — e.g. Background/system actions. Centralized
 * so every audit write produces the same origin shape.
 *
 * @param metadata - Event-specific metadata (e.g. Before/after values).
 * @param context - Optional request origin.
 * @returns A new metadata object, with `origin` added when available.
 */
export function withOrigin(
  metadata: Record<string, unknown>,
  context?: RequestContext,
): Record<string, unknown> {
  const agent = context?.agent;
  const acting = agent === undefined ? {} : { via: 'agent', grantId: agent.grantId, clientId: agent.clientId, agentName: agent.agentName };
  const channel = context?.via === undefined ? {} : { via: context.via };
  if (context && (context.ipAddress !== undefined || context.userAgent !== undefined)) {
    return { ...acting, ...metadata, ...channel, origin: { ipAddress: context.ipAddress, userAgent: context.userAgent } };
  }
  return { ...acting, ...metadata, ...channel };
}
