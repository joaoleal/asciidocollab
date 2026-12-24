'use client';
import { useRef } from 'react';
import type { FileTreeEventDto } from '@asciidocollab/shared';
import { useFileTreeEvents } from '@/hooks/use-file-tree-events';

/** What a holder of project file content does when the files it was read from may have changed. */
export interface ProjectFileChangeHandlers {
  /**
   * Handles a change to exactly one file: it was added, or removed.
   *
   * @param path - The file's project-relative path, without a leading slash.
   */
  onFileChanged: (path: string) => void;
  /**
   * Handles a change that may have touched any file: a git operation, an agent's file, a rename or
   * move (the event does not say where the file was before), a removed folder, or an interruption of the event stream.
   */
  onAllFilesChanged: () => void;
}

/**
 * Reports changes to the project's stored files, for whatever keeps a copy of their content.
 *
 * Edits of an open text document are not among them; those arrive as `content-changed` frames.
 *
 * @param projectId - The project to watch.
 * @param handlers - What to do about each kind of change.
 */
export function useProjectFileChanges(projectId: string, handlers: ProjectFileChangeHandlers): void {
  // Whatever happened while the stream was down was never announced, so its return counts as a change
  // to everything. The first connection of a page is no such return.
  const streamWasInterrupted = useRef(false);

  useFileTreeEvents(projectId, {
    onFileTreeEvent: ({ type, nodeType, path }: FileTreeEventDto) => {
      if (type === 'created' && nodeType === 'folder') return;
      if (nodeType === 'file' && (type === 'created' || type === 'deleted')) {
        handlers.onFileChanged(path.replace(/^\/+/, ''));
        return;
      }
      handlers.onAllFilesChanged();
    },
    onTreeChanged: () => handlers.onAllFilesChanged(),
    // The event names the file by its id only, and a moved one was somewhere else before.
    onAgentFileChanged: () => handlers.onAllFilesChanged(),
    onReconnect: () => {
      streamWasInterrupted.current = true;
    },
    onConnected: () => {
      if (!streamWasInterrupted.current) return;
      streamWasInterrupted.current = false;
      handlers.onAllFilesChanged();
    },
  });
}
