'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ActiveProjectAgentDto } from '@asciidocollab/shared';
import { useFileTreeEvents } from '@/hooks/use-file-tree-events';
import { useStillActive } from '@/hooks/use-still-active';
import { agentPolicyApi } from '@/lib/api/agent-policy';

/** The agents active in a project now, as the header list, the file tree and the editor show them. */
export interface ActiveAgentsState {
  /** The agents still inside their active window, most recently active first. */
  agents: ActiveProjectAgentDto[];
  /** Whether the first read is still running, succeeded, or failed. */
  status: 'loading' | 'ready' | 'error';
  /** False when the server could list only the agents holding a live stream. */
  complete: boolean;
  /** Reads the list again, after an action changed it. */
  reload: () => void;
}

/** When an agent's active window ends, or null while it holds a live stream. */
const windowEnd = (agent: ActiveProjectAgentDto): string | null => agent.activeUntil;

/**
 * Reads the agents active in a project and keeps the list current: again on every `agents-changed`
 * project event, and whenever the event stream connects, since what was sent before then is lost. A
 * burst of these costs one more read after the one in flight. An agent leaves the list by itself when
 * its active window ends.
 *
 * @param projectId - Whose active agents are read.
 * @returns The agents, the read status and a reload.
 */
export function useActiveAgents(projectId: string): ActiveAgentsState {
  const [rows, setRows] = useState<ActiveProjectAgentDto[]>([]);
  const [status, setStatus] = useState<ActiveAgentsState['status']>('loading');
  const [complete, setComplete] = useState(true);
  const load = useRef<() => void>(() => undefined);

  useEffect(() => {
    let current = true;
    let inFlight = false;
    let again = false;
    const read = async () => {
      if (inFlight) {
        again = true;
        return;
      }
      inFlight = true;
      do {
        again = false;
        try {
          const answer = await agentPolicyApi.activeAgents(projectId);
          if (!current) return;
          setRows(answer.data);
          setComplete(answer.complete);
          setStatus('ready');
        } catch {
          if (!current) return;
          setRows([]);
          setStatus('error');
        }
      } while (again);
      inFlight = false;
    };
    load.current = () => void read();
    // Another project's agents never show while this one's are read.
    setRows([]);
    setStatus('loading');
    void read();
    return () => {
      current = false;
    };
  }, [projectId]);

  const reload = useCallback(() => load.current(), []);
  useFileTreeEvents(projectId, { onAgentsChanged: reload, onConnected: reload });

  const agents = useStillActive(rows, windowEnd);

  return { agents, status, complete, reload };
}
