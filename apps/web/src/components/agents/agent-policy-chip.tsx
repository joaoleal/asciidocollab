"use client";

import { useCallback, useEffect, useState } from "react";
import type { ProjectAgentPolicyMode } from "@asciidocollab/primitives";
import { Badge } from "@/components/ui/badge";
import { POLICY_MODE_EXPLANATION, POLICY_MODE_SHORT } from "@/components/agents/agent-policy-words";
import { useFileTreeEvents } from "@/hooks/use-file-tree-events";
import { agentPolicyApi } from "@/lib/api/agent-policy";

/** Props of the header's policy chip. */
interface AgentPolicyChipProperties {
  /** The project whose policy is shown. */
  projectId: string;
}

/**
 * The project header's agent policy chip: the policy in words for every member, never by colour alone.
 * It reads the policy again whenever an owner changes it.
 *
 * @param props - The project.
 * @returns A badge naming the mode, with its meaning for screen readers.
 */
export function AgentPolicyChip({ projectId }: AgentPolicyChipProperties) {
  const [mode, setMode] = useState<ProjectAgentPolicyMode | "unknown" | null>(null);

  const load = useCallback(async () => {
    try {
      const policy = await agentPolicyApi.policy(projectId);
      setMode(policy.mode);
    } catch {
      setMode("unknown");
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  useFileTreeEvents(projectId, { onAgentPolicyChanged: () => void load() });

  let text = "Agents: …";
  let explanation = "Reading the project's agent policy";
  if (mode === "unknown") {
    text = "Agents: unknown";
    explanation = "The project's agent policy could not be read";
  } else if (mode !== null) {
    text = `Agents: ${POLICY_MODE_SHORT[mode]}`;
    explanation = POLICY_MODE_EXPLANATION[mode];
  }

  return (
    <Badge variant="outline" className="shrink-0 whitespace-nowrap" data-testid="agent-policy-chip">
      <span>{text}</span>
      <span className="sr-only">. {explanation}</span>
    </Badge>
  );
}
