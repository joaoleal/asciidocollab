'use client';
import { useState, useRef, useCallback, useEffect } from 'react';
import type { CollabAuthRole } from '@asciidocollab/shared';
import { fileContentUrl, readContentText } from '@/lib/api/file-content';
import { getCollabDocumentInfo } from '@/lib/api/collab';
import { findSessionFile } from '@/lib/collab/document-sessions';

/** Collaboration room info for the selected file, present only on the collab path. */
export interface SelectedFileCollab {
  /** Yjs state id forming the room name with the project id. */
  yjsStateId: string;
  /** The backing Document's id, used as the key for document-scoped APIs such as review items. */
  documentId: string;
  /** The current user's collaboration role for this document. */
  role: CollabAuthRole;
}

/** Represents the currently selected file node in the editor layout. */
export interface SelectedFile {
  /** Unique file node identifier. */
  nodeId: string;
  /** Display name of the file or folder. */
  nodeName: string;
  /** Whether the node is a file or a folder. */
  nodeType: 'file' | 'folder';
  /** Absolute path within the project. */
  path: string;
}

/** Tracks the loading/loaded/error state of the selected file's content. */
export interface FileContentState {
  /** The file's text with `\n` line breaks; null while loading or on error. */
  content: string | null;
  /** True while a content fetch is in-flight. */
  isLoading: boolean;
  /** Error message if the last fetch failed; null otherwise. */
  error: string | null;
  /** True when the Content-Type is not text/*. */
  isBinary: boolean;
  /** True when the content fetch returned a non-OK status — the file was deleted, moved, or forbidden. */
  notFound: boolean;
  /**
   * Collaboration room info when the file is a collaborative document. When set,
   * the editor binds to Yjs and the REST `GET /content` fetch is skipped (the
   * collaboration server owns load/save); `null` for a file without one.
   */
  collab: SelectedFileCollab | null;
  /**
   * True when the file is text but the API returned no collaborative document for it (a 404 from
   * `GET /collab`). For an AsciiDoc document or a theme, which are always collaborative, that is an
   * anomaly such as a stale or misconfigured API; any other text file (a Markdown README imported
   * from git, an uploaded `.txt`) is stored as a plain file and has none by design — the editor says
   * which. Either way it MUST open read-only: typing is saved through the shared document alone.
   */
  collabUnavailable: boolean;
}

const initialContentState: FileContentState = {
  content: null,
 
  isLoading: false,
  error: null,
  isBinary: false,
  notFound: false,
  collab: null,
  collabUnavailable: false,
};

/** Manages file selection state and fetches file content with abort-on-navigate support. */
export function useFileSelection(projectId: string) {
  const [selectedFile, setSelectedFile] = useState<SelectedFile | null>(null);
  const [contentState, setContentState] = useState<FileContentState>(initialContentState);
  const abortReference = useRef<AbortController | null>(null);

  const selectFile = useCallback(
    async (nodeId: string, nodeName: string, nodePath: string, nodeType: 'file' | 'folder' = 'file') => {
      if (abortReference.current) {
        abortReference.current.abort();
      }

      const file: SelectedFile = { nodeId, nodeName, nodeType, path: nodePath };
      setSelectedFile(file);

      if (nodeType !== 'file') {
        setContentState(initialContentState);
        return;
      }

      const controller = new AbortController();
      abortReference.current = controller;
      setContentState({ content: null, isLoading: true, error: null, isBinary: false, notFound: false, collab: null, collabUnavailable: false });

      // Collab path (B3/M2): if the file backs a collaborative document, the editor binds to Yjs
      // and the collaboration server owns load/save — so skip the REST content fetch entirely. A
      // 404 (null) means a binary asset / no document → fall through to the read-only fetch below.
      // Any OTHER failure (401/403/5xx) says nothing about the file, so surface the error instead.
      try {
        const collab = await getCollabDocumentInfo(projectId, nodeId);
        if (controller.signal.aborted) return;
        if (collab) {
          setContentState({ content: null, isLoading: false, error: null, isBinary: false, notFound: false, collab, collabUnavailable: false });
          return;
        }
      } catch (error_) {
        if (controller.signal.aborted) return;
        // Text typed here that the server does not have yet stays within reach, whatever the server says.
        const held = findSessionFile(projectId, nodeId);
        if (held) {
          setContentState({ ...initialContentState, collab: held.collab });
          return;
        }
        setContentState({
          content: null,
         
          isLoading: false,
          error: error_ instanceof Error ? error_.message : 'Failed to open the document.',
          isBinary: false,
          notFound: false,
          collab: null,
          collabUnavailable: false,
        });
        return;
      }

      try {
        const response = await fetch(
          fileContentUrl(projectId, nodeId),
          { credentials: 'include', signal: controller.signal },
        );

        // A non-OK response means the node no longer exists (deleted/moved → id changed) or is
        // forbidden. Surface a `notFound` signal — no body read, no error UI — so the caller can
        // clear stale memory and fall back gracefully.
        if (!response.ok) {
          setContentState({ content: null, isLoading: false, error: null, isBinary: false, notFound: true, collab: null, collabUnavailable: false });
          return;
        }

        const contentType = response.headers.get('Content-Type') ?? '';
        if (!contentType.startsWith('text/')) {
          setContentState({ content: null, isLoading: false, error: null, isBinary: true, notFound: false, collab: null, collabUnavailable: false });
          return;
        }

        const text = await readContentText(response);
        // Getting here means GET /collab returned 404 (no collaborative document): a text file stored
        // as a plain file, or an anomaly for an AsciiDoc document. Either way it opens read-only.
        setContentState({ content: text, isLoading: false, error: null, isBinary: false, notFound: false, collab: null, collabUnavailable: true });
      } catch (error_) {
        if (error_ instanceof DOMException && error_.name === 'AbortError') return;
        setContentState({
          content: null,
         
          isLoading: false,
          error: error_ instanceof Error ? error_.message : 'An error occurred.',
          isBinary: false,
          notFound: false,
          collab: null,
          collabUnavailable: false,
        });
      }
    },
    [projectId],
  );

  const clearSelection = useCallback(() => {
    if (abortReference.current) {
      abortReference.current.abort();
      abortReference.current = null;
    }
    setSelectedFile(null);
    setContentState(initialContentState);
  }, []);

  useEffect(() => () => { abortReference.current?.abort(); }, []);

  return { selectedFile, contentState, selectFile, clearSelection };
}
