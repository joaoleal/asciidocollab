'use client';
import { useEffect, useRef, useState } from 'react';
import { useCollabDocument, type ConnectionState, type SessionRefusal } from '@/hooks/use-collab-document';
import { useKeptForReload, useUnsentState } from '@/hooks/use-unsent-text';
import { useProjectPresence } from '@/hooks/use-project-presence';
import { useCurrentUser } from '@/contexts/current-user-context';
import { getDocumentContent } from '@/lib/api/file-content';
import { getCollabDocumentInfo } from '@/lib/api/collab';
import type { CollabAuthRole } from '@asciidocollab/shared';
import type { SelectedFile, FileContentState } from '@/hooks/use-file-selection';
import type { CollabBinding } from '@/components/editor/asciidoc-editor';

interface ManagedCollabOptions {
  projectId: string;
  selectedFile: SelectedFile | null;
  contentState: FileContentState;
  canEdit: boolean;
  // 1-based cursor line in the open file, published via awareness for outline presence.
  cursorLine?: number | null;
  /** Changes whenever the project's git operation moves on, which is when a refused session may open. */
  gitProgress?: string | null;
  /** Counts the changes others saved to the open file. */
  savedRevision?: number;
}

interface ManagedCollab {
  /** Project-wide open-file presence map for the file tree (feature 024). */
  presenceByFile: ReturnType<typeof useProjectPresence>;
  /** Live collaboration binding for the selected file, or null off the collab path. */
  editorCollab: CollabBinding | null;
  /** True when the file is editable text with no collaborative document (read-only, no autosave). */
  collabUnavailable: boolean;
  /** Whether the editor may accept edits given the collaboration mode. */
  editorCanEdit: boolean;
  /** Content to render instead of contentState.content (read-only, while there is no session). */
  editorContentOverride: string | null | undefined;
  /** Collaboration connection state for the editor's status banner, or undefined on the legacy path. */
  editorConnectionState: ConnectionState | undefined;
  /** Why the server turned the editing session away, or null when it did not. */
  editorRefusal: SessionRefusal | null;
  /** True when there is no session and the document has typing the server has not received. */
  editorKeepsTyping: boolean;
  /** True when that typing was refused as coming from an outdated page and is kept for after the reload. */
  editorKeptForReload: boolean;
  /** Set when there is no session and the saved text could not be read either. */
  editorContentError: string | null;
  /** True while neither the synced document nor the saved text is there to be shown. */
  editorPending: boolean;
}

/** The states a session that had synced can fall into; its user's role is checked again afterwards. */
const SESSION_LOST_STATES: ReadonlySet<ConnectionState> = new Set(['reconnecting', 'offline', 'refused']);

/** How long to wait before the saved text is read again after a failed attempt. */
const CONTENT_RETRY_MS = 5000;

/**
 * Collaboration orchestration for the open file: the Yjs binding, mid-session role enforcement
 * the read-only fallback while there is no session, project-wide presence (feature 024), and the
 * editor props derived from the resulting collaboration mode (research D6 / EditorMode).
 */
export function useManagedCollab({
  projectId,
  selectedFile,
  contentState,
  canEdit,
  cursorLine,
  gitProgress = null,
  savedRevision = 0,
}: ManagedCollabOptions): ManagedCollab {
  // Collaboration binding for the selected file. `contentState.collab` is set by useFileSelection
  // on the collab path (a backing collaborative document); otherwise this hook stays inert.
  const currentUser = useCurrentUser();
  const collabInfo = contentState.collab;
  const { doc, awareness, connectionState, refusal, hasSynced } = useCollabDocument({
    projectId,
    yjsStateId: collabInfo?.yjsStateId ?? '',
    enabled: collabInfo != null,
    retrySignal: gitProgress,
    file: collabInfo && selectedFile ? { nodeId: selectedFile.nodeId, name: selectedFile.nodeName, collab: collabInfo } : undefined,
    user: { userId: currentUser.userId, name: currentUser.displayName, avatarKey: currentUser.avatarKey },
  });

  // Feature 024: project-wide open-file presence for the file tree. Joins a lightweight presence
  // room to publish which file this user has open and observe which files others have open.
  const presenceByFile = useProjectPresence({
    projectId,
    enabled: true,
    user: { userId: currentUser.userId, name: currentUser.displayName, avatarKey: currentUser.avatarKey },
    // "Open" means a collaborative document is open in the editor — gate on collabInfo so a selected
    // folder (or a legacy/non-collab file) is never advertised as the viewer's open file.
    openFileNodeId: collabInfo ? (selectedFile?.nodeId ?? null) : null,
    cursorLine,
  });

  // Mid-session role enforcement (edge case "permission change mid-session"): the role
  // is re-checked on reconnect, so a user demoted to viewer flips to read-only without a reload.
  const [liveRole, setLiveRole] = useState<CollabAuthRole | null>(null);
  useEffect(() => {
    setLiveRole(collabInfo?.role ?? null);
  }, [collabInfo?.yjsStateId, collabInfo?.role]);
  const previousConnectionReference = useRef<ConnectionState>(connectionState);
  useEffect(() => {
    const previous = previousConnectionReference.current;
    previousConnectionReference.current = connectionState;
    if (collabInfo && selectedFile && SESSION_LOST_STATES.has(previous) && connectionState === 'synced') {
      getCollabDocumentInfo(projectId, selectedFile.nodeId)
        .then((info) => { if (info) setLiveRole(info.role); })
        .catch(() => { /* keep the current role; the server still rejects observer writes */ });
    }
  }, [connectionState, collabInfo, selectedFile?.nodeId, projectId]);
  const effectiveRole: CollabAuthRole = liveRole ?? collabInfo?.role ?? 'editor';

  const collabBinding: CollabBinding | null =
    collabInfo && doc && awareness
      ? { doc, awareness, connectionState, role: effectiveRole, yjsStateId: collabInfo.yjsStateId, documentId: collabInfo.documentId }
      : null;
  // Not open for editing: the server cannot be reached, or it turned the session away.
  const noSession = collabInfo != null && (connectionState === 'offline' || connectionState === 'refused');
  // The document is empty until it has synced, so it is never shown before that: an editor on it would
  // look like an empty file and take in typing that may have nowhere to go.
  const documentReady = connectionState === 'synced' || connectionState === 'reconnecting' || (noSession && hasSynced);

  // Followed only while there is no session: with one, this changes with every burst of typing.
  const keepsTyping = useUnsentState(noSession ? doc : null) !== null;
  const keptForReload = useKeptForReload(noSession ? doc : null);

  // With no session and no synced document, the file opens read-only with the text the project holds.
  const showsSavedText = noSession && !documentReady;
  const nodeId = selectedFile?.nodeId;
  const [savedText, setSavedText] = useState<string | null>(null);
  const [savedTextFailed, setSavedTextFailed] = useState(false);
  useEffect(() => {
    setSavedText(null);
    setSavedTextFailed(false);
  }, [showsSavedText, nodeId, projectId]);
  useEffect(() => {
    if (!showsSavedText || nodeId === undefined) return;
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const read = (): void => {
      getDocumentContent(projectId, nodeId)
        .then((text) => {
          if (cancelled) return;
          setSavedText(text);
          setSavedTextFailed(false);
        })
        .catch(() => {
          if (cancelled) return;
          setSavedTextFailed(true);
          retryTimer = setTimeout(read, CONTENT_RETRY_MS);
        });
    };
    read();
    return () => {
      cancelled = true;
      clearTimeout(retryTimer);
    };
  }, [showsSavedText, nodeId, projectId, savedRevision]);
  const savedTextMissing = showsSavedText && savedText === null;

  // A text document with no collaborative backing (GET /collab 404) must open read-only — never
  // the legacy editable REST path, whose uncoordinated PUTs let clients overwrite each other.
  const collabUnavailable = contentState.collabUnavailable;

  // Editor props derived from the collaboration mode (research D6 / EditorMode).
  const editorCollab = documentReady ? collabBinding : null;
  const editorCanEdit = noSession || collabUnavailable ? false : canEdit;
  const editorContentOverride = showsSavedText ? savedText : undefined;
  const editorConnectionState = collabInfo ? connectionState : undefined;
  const editorContentError =
    savedTextMissing && savedTextFailed
      ? 'This file cannot be edited right now, and its text could not be loaded either. The page keeps trying.'
      : null;
  const editorPending =
    (collabInfo != null && !showsSavedText && editorCollab === null) || (savedTextMissing && !savedTextFailed);

  return {
    presenceByFile,
    editorCollab,
    collabUnavailable,
    editorCanEdit,
    editorContentOverride,
    editorConnectionState,
    editorRefusal: collabInfo ? refusal : null,
    editorKeepsTyping: keepsTyping,
    editorKeptForReload: keptForReload,
    editorContentError,
    editorPending,
  };
}
