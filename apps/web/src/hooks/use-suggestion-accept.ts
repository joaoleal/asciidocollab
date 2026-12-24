'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DECIDED_SUGGESTIONS_MAX,
  UNDO_ACCEPT_BODY_MAX_BYTES,
  type AcceptSuggestionsResultDto,
  type SuggestionDto,
  type UndoAcceptSuggestionsInput,
} from '@asciidocollab/shared';
import { suggestionsApi } from '@/lib/api/suggestions';
import { ApiError } from '@/lib/api/transport';

/** How long the accept notice offers Undo, in ms. */
export const UNDO_OFFER_MS = 20_000;

/** How long to wait when the server refuses for now without saying for how long, in seconds. */
const RETRY_AFTER_DEFAULT_S = 60;

/** A suggestion as the person deciding saw it. */
export type SeenSuggestion = Pick<SuggestionDto, 'id' | 'updatedAt'>;

/** What the last decision did, for the notice. */
export type DecisionNotice =
  | { kind: 'accepted'; applied: number; outdated: number; skipped: number; unreached: number; error: string | null }
  | { kind: 'rejected'; rejected: number; skipped: number; error: string | null }
  | { kind: 'undoing'; undone: number; total: number; error: null }
  | { kind: 'undone'; undone: number; left: number; error: string | null };

/** What a person can do with suggestions, and what came of it. */
export interface SuggestionDecisions {
  /** The project whose suggestions are decided, for the addresses their images are served at. */
  projectId: string;
  /**
   * Accepts exactly these versions.
   *
   * @param items - The suggestions as shown.
   */
  accept: (items: readonly SeenSuggestion[]) => Promise<void>;
  /**
   * Rejects exactly these versions.
   *
   * @param items - The suggestions as shown.
   * @param reason - Why, for the agent; empty for no reason.
   */
  reject: (items: readonly SeenSuggestion[], reason?: string) => Promise<void>;
  /** Takes the last accept back; does nothing once the offer is over. */
  undo: () => Promise<void>;
  /** Whether Undo is still offered. */
  canUndo: boolean;
  /** Whether a decision is on its way; another one waits for it. */
  busy: boolean;
  /** What the last decision did, or null once it is dismissed or over. */
  notice: DecisionNotice | null;
  /** Closes the notice, and with it the offer to undo. */
  dismiss: () => void;
  /** The text now at the place of each suggestion an accept found outdated; null when nobody knows. */
  currentTexts: ReadonlyMap<string, string | null>;
}

type UndoChange = UndoAcceptSuggestionsInput['changes'][number];

function inBatches<T>(items: readonly T[]): T[][] {
  const batches: T[][] = [];
  for (let start = 0; start < items.length; start += DECIDED_SUGGESTIONS_MAX) batches.push(items.slice(start, start + DECIDED_SUGGESTIONS_MAX));
  return batches;
}

/** Counts the bytes a value takes in a request body: JSON escapes some characters, and UTF-8 needs several bytes for others. */
function bodyBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

/**
 * Splits an undo into requests the server takes, by number of changes and by the bytes their texts need.
 *
 * @param changes - The accepted changes, in order.
 * @returns The batches, in order.
 */
function inUndoBatches(changes: readonly UndoChange[]): UndoChange[][] {
  const envelope = bodyBytes({ changes: [] });
  const batches: UndoChange[][] = [];
  let taken = 0;
  for (const change of changes) {
    const size = bodyBytes(change);
    const batch = batches.at(-1);
    if (batch !== undefined && batch.length < DECIDED_SUGGESTIONS_MAX && taken + ','.length + size <= UNDO_ACCEPT_BODY_MAX_BYTES) {
      batch.push(change);
      taken += ','.length + size;
    } else {
      batches.push([change]);
      taken = envelope + size;
    }
  }
  return batches;
}

/**
 * Sends a decision in requests the server takes, one after the other, and stops at the first that fails.
 *
 * @param batches - What was decided on, a request's worth each.
 * @param send - Sends one batch.
 * @returns The answers so far, and what went wrong, if anything did.
 */
async function sendBatches<T, R>(batches: readonly T[][], send: (batch: T[]) => Promise<R>): Promise<{ answers: R[]; error: string | null }> {
  const answers: R[] = [];
  try {
    for (const batch of batches) answers.push(await send(batch));
    return { answers, error: null };
  } catch (error) {
    return { answers, error: error instanceof Error && error.message !== '' ? error.message : 'The request failed.' };
  }
}

/**
 * Waits, but no longer than the person stays.
 *
 * @param ms - How long.
 * @param signal - Aborts when the person leaves.
 * @returns Once the time is over or the person has left.
 */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}

function sum(counts: readonly number[]): number {
  return counts.reduce((total, count) => total + count, 0);
}

function changesToUndo(answers: readonly AcceptSuggestionsResultDto[]): UndoChange[] {
  return answers.flatMap(({ accepted }) =>
    accepted.map(({ fileId, range, text, replaced }) => ({ fileId, range, expected: text, replacement: replaced })),
  );
}

/**
 * Accepts, rejects and undoes suggestions of one project. What Undo needs is kept in memory only, and
 * only while the notice offers it.
 *
 * @param projectId - Whose suggestions are decided.
 * @param onDecided - Runs after each decision, to read what is left.
 * @returns The actions and what the last one did.
 */
export function useSuggestionAccept(projectId: string, onDecided?: () => void): SuggestionDecisions {
  const [notice, setNotice] = useState<DecisionNotice | null>(null);
  const [canUndo, setCanUndo] = useState(false);
  const [busy, setBusy] = useState(false);
  const [currentTexts, setCurrentTexts] = useState<ReadonlyMap<string, string | null>>(new Map());
  const undoable = useRef<UndoChange[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const deciding = useRef(false);
  const onDecidedReference = useRef(onDecided);
  useEffect(() => {
    onDecidedReference.current = onDecided;
  }, [onDecided]);

  const endOffer = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    undoable.current = [];
    setCanUndo(false);
  }, []);
  const leaving = useRef(new AbortController());
  useEffect(() => {
    const controller = new AbortController();
    leaving.current = controller;
    return () => {
      controller.abort();
      if (timer.current !== null) clearTimeout(timer.current);
      undoable.current = [];
    };
  }, []);

  // Leaving the page would end an undo half done, so the browser asks first.
  const undoing = notice?.kind === 'undoing';
  useEffect(() => {
    if (!undoing) return;
    const askFirst = (event: BeforeUnloadEvent) => event.preventDefault();
    globalThis.addEventListener('beforeunload', askFirst);
    return () => globalThis.removeEventListener('beforeunload', askFirst);
  }, [undoing]);

  const dismiss = useCallback(() => {
    endOffer();
    setNotice(null);
  }, [endOffer]);

  /** Runs one decision at a time; a second press while one is on its way is not a second decision. */
  const decide = useCallback(async (run: () => Promise<void>) => {
    if (deciding.current) return;
    deciding.current = true;
    setBusy(true);
    try {
      await run();
    } finally {
      deciding.current = false;
      setBusy(false);
      onDecidedReference.current?.();
    }
  }, []);

  /** Shows a notice, for as long as Undo is offered when it has nothing the person has to read. */
  const announce = useCallback(
    (next: Exclude<DecisionNotice, { kind: 'undoing' }>, changes: UndoChange[]) => {
      endOffer();
      undoable.current = changes;
      setCanUndo(changes.length > 0);
      setNotice(next);
      const complete = next.error === null && (next.kind === 'undone' ? next.left : next.skipped) === 0 && (next.kind !== 'accepted' || next.outdated + next.unreached === 0);
      timer.current = setTimeout(() => {
        endOffer();
        if (complete) setNotice(null);
      }, UNDO_OFFER_MS);
    },
    [endOffer],
  );

  const accept = useCallback(
    (items: readonly SeenSuggestion[]) =>
      decide(async () => {
        const seen = items.map(({ id, updatedAt }) => ({ id, updatedAt }));
        const { answers, error } = await sendBatches(inBatches(seen), (batch) => suggestionsApi.accept(projectId, { items: batch }));
        const outdated = answers.flatMap((answer) => answer.outdated);
        if (outdated.length > 0) {
          setCurrentTexts((known) => new Map([...known, ...outdated.map(({ id, current }): [string, string | null] => [id, current])]));
        }
        const applied = sum(answers.map(({ accepted, acceptedFiles }) => accepted.length + acceptedFiles.length));
        const left = answers.flatMap((answer) => answer.skipped);
        const unreached = left.filter(({ reason }) => reason === 'unavailable').length;
        announce({ kind: 'accepted', applied, outdated: outdated.length, skipped: left.length - unreached, unreached, error }, changesToUndo(answers));
      }),
    [announce, decide, projectId],
  );

  const reject = useCallback(
    (items: readonly SeenSuggestion[], reason = '') =>
      decide(async () => {
        const seen = items.map(({ id, updatedAt }) => ({ id, updatedAt }));
        const why = reason.trim() === '' ? {} : { reason: reason.trim() };
        const { answers, error } = await sendBatches(inBatches(seen), (batch) => suggestionsApi.reject(projectId, { items: batch, ...why }));
        const rejected = sum(answers.map((answer) => answer.rejected.length));
        announce({ kind: 'rejected', rejected, skipped: sum(answers.map((answer) => answer.skipped.length)), error }, []);
      }),
    [announce, decide, projectId],
  );

  const undo = useCallback(
    () =>
      decide(async () => {
        const changes = undoable.current;
        if (changes.length === 0) return;
        endOffer();
        setNotice({ kind: 'undoing', undone: 0, total: changes.length, error: null });
        // The last ones go first, as the server does within a request, so neighbouring changes come apart in order.
        const batches = inUndoBatches(changes).toReversed();
        const { signal } = leaving.current;
        let done = 0;
        // Too many requests is not a failure: the rest goes on when the server says, so nothing stays half undone.
        const undoBatch = async (batch: UndoChange[]) => {
          for (;;) {
            try {
              const result = await suggestionsApi.undoAccept(projectId, { changes: batch });
              done += result.undone;
              return result;
            } catch (error_) {
              if (!(error_ instanceof ApiError) || error_.status !== 429 || signal.aborted) throw error_;
              setNotice({ kind: 'undoing', undone: done, total: changes.length, error: null });
              await pause((error_.retryAfter ?? RETRY_AFTER_DEFAULT_S) * 1000, signal);
              if (signal.aborted) throw error_;
            }
          }
        };
        const { answers, error } = await sendBatches(batches, undoBatch);
        if (signal.aborted) return;
        // What got no answer can be undone again: the server leaves alone whatever is no longer as it was accepted.
        const unanswered = batches.slice(answers.length).toReversed().flat();
        announce({ kind: 'undone', undone: sum(answers.map(({ undone }) => undone)), left: sum(answers.map(({ left }) => left.length)), error }, unanswered);
      }),
    [announce, decide, endOffer, projectId],
  );

  return { projectId, accept, reject, undo, canUndo, busy, notice, dismiss, currentTexts };
}
