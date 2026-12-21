'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ActiveProjectAgentDto } from '@asciidocollab/shared';
import { useFileTreeEvents } from '@/hooks/use-file-tree-events';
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

/**
 * Tells whether an agent still counts as active at a time.
 *
 * @param agent - The row.
 * @param now - The time, in epoch ms.
 * @returns True while it holds a stream or its active window has not ended.
 */
function stillActive(agent: ActiveProjectAgentDto, now: number): boolean {
  return agent.activeUntil === null || Date.parse(agent.activeUntil) > now;
}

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
  const [now, setNow] = useState(() => Date.now());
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
        setNow(Date.now());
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

  const agents = useMemo(() => rows.filter((agent) => stillActive(agent, now)), [rows, now]);

  // Wake up when the next agent's window ends, so it leaves the list without another read.
  useEffect(() => {
    const ends = agents.flatMap((agent) => (agent.activeUntil === null ? [] : [Date.parse(agent.activeUntil)]));
    if (ends.length === 0) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, Math.min(...ends) - Date.now()));
    return () => clearTimeout(timer);
  }, [agents]);

  return { agents, status, complete, reload };
}
