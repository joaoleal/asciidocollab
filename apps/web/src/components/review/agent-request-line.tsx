import type { AgentRequestNotDeliveredReason } from '@asciidocollab/primitives';
import type { AgentRequestStateDto } from '@asciidocollab/shared';
import { AgentBadge } from '@/components/agents/agent-badge';

/** Says what became of a request, after the agent's name. */
function outcome({ agent, delivered, reason }: AgentRequestStateDto, asker: string): string {
  if (delivered) return `was asked by ${asker}`;
  if (reason === 'TEXT_CHANGED') return `was asked by ${asker}, but the text was changed since, so the request no longer counts`;
  return `was not asked, because ${because(reason, agent.userName)} (asked by ${asker})`;
}

/** Finishes "it was not asked, because …" for each reason. */
function because(reason: AgentRequestNotDeliveredReason | null, userName: string): string {
  if (reason === 'NOT_ALLOWED') return `it takes requests only from ${userName}`;
  if (reason === 'FROM_AGENT') return 'an agent cannot ask another agent';
  return 'it cannot work on this thread now';
}

/**
 * Tells whether an agent that a comment or task addresses was asked, by whom, and why not.
 *
 * @param props - The request and what became of it.
 * @returns One line of plain text beside the agent's badge.
 */
export function AgentRequestLine({ request }: { request: AgentRequestStateDto }) {
  const { agent, askedBy } = request;
  const asker = askedBy === '' ? 'a deleted user' : askedBy;
  return (
    <p data-testid="agent-request" className="flex flex-wrap items-center gap-1 break-words text-[11px] text-muted-foreground">
      <AgentBadge agentName={agent.agentName} userName={agent.userName} className="max-w-full" />{' '}
      {outcome(request, asker)}
    </p>
  );
}
