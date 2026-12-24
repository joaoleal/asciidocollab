'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type * as Y from 'yjs';
import type { Awareness } from 'y-protocols/awareness';
import { buildAwarenessUser, type AwarenessUserIdentity } from '@/lib/collab/awareness-user';
import {
  NO_SESSION_VIEW,
  type CollabProvider,
  type ConnectionState,
  type CreateCollabProvider,
  type DocumentSession,
  type SessionFile,
  type SessionRefusal,
} from '@/lib/collab/document-session';
import { acquireSession, releaseSession, subscribeToSessions } from '@/lib/collab/document-sessions';

export type { CollabProvider, ConnectionState, CreateCollabProvider, SessionRefusal } from '@/lib/collab/document-session';

/** Inputs to {@link useCollabDocument}. */
export interface UseCollabDocumentOptions {
  /** Project id; combined with the Yjs state id to form the room name. */
  projectId: string;
  /** Yjs state id of the document to join. */
  yjsStateId: string;
  /** Only connect on the collab path; `false` keeps the hook inert (legacy/asset). */
  enabled: boolean;
  /** Local user identity published over awareness for presence; omitted = no presence. */
  user?: AwarenessUserIdentity;
  /** A refused session is asked for again at once whenever this changes, such as when git moves on. */
  retrySignal?: string | null;
  /** The file being edited, so that its unsent text can be named, and the file opened again without a server. */
  file?: SessionFile;
  /** Overrides the provider factory in tests. */
  createProvider?: CreateCollabProvider;
}

/** Output of {@link useCollabDocument}. */
export interface UseCollabDocumentResult {
  /** The shared Y.Doc, or null when disabled/not yet created. */
  doc: Y.Doc | null;
  /** The active provider, or null when disabled. */
  provider: CollabProvider | null;
  /** The provider's awareness instance, or null when disabled. */
  awareness: Awareness | null;
  /** Current connection lifecycle state. */
  connectionState: ConnectionState;
  /** Why the session was turned away, while `connectionState` is `refused`; otherwise null. */
  refusal: SessionRefusal | null;
  /**
   * The project of a session that ended because its project was deleted; otherwise null. After a change of
   * project the old session is still here for one render, so this is not always the project asked for.
   */
  deletedProjectId: string | null;
  /** Whether `doc` has held the file's text since it was opened; before that it is an empty document. */
  hasSynced: boolean;
}

/**
 * Opens the session of a single collaborative document, keyed on (projectId, yjsStateId), and shows its
 * state. The browser sends the sign-in cookie with the WebSocket handshake by itself, so no token is needed.
 *
 * Unmounting or switching files closes the session, except while the server has not acknowledged
 * everything typed in it: then it goes on in the background, and opening the file again returns to it.
 */
export function useCollabDocument(options: UseCollabDocumentOptions): UseCollabDocumentResult {
  const { projectId, yjsStateId, enabled, user, retrySignal = null } = options;

  // The room (projectId/yjsStateId) is the only reason to open another session; the rest is read when one is.
  const optionsReference = useRef(options);
  optionsReference.current = options;

  const [session, setSession] = useState<DocumentSession | null>(null);

  useEffect(() => {
    if (!enabled) {
      setSession(null);
      return;
    }
    const { file, createProvider, user: openedBy } = optionsReference.current;
    const acquired = acquireSession({ projectId, yjsStateId, userId: openedBy?.userId, file, createProvider });
    setSession(acquired);
    return () => releaseSession(acquired);
  }, [enabled, projectId, yjsStateId]);

  const getView = useCallback(() => session?.view ?? NO_SESSION_VIEW, [session]);
  const view = useSyncExternalStore(subscribeToSessions, getView, getView);
  const awareness = session?.provider.awareness ?? null;

  useEffect(() => {
    session?.askNow();
  }, [retrySignal]);

  // Publish the local user's presence identity, and keep it in step with the user's profile. Cursor and
  // selection are managed by y-codemirror; this is the application-supplied `user` field.
  useEffect(() => {
    if (!user) return;
    awareness?.setLocalStateField('user', buildAwarenessUser(user));
  }, [awareness, user?.userId, user?.name, user?.avatarKey]);

  const deletedProjectId = session && view.refusal === 'project-deleted' ? session.options.projectId : null;

  return { doc: session?.doc ?? null, deletedProjectId, provider: session?.provider ?? null, awareness, ...view };
}
