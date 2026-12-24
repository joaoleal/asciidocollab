'use client';

import { useCallback, useState } from 'react';
import type { ActiveProjectAgentDto } from '@asciidocollab/shared';
import { useFileTreeEvents } from '@/hooks/use-file-tree-events';

/** What an agent did to the open file without approval. */
export interface AgentFileNotice {
  /** The agent's name: untrusted plain text; null until the list of active agents knows it. */
  agentName: string | null;
  /** What it did. */
  change: 'deleted' | 'moved';
}

/** The notice and how to put it away. */
export interface AgentFileNoticeState {
  /** The notice for the open file, or null. */
  notice: AgentFileNotice | null;
  /** Puts the notice away. */
  dismiss: () => void;
}

/** The last unapproved deletion or move of a file, by grant. */
interface Seen {
  readonly fileNodeId: string;
  readonly grantId: string | null;
  readonly change: AgentFileNotice['change'];
}

/**
 * Tells the reader of a file that an agent deleted or moved it without a person's approval, so text they
 * are reading is not silently gone or elsewhere. The event carries ids only; the agent's name comes from
 * the project's list of active agents, which the agent joined by writing, so it shows once that list
 * has it. Approved changes say nothing here: a person chose them.
 *
 * @param projectId - The project whose events are read.
 * @param fileNodeId - The open file, or null.
 * @param agents - The agents active in the project now, to name the agent by its grant.
 * @returns The notice for the open file, and how to dismiss it.
 */
export function useAgentFileNotice(projectId: string, fileNodeId: string | null, agents: readonly ActiveProjectAgentDto[]): AgentFileNoticeState {
  const [seen, setSeen] = useState<Seen | null>(null);
  useFileTreeEvents(projectId, {
    onAgentFileChanged: ({ change, fileNodeId: changed, grantId, approved }) => {
      if (approved || changed !== fileNodeId || (change !== 'deleted' && change !== 'moved')) return;
      setSeen({ fileNodeId: changed, grantId, change });
    },
  });
  const dismiss = useCallback(() => setSeen(null), []);
  if (seen === null || seen.fileNodeId !== fileNodeId) return { notice: null, dismiss };
  const agentName = agents.find(({ grantId }) => grantId === seen.grantId)?.agentName ?? null;
  return { notice: { agentName, change: seen.change }, dismiss };
}
