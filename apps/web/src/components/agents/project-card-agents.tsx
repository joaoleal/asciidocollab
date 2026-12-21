"use client";

import { useState } from "react";
import { Bot } from "lucide-react";
import type { ProjectAgentsSummaryDto } from "@asciidocollab/shared";
import type { ProjectAgentPolicyMode } from "@asciidocollab/primitives";
import { POLICY_MODE_SHORT } from "@/components/agents/agent-policy-words";
import { useActiveAgents } from "@/hooks/use-active-agents";
import { useFileTreeEvents } from "@/hooks/use-file-tree-events";
import { agentPolicyApi } from "@/lib/api/agent-policy";

/** Props of a project card's agent line. */
interface ProjectCardAgentsProperties {
  /** The project the card shows. */
  projectId: string;
  /** What the project list said: the policy and how many agents are active. */
  summary: ProjectAgentsSummaryDto;
}

/** Shows the policy in words and, when agents work in the project now, how many. */
function AgentLine({ mode, activeNow }: { mode: ProjectAgentPolicyMode; activeNow: number }) {
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1" data-testid="project-card-agents">
      <span className="flex items-center gap-1">
        <Bot className="h-3 w-3" aria-hidden="true" />
        <span>Agents: {POLICY_MODE_SHORT[mode]}</span>
      </span>
      {activeNow > 0 && <span className="font-medium text-[hsl(var(--agent))]">{activeNow} active now</span>}
    </span>
  );
}

/** Keeps the line of a project that lets agents in current from the project's events. */
function LiveAgentLine({ projectId, summary, onModeChange }: ProjectCardAgentsProperties & { onModeChange: (mode: ProjectAgentPolicyMode) => void }) {
  const { agents, status } = useActiveAgents(projectId);

  async function readPolicy(): Promise<void> {
    try {
      const policy = await agentPolicyApi.policy(projectId);
      onModeChange(policy.mode);
    } catch {
      // The card keeps the last policy it knows; opening the project shows whether it can be read.
    }
  }

  useFileTreeEvents(projectId, { onAgentPolicyChanged: () => void readPolicy(), onConnected: () => void readPolicy() });

  return <AgentLine mode={summary.policyMode} activeNow={status === "ready" ? agents.length : summary.activeNow} />;
}

/**
 * A project card's agent policy and how many agents are active in the project now. It starts from what
 * the project list said and follows the project's events. A project with agents off is not followed:
 * following costs one open connection per project, and no agent can become active there.
 *
 * @param props - The project and what the project list said of its agents.
 * @returns The line.
 */
export function ProjectCardAgents({ projectId, summary }: ProjectCardAgentsProperties) {
  const [mode, setMode] = useState<ProjectAgentPolicyMode>(summary.policyMode);
  if (mode === "DISABLED") return <AgentLine mode={mode} activeNow={0} />;
  return <LiveAgentLine projectId={projectId} summary={{ ...summary, policyMode: mode }} onModeChange={setMode} />;
}
