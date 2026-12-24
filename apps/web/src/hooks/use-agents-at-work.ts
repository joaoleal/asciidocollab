'use client';

import { useEffect, useState } from 'react';
import { readAgentAwareness, type AgentAwarenessState } from '@asciidocollab/shared';
import type { AwarenessLike } from '@/hooks/use-collab-presence';

const NOBODY: AgentAwarenessState[] = [];

function collectAgents(awareness: AwarenessLike): AgentAwarenessState[] {
  return [...awareness.getStates().values()].map((state) => readAgentAwareness(state)).filter((agent) => agent !== null);
}

/**
 * Follows the agents that work in the open document, as collab publishes them over awareness.
 *
 * @param awareness - The document's awareness, or null without a shared document.
 * @returns One entry per edit session; the same array while nothing about them changes.
 */
export function useAgentsAtWork(awareness: AwarenessLike | null): AgentAwarenessState[] {
  const [agents, setAgents] = useState(NOBODY);

  useEffect(() => {
    if (awareness === null) return;
    const update = (): void => {
      const next = collectAgents(awareness);
      // Every keystroke of a person changes awareness too.
      setAgents((previous) => (JSON.stringify(previous) === JSON.stringify(next) ? previous : next));
    };
    update();
    awareness.on('change', update);
    return () => {
      awareness.off('change', update);
      setAgents(NOBODY);
    };
  }, [awareness]);

  return agents;
}
