'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { ProjectAgentsChangeDto, ProjectAgentsSummaryDto } from '@asciidocollab/shared';
import { API_BASE_URL } from '@/lib/api/base-url';
import { listenToEventsWorker } from '@/lib/events-worker';

/** What a project list holds of a project's agents. */
interface ListedProject {
  id: string;
  agents?: ProjectAgentsSummaryDto;
}

/** The one stream of agent changes in every project the signed-in person is in. */
const PROJECT_AGENTS_STREAM = {
  key: 'project-agents',
  subscribe: { type: 'subscribe-project-agents', apiBase: API_BASE_URL },
  unsubscribe: { type: 'unsubscribe-project-agents' },
};

/**
 * Keeps the agents of a list of projects current over one connection for the whole list. Whenever the
 * stream connects the list is read again, since what changed before then was not sent; a change that
 * arrives during that read is newer than its answer and stays. A failed read keeps what is shown.
 *
 * @param projects - The projects the page lists.
 * @param readAgain - Reads the same list again.
 * @returns The projects, each with its agents as last heard; the same object for an unchanged one.
 */
export function useLiveProjectAgents<Project extends ListedProject>(
  projects: Project[],
  readAgain: () => Promise<ListedProject[]>,
): Project[] {
  const [heard, setHeard] = useState<ReadonlyMap<string, ProjectAgentsSummaryDto>>(new Map());
  const read = useRef(readAgain);
  read.current = readAgain;

  useEffect(() => {
    let latestRead: object | null = null;
    // The projects that changed since the latest read began.
    let changed = new Set<string>();

    const readList = async () => {
      const thisRead = {};
      latestRead = thisRead;
      changed = new Set();
      try {
        const listed = await read.current();
        if (latestRead !== thisRead) return;
        const kept = changed;
        setHeard((current) => {
          const next = new Map(current);
          for (const { id, agents } of listed) if (agents && !kept.has(id)) next.set(id, agents);
          return next;
        });
      } catch {
        // The cards keep what they show; the next change or connection brings them up to date.
      }
    };

    const stop = listenToEventsWorker(PROJECT_AGENTS_STREAM, ({ data }) => {
      if (data?.type === 'project-agents-connected') void readList();
      if (data?.type !== 'project-agents-event') return;
      const { projectId, agents }: ProjectAgentsChangeDto = data.event;
      changed.add(projectId);
      setHeard((current) => new Map(current).set(projectId, agents));
    });
    return () => {
      latestRead = null;
      stop();
    };
  }, []);

  return useMemo(
    () =>
      projects.map((project) => {
        const agents = heard.get(project.id);
        return agents ? { ...project, agents } : project;
      }),
    [projects, heard],
  );
}
