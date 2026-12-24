"use client";

import { useCallback, useEffect, useState } from "react";
import type { ProjectAgentPolicyMode } from "@asciidocollab/primitives";
import { useFileTreeEvents } from "@/hooks/use-file-tree-events";
import { agentPolicyApi } from "@/lib/api/agent-policy";

/** A project's agent policy as far as it is known: its mode, or `unknown` when it could not be read. */
export type KnownPolicyMode = ProjectAgentPolicyMode | "unknown";

/**
 * Follows what a project lets agents do, reading it again whenever an owner changes it.
 *
 * @param projectId - The project whose policy is read.
 * @returns The mode, or null until the first answer.
 */
export function useProjectAgentPolicyMode(projectId: string): KnownPolicyMode | null {
  const [mode, setMode] = useState<KnownPolicyMode | null>(null);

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

  return mode;
}
