'use client';

import { useCallback, useSyncExternalStore } from 'react';
import type * as Y from 'yjs';
import {
  getHeldTexts,
  hasUnsentText,
  isKeptForReload,
  offeredOutdatedPageText,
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

/**
 * Follows whether the text a page refused as outdated could not deliver is kept for after the reload.
 *
 * @param sharedDocument - The document of an open editor, or null when there is none to follow.
 * @returns True once it is kept in the browser.
 */
export function useKeptForReload(sharedDocument: Y.Doc | null | undefined): boolean {
  const getState = useCallback(() => isKeptForReload(sharedDocument), [sharedDocument]);
  return useSyncExternalStore(subscribeToSessions, getState, isNothingUnsent);
}

/**
 * Follows the text an earlier, outdated page could not deliver for a document, so that the editor can
 * offer it to its author.
 *
 * @param sharedDocument - The document of an open editor, or null when there is none.
 * @returns The text, or null when there is nothing to offer.
 */
export function useOfferedOutdatedPageText(sharedDocument: Y.Doc | null | undefined): string | null {
  const getText = useCallback(() => offeredOutdatedPageText(sharedDocument), [sharedDocument]);
  return useSyncExternalStore(subscribeToSessions, getText, getNoHeldTexts);
}
