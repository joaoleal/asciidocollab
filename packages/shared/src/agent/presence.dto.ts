import { isAgentActivity } from '@asciidocollab/primitives';
import type { AgentActivity } from '@asciidocollab/primitives';

/** @file What collab publishes about an agent over Yjs awareness, beside the entries people's browsers publish. */

/** Who an agent's entry stands for; the `kind` sets it apart from a person's `user` field, which has none. */
export interface AgentAwarenessUser {
  /** Always `agent`. Collab drops such an entry when a client sends it. */
  kind: 'agent';
  /** The agent. */
  agentName: string;
  /** The person it works for. */
  onBehalfOf: string;
  /** A CSS colour: the agent design token. */
  color: string;
}

/** A place in a document's text that follows it. */
export interface AgentAwarenessPlace {
  /** The document, as named in its room. */
  yjsStateId: string;
  /** Base64 of the packed relative positions of both ends. */
  relPos: string;
}

/** The awareness state of one edit session. */
export interface AgentAwarenessState {
  /** The edit session. */
  sessionId: string;
  /** Who works. */
  user: AgentAwarenessUser;
  /** What the agent does. */
  activity: AgentActivity;
  /** The file the agent is in. */
  openFileNodeId: string | null;
  /** The regions it has claimed, in any of its documents. */
  claimedRanges: AgentAwarenessPlace[];
  /** Where it changed text last, or null before its first change. */
  agentCursor: AgentAwarenessPlace | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPlace(value: unknown): value is Record<string, unknown> & AgentAwarenessPlace {
  return isRecord(value) && typeof value.yjsStateId === 'string' && typeof value.relPos === 'string';
}

/**
 * Tells whether an awareness state says it belongs to an agent, whole or not.
 *
 * @param state - An awareness state of any client.
 * @returns True when its user is of the agent kind.
 */
export function claimsToBeAgent(state: unknown): boolean {
  return isRecord(state) && isRecord(state.user) && state.user.kind === 'agent';
}

/**
 * Reads an agent's entry from an awareness state.
 *
 * @param state - An awareness state of any client.
 * @returns The entry with its known fields only, or null for a person's or a malformed one.
 */
export function readAgentAwareness(state: unknown): AgentAwarenessState | null {
  if (!isRecord(state) || !isRecord(state.user) || state.user.kind !== 'agent') return null;
  const { sessionId, activity, openFileNodeId, claimedRanges, agentCursor } = state;
  const { agentName, onBehalfOf, color } = state.user;
  if (typeof sessionId !== 'string' || typeof agentName !== 'string' || typeof onBehalfOf !== 'string' || typeof color !== 'string') return null;
  if (!isAgentActivity(activity) || !Array.isArray(claimedRanges) || !claimedRanges.every((claim) => isPlace(claim))) return null;
  if (agentCursor !== null && !isPlace(agentCursor)) return null;
  return {
    sessionId,
    user: { kind: 'agent', agentName, onBehalfOf, color },
    activity,
    openFileNodeId: typeof openFileNodeId === 'string' ? openFileNodeId : null,
    claimedRanges: claimedRanges.map(({ yjsStateId, relPos }) => ({ yjsStateId, relPos })),
    agentCursor: agentCursor === null ? null : { yjsStateId: agentCursor.yjsStateId, relPos: agentCursor.relPos },
  };
}
