'use client';

import { Bot } from 'lucide-react';
import type { ActiveProjectAgentDto } from '@asciidocollab/shared';

/** What an agent's activity is called beside a file it is working in. */
const DOING: Readonly<Record<ActiveProjectAgentDto['activity'], string>> = {
  READING: 'reading',
  EDITING: 'editing',
  PROPOSING: 'proposing changes',
  WAITING_APPROVAL: 'waiting for approval',
};

/**
 * Groups the active agents by the files they used recently, for the file tree's marks.
 *
 * @param agents - The agents active in the project now.
 * @returns For each file id, the agents that used it.
 */
export function agentsByFile(agents: readonly ActiveProjectAgentDto[]): Map<string, ActiveProjectAgentDto[]> {
  const byFile = new Map<string, ActiveProjectAgentDto[]>();
  for (const agent of agents) {
    for (const file of agent.files) {
      const list = byFile.get(file.fileNodeId);
      if (list === undefined) byFile.set(file.fileNodeId, [agent]);
      else if (!list.includes(agent)) list.push(agent);
    }
  }
  return byFile;
}

/**
 * Marks a file-tree node an AI agent is reading or editing now, beside the avatars of the people who
 * have it open: an agent icon in the agent colour, with every agent, its member and what it does named
 * in the accessible name and on hover. Renders nothing when no agent works in the file.
 */
export function AgentActivityMarker({ agents }: { agents: readonly ActiveProjectAgentDto[] }) {
  if (agents.length === 0) return null;
  const names = agents.map((agent) => `${agent.agentName} for ${agent.userName} (${DOING[agent.activity]})`).join(', ');
  return (
    <span
      data-testid="agent-activity-marker"
      role="img"
      aria-label={`${agents.length === 1 ? 'AI agent' : 'AI agents'} working here: ${names}`}
      title={names}
      tabIndex={0}
      className="flex shrink-0 items-center gap-0.5 rounded-full text-[hsl(var(--agent))] outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <Bot className="h-3.5 w-3.5" aria-hidden="true" />
      {agents.length > 1 && <span aria-hidden="true" className="text-[10px] tabular-nums">{agents.length}</span>}
    </span>
  );
}
