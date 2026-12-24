'use client';

/**
 * What the discard dialog lets the user decide on: one complete list of changes, frozen the moment it
 * is shown. The list comes from the server, which lands recent edits before answering, so there is no
 * list at all until everything pending is in it. Whenever the project changes afterwards the list is
 * checked again in the background; if it no longer matches, it is NOT replaced under the user's eyes
 * — the review turns `outdated` and stays so until the user asks for the new list.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { DiscardPreviewDto } from '@asciidocollab/shared';
import { useFileTreeEvents } from '@/hooks/use-file-tree-events';
import { previewDiscard, type RestoreTarget } from '@/lib/api/git';
import { ApiError } from '@/lib/api/transport';

/** How long to wait before asking again while the server is still writing recent changes. */
export const DISCARD_RETRY_MS = 1000;

/**
 * Where the review stands. Only `current` means the list on screen is everything there is:
 * `checking` (no list yet), `waiting` (no list yet, recent changes are still being written),
 * `rechecking` (something changed; the list is being verified), `outdated` (the list no longer
 * matches) and `failed` (it could not be read).
 */
export type DiscardReviewState = 'checking' | 'waiting' | 'current' | 'rechecking' | 'outdated' | 'failed';

/** The list under review and the ways to renew it. */
export interface DiscardReview {
  /** See {@link DiscardReviewState}. */
  state: DiscardReviewState;
  /** The list on screen, unchanged until {@link showLatest} is called; null before the first one. */
  preview: DiscardPreviewDto | null;
  /** What the last read was refused with, while `failed`. */
  failure: unknown;
  /** Replaces the list on screen with the latest one, reading it first when it is not here yet. */
  showLatest: () => void;
  /** Verifies the list on screen, for when the server says it is out of date. */
  recheck: () => void;
}

/** Everything that changes together when a read starts or settles. */
interface ReviewSnapshot {
  state: DiscardReviewState;
  preview: DiscardPreviewDto | null;
  latest: DiscardPreviewDto | null;
  failure: unknown;
}

const START: ReviewSnapshot = { state: 'checking', preview: null, latest: null, failure: null };

/** Takes a freshly read list in: shown if there is none yet, otherwise only compared with the one shown. */
function settle(current: ReviewSnapshot, read: DiscardPreviewDto): ReviewSnapshot {
  if (current.preview === null) return { state: 'current', preview: read, latest: null, failure: null };
  const same = current.preview.fingerprint === read.fingerprint;
  return { state: same ? 'current' : 'outdated', preview: current.preview, latest: same ? null : read, failure: null };
}

/** Marks the list on screen as unverified. An already outdated one stays so; the newer list is dropped. */
function unverified(current: ReviewSnapshot): ReviewSnapshot {
  if (current.preview === null) return current.state === 'failed' ? START : current;
  return { ...current, state: current.state === 'outdated' ? 'outdated' : 'rechecking', latest: null, failure: null };
}

/**
 * Reads, freezes and keeps verifying the changes a discard would throw away. Mount it only while the
 * dialog is open: every opening starts with a fresh read.
 *
 * @param projectId - The project whose changes are at stake.
 * @param restore - The single-file restore being confirmed, if it is not a discard.
 * @returns The list on screen, whether it may still be acted on, and the ways to renew it.
 */
export function useDiscardReview(projectId: string, restore?: RestoreTarget): DiscardReview {
  const [snapshot, setSnapshot] = useState<ReviewSnapshot>(START);
  const path = restore?.path;
  const commit = restore?.commit;
  // One read at a time: a change during a read asks for another one after it, so a colleague typing
  // without pause can neither starve the dialog nor flood the server.
  const reading = useRef(false);
  const readAgain = useRef(false);
  const retry = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(false);

  const read = useCallback(() => {
    if (!mounted.current) return;
    if (reading.current) {
      readAgain.current = true;
      return;
    }
    reading.current = true;
    readAgain.current = false;
    if (retry.current !== null) clearTimeout(retry.current);
    retry.current = null;
    previewDiscard(projectId, path === undefined || commit === undefined ? undefined : { path, commit })
      .then((result) => {
        if (!mounted.current) return;
        // Something changed after this read started: its list is shown, but not yet to be acted on.
        const changedSince = readAgain.current;
        setSnapshot((current) => (changedSince ? unverified(settle(current, result)) : settle(current, result)));
      })
      .catch((error: unknown) => {
        if (!mounted.current) return;
        if (error instanceof ApiError && error.code === 'changes_not_settled') {
          setSnapshot((current) => (current.preview === null ? { ...START, state: 'waiting' } : unverified(current)));
          retry.current = setTimeout(read, DISCARD_RETRY_MS);
          return;
        }
        setSnapshot((current) => ({ ...current, state: 'failed', latest: null, failure: error }));
      })
      .finally(() => {
        reading.current = false;
        if (readAgain.current) read();
      });
  }, [projectId, path, commit]);

  const recheck = useCallback(() => {
    setSnapshot(unverified);
    read();
  }, [read]);

  useEffect(() => {
    mounted.current = true;
    setSnapshot(START);
    read();
    return () => {
      mounted.current = false;
      if (retry.current !== null) clearTimeout(retry.current);
    };
  }, [read]);

  useFileTreeEvents(projectId, {
    onContentChanged: recheck,
    onFileTreeEvent: recheck,
    onTreeChanged: recheck,
    onAgentFileChanged: recheck,
    onGitStateChanged: recheck,
    // Events sent while the stream was down are gone for good, so a reconnection counts as a change.
    onConnected: recheck,
  });

  const showLatest = useCallback(() => {
    setSnapshot((current) =>
      current.latest === null ? START : { state: 'current', preview: current.latest, latest: null, failure: null },
    );
    if (snapshot.latest === null) read();
  }, [snapshot.latest, read]);

  return { state: snapshot.state, preview: snapshot.preview, failure: snapshot.failure, showLatest, recheck };
}
