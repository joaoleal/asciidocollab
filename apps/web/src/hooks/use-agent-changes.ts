'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import * as Y from 'yjs';
import type { AgentChangeDto } from '@asciidocollab/shared';
import { COLLAB_YTEXT_KEY } from '@/components/editor/editor-collab-extensions';
import { useFileTreeEvents } from '@/hooks/use-file-tree-events';
import { agentChangesApi } from '@/lib/api/agent-changes';
import type { PlacedAgentChange } from '@/lib/codemirror/agent-change-markers';
import { resolveRelativeRange } from '@/lib/review/anchor';

/**
 * How long the text rests before the places are worked out again. The editor moves the marks along with
 * every edit by itself, so this only settles what that cannot know, such as text that arrived late.
 */
const SETTLE_MS = 300;

const NO_CHANGES: PlacedAgentChange[] = [];

function samePlaces(a: readonly PlacedAgentChange[], b: readonly PlacedAgentChange[]): boolean {
  return a.length === b.length && a.every(({ id, from, to }, index) => id === b[index].id && from === b[index].from && to === b[index].to);
}

function placeAll(changes: readonly AgentChangeDto[], ydoc: Y.Doc): PlacedAgentChange[] {
  return changes.flatMap(({ relPos, ...change }) => {
    const range = resolveRelativeRange(relPos, ydoc);
    return range === null ? [] : [{ ...change, ...range }];
  });
}

/**
 * Reads which text of the open file agents changed directly, and where that text stands now. A file that
 * cannot be read keeps the marks it has: they are a hint beside the text, not worth an error over it.
 *
 * @param projectId - Whose files are open.
 * @param fileNodeId - The open file, or null when none is.
 * @param ydoc - The file's shared document, or null while there is none.
 * @returns The changes with their places, the latest first.
 */
export function useAgentChanges(projectId: string, fileNodeId: string | null, ydoc: Y.Doc | null): PlacedAgentChange[] {
  const [placed, setPlaced] = useState(NO_CHANGES);
  const load = useRef<() => void>(() => undefined);

  useEffect(() => {
    if (ydoc === null || fileNodeId === null) return;
    let request = 0;
    let known: readonly AgentChangeDto[] = [];
    let timer: ReturnType<typeof setTimeout> | null = null;
    const settle = () => {
      timer = null;
      const next = placeAll(known, ydoc);
      setPlaced((previous) => (samePlaces(previous, next) ? previous : next));
    };
    const read = async () => {
      const mine = ++request;
      try {
        const changes = await agentChangesApi.list(projectId, fileNodeId);
        if (mine !== request) return;
        known = changes;
        settle();
      } catch {
        // The next event reads again.
      }
    };
    const settleSoon = () => {
      if (timer !== null) clearTimeout(timer);
      timer = known.length === 0 ? null : setTimeout(settle, SETTLE_MS);
    };
    const text = ydoc.getText(COLLAB_YTEXT_KEY);
    text.observe(settleSoon);
    load.current = () => void read();
    void read();
    return () => {
      request = -1;
      load.current = () => undefined;
      text.unobserve(settleSoon);
      if (timer !== null) clearTimeout(timer);
      setPlaced(NO_CHANGES);
    };
  }, [projectId, fileNodeId, ydoc]);

  const reload = useCallback(() => load.current(), []);
  useFileTreeEvents(projectId, {
    // Saving follows every edit of the live text, an agent's included.
    onContentChanged: (event) => {
      if (event.fileNodeId === fileNodeId) reload();
    },
    onAgentWorkChanged: reload,
    onAgentsChanged: reload,
    onConnected: reload,
  });

  return placed;
}
