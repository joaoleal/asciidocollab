"use client";

import { Bot } from "lucide-react";
import type { ProjectAgentsSummaryDto } from "@asciidocollab/shared";
import { POLICY_MODE_SHORT } from "@/components/agents/agent-policy-words";
import { useStillActive } from "@/hooks/use-still-active";

/** The summary already lists when each agent's window ends. */
const windowEnd = (end: string | null): string | null => end;

/**
 * A project card's agent policy and how many agents are active in the project now. The page that lists the
 * projects keeps the summary current, over one connection for all its cards; the card only drops an agent
 * once its active window ends.
 *
 * @param props - What the page knows of the project's agents.
 * @returns The line.
 */
export function ProjectCardAgents({ summary }: {
  /** The project's policy and until when each active agent counts. */
  summary: ProjectAgentsSummaryDto;
}) {
  const active = useStillActive(summary.activeUntil, windowEnd);
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1" data-testid="project-card-agents">
      <span className="flex items-center gap-1">
        <Bot className="h-3 w-3" aria-hidden="true" />
        <span>Agents: {POLICY_MODE_SHORT[summary.policyMode]}</span>
      </span>
      {active.length > 0 && <span className="font-medium text-[hsl(var(--agent))]">{active.length} active now</span>}
    </span>
  );
}
