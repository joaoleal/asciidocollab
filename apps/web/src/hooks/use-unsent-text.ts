'use client';

import { useCallback, useSyncExternalStore } from 'react';
import type * as Y from 'yjs';
import {
  getHeldTexts,
  hasUnsentText,
  subscribeToSessions,
  unsentStateOf,
  type HeldText,
  type UnsentState,
} from '@/lib/collab/document-sessions';

const getNoHeldTexts = () => null;
const isNothingUnsent = () => false;

/**
 * Follows whether the server has everything typed in a document. Use it as deep in the tree as possible:
 * it changes twice for every burst of typing.
 *
 * @param sharedDocument - The document of an open editor, or null when there is none to follow.
 * @returns Null when there is nothing the server does not have.
 */
export function useUnsentState(sharedDocument: Y.Doc | null | undefined): UnsentState | null {
  const getState = useCallback(() => unsentStateOf(sharedDocument), [sharedDocument]);
  return useSyncExternalStore(subscribeToSessions, getState, getNoHeldTexts);
}

/**
 * Follows the texts that no open editor shows and that the server does not have.
 *
 * @returns One entry per file, or null while the page is being rendered on the server.
 */
export function useHeldTexts(): readonly HeldText[] | null {
  return useSyncExternalStore(subscribeToSessions, getHeldTexts, getNoHeldTexts);
}

/**
 * Follows whether leaving the page would lose text.
 *
 * @returns True while any file has text the server has not acknowledged.
 */
export function useHasUnsentText(): boolean {
  return useSyncExternalStore(subscribeToSessions, hasUnsentText, isNothingUnsent);
}
