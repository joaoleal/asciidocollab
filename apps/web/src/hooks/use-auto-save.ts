import { useState, useEffect, useRef, useCallback } from 'react';
import {
  AUTOSAVE_DEBOUNCE_MS,
  EXTERNAL_CHANGE_POLL_INTERVAL_MS,
  OFFLINE_QUEUE_KEY_PREFIX,
} from '@/lib/editor-config';
import { ContentNotSavedError, saveDocumentContent, fileContentUrl } from '@/lib/api/file-content';
import { isRefusedDuringGit } from '@/lib/git/refused-during-git';

/**
 * Represents the current document save state in the editor. `held` is a save the server refused because git
 * is working in the project's files: it is tried again until git is done. `conflict` is a save refused
 * because the text changed since the editor loaded it, an agent's edit for instance: the text is kept as a
 * draft and never sent again by itself, so the newer text is never replaced unseen.
 */
export type EditorSaveState = 'saved' | 'saving' | 'unsaved' | 'held' | 'conflict' | 'error';

/** Tells whether the server refused a save because the text changed since the editor loaded it. */
function isTextChanged(error: unknown): boolean {
  return error instanceof ContentNotSavedError && error.code === 'TEXT_CHANGED';
}

/**
 * Tells whether a failed save may still have been made: its answer was lost on the way (the request threw) or
 * was a server error, which can come after the text was taken (`SAVE_OUTCOME_UNKNOWN`, a failure storing what
 * followed, a gateway). Only `SERVICE_UNAVAILABLE` says that nothing was written; a refusal (4xx) wrote nothing.
 */
function mayHaveLanded(error: unknown): boolean {
  if (!(error instanceof ContentNotSavedError)) return true;
  // An answer whose status is not known is taken as a server error.
  return (error.status ?? 500) >= 500 && error.code !== 'SERVICE_UNAVAILABLE';
}

/** Added to a draft's key for the key of the version its text was made against. */
const DRAFT_BASE_SUFFIX = ':base';

/** Added to a draft's key for the key of an earlier text of this editor's that may have been saved unconfirmed. */
const DRAFT_EARLIER_SUFFIX = ':earlier';

/**
 * Keeps text as the file's draft, with what it builds on, so that restoring it later is the save it would have
 * been: the earlier text, when one may have been saved unconfirmed, is confirmed first, and the draft is then
 * saved against the version that answers; a text someone else moved on since refuses it, never is replaced.
 *
 * @param draftKey - The file's draft key.
 * @param text - The text kept.
 * @param base - The version the text was made against, when known.
 * @param earlier - This editor's earlier text that may have been saved over `base` unconfirmed, or null.
 */
function keepDraft(draftKey: string, text: string, base: string | null, earlier: string | null): void {
  localStorage.setItem(draftKey, text);
  if (base === null) localStorage.removeItem(draftKey + DRAFT_BASE_SUFFIX);
  else localStorage.setItem(draftKey + DRAFT_BASE_SUFFIX, base);
  if (earlier === null || earlier === text) localStorage.removeItem(draftKey + DRAFT_EARLIER_SUFFIX);
  else localStorage.setItem(draftKey + DRAFT_EARLIER_SUFFIX, earlier);
}

/** Lets go of the file's draft and what it builds on. */
function dropDraft(draftKey: string): void {
  localStorage.removeItem(draftKey);
  localStorage.removeItem(draftKey + DRAFT_BASE_SUFFIX);
  localStorage.removeItem(draftKey + DRAFT_EARLIER_SUFFIX);
}

/** A draft offered when the file was opened, and what its text builds on, if known. */
interface RecoveredDraft {
  text: string;
  base: string | null;
  earlier: string | null;
}

/** How one save in the queue ended: saved, refused because someone else changed the text, or failed otherwise. */
type SaveOutcome =
  | { kind: 'saved'; etag: string | null }
  | { kind: 'changed' }
  | { kind: 'failed'; error: unknown };

interface UseAutoSaveOptions {
  projectId: string;
  fileNodeId: string;
  /**
   * Seed the ETag from the initial GET /content response so external-change
   *  polling works from first load, without requiring a save first.
   */
  initialEtag?: string;
  /**
   * The version of the text the editor loaded (the `Text-Version` of `GET /content`). Every save is made
   * against it, then against the version the last save answered, so a text changed meanwhile is refused
   * rather than replaced.
   */
  initialTextVersion?: string | null;
  /**
   * The text the editor loaded. A draft that holds it is let go when the file is opened, never offered: a save
   * sent as the page closed may have landed with nobody left to hear it.
   */
  initialContent?: string;
  /**
   * When false, the hook is fully inert: no PUT saves, no ETag polling, no
   * localStorage drafts, no `beforeunload`/unmount keepalive. Used on the collab
   * path where the collaboration server owns persistence; `save()` is a
   * no-op. Defaults to true (legacy REST path).
   */
  enabled?: boolean;
  onExternalChange?: () => void;
  onDraftRecovered?: (content: string) => void;
}

/** Return value of the useAutoSave hook. */
interface UseAutoSaveResult {
  saveState: EditorSaveState;
  save: (content: string) => void;
  /**
   * Makes the next save, which carries the offered draft, against the version the draft was made against, so
   * a text that moved on since (an agent's edit) is refused rather than replaced.
   */
  restoreDraft: () => void;
  /** Lets go of the offered draft, unless a newer one replaced it since. */
  discardDraft: () => void;
}


/** Debounces document saves, tracks save state, handles offline queuing and draft recovery. */
export function useAutoSave({
  projectId,
  fileNodeId,
  initialEtag,
  initialTextVersion,
  enabled = true,
  onExternalChange,
  onDraftRecovered,
  initialContent,
}: UseAutoSaveOptions): UseAutoSaveResult {
  const [saveState, setSaveState] = useState<EditorSaveState>('saved');
  const pendingContent = useRef<string | null>(null);
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const storedEtag = useRef<string | null>(initialEtag ?? null);
  // The version of the text the next save is made against.
  const baseVersion = useRef<string | null>(initialTextVersion ?? null);
  // This editor's text whose save is under way, or was answered with a lost answer: it may have moved the text
  // from `baseVersion`, so it is confirmed (sent again; the server takes a text it holds) before anything newer.
  const unconfirmed = useRef<string | null>(null);
  // Every save waits for the one before it, so each is made against the version the one before answered.
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  // How many saves are queued or under way.
  const queued = useRef(0);
  // The text the editor loaded, read when a draft is found.
  const loadedText = useRef(initialContent);
  loadedText.current = initialContent;
  // The draft offered when the file was opened, until it is restored or discarded.
  const recoveredDraft = useRef<RecoveredDraft | null>(null);

  const draftKey = OFFLINE_QUEUE_KEY_PREFIX + fileNodeId;
  const url = fileContentUrl(projectId, fileNodeId);

  /**
   * Sends one text once, against the version the last answer named. While it is under way the text is the
   * unconfirmed one; an answer settles that, a lost answer leaves it unconfirmed.
   */
  const sendOnce = useCallback(async (text: string, keepalive: boolean): Promise<SaveOutcome> => {
    const base = baseVersion.current;
    const before = unconfirmed.current;
    // A save naming no version replaces the text whatever it holds, so nothing newer needs it confirmed first.
    if (base !== null) unconfirmed.current = text;
    try {
      const { etag, version } = await saveDocumentContent(projectId, fileNodeId, text, base, { keepalive });
      if (version !== undefined) baseVersion.current = version;
      unconfirmed.current = null;
      return { kind: 'saved', etag };
    } catch (error) {
      // Someone else's text is there: this one is not, whatever became of an earlier try of it.
      if (isTextChanged(error)) unconfirmed.current = null;
      // A refusal wrote nothing this time; an earlier try of the same text stays as unconfirmed as it was.
      else if (!mayHaveLanded(error)) unconfirmed.current = before;
      return isTextChanged(error) ? { kind: 'changed' } : { kind: 'failed', error };
    }
  }, [projectId, fileNodeId]);

  /**
   * Saves a text in its turn, confirming first an earlier one that may have moved the text unconfirmed;
   * `stillWanted`, asked when its turn comes, can call it off.
   */
  const saveInOrder = useCallback((content: string, keepalive: boolean, stillWanted: () => boolean = () => true): Promise<SaveOutcome> => {
    const run = async (): Promise<SaveOutcome> => {
      // A save ahead of it in the queue may have saved this very text already.
      if (!stillWanted()) return { kind: 'saved', etag: null };
      const earlier = unconfirmed.current;
      if (earlier !== null && earlier !== content) {
        const confirmed = await sendOnce(earlier, keepalive);
        if (confirmed.kind !== 'saved') return confirmed;
      }
      return sendOnce(content, keepalive);
    };
    // Idle, the save goes out at once (a page that is closing has no later); otherwise after the one before.
    const turn = queued.current === 0 ? run() : queue.current.then(run);
    queued.current += 1;
    const done = turn.finally(() => {
      queued.current -= 1;
    });
    queue.current = done;
    return done;
  }, [sendOnce]);

  const performSave = useCallback(async (content: string): Promise<void> => {
    setSaveState('saving');
    const outcome = await saveInOrder(content, false);
    // Text typed while this save was under way is still waiting for its own.
    const typedMeanwhile = pendingContent.current !== null && pendingContent.current !== content;
    if (outcome.kind === 'saved') {
      if (outcome.etag) storedEtag.current = outcome.etag;
      if (!typedMeanwhile) {
        pendingContent.current = null;
        dropDraft(draftKey);
      }
      setSaveState(typedMeanwhile ? 'unsaved' : 'saved');
      return;
    }
    if (!typedMeanwhile) keepDraft(draftKey, content, baseVersion.current, unconfirmed.current);
    if (outcome.kind === 'changed') {
      // Someone else changed it: sending it again would be refused again, or replace a text the person has not seen.
      setSaveState('conflict');
      onExternalChange?.();
      return;
    }
    setSaveState(isRefusedDuringGit(outcome.error) ? 'held' : 'error');
    scheduleRetry();
  }, [saveInOrder, draftKey, onExternalChange]);

  /**
   * Sends the text not yet saved as the editor goes away, in its turn and with `keepalive`. It is kept as a
   * draft with what it builds on first, and let go only if a save of it is answered as saved.
   */
  const flush = useCallback(() => {
    const content = pendingContent.current;
    if (content === null) return;
    keepDraft(draftKey, content, baseVersion.current, unconfirmed.current);
    // Its draft is let go once a save ahead of it saved this text, which then needs no sending.
    void saveInOrder(content, true, () => localStorage.getItem(draftKey) === content).then((outcome) => {
      if (outcome.kind === 'saved') {
        if (localStorage.getItem(draftKey) === content) dropDraft(draftKey);
        if (pendingContent.current === content) pendingContent.current = null;
      } else if (localStorage.getItem(draftKey) === content) {
        keepDraft(draftKey, content, baseVersion.current, unconfirmed.current);
      }
    });
  }, [draftKey, saveInOrder]);

  function scheduleRetry() {
    if (retryTimer.current) clearTimeout(retryTimer.current);
    // The latest text goes, never one a newer save has replaced since.
    retryTimer.current = setTimeout(() => {
      const latest = pendingContent.current;
      if (latest !== null) void performSave(latest);
    }, 5000);
  }

  const save = useCallback((content: string) => {
    // Collab path: the collaboration server owns persistence — never PUT.
    if (!enabled) return;
    if (!navigator.onLine) {
      // A save under way that lands meanwhile leaves this draft alone: it was typed after.
      pendingContent.current = content;
      setSaveState('unsaved');
      keepDraft(draftKey, content, baseVersion.current, unconfirmed.current);
      return;
    }
    pendingContent.current = content;
    setSaveState('unsaved');
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    // Cancel any pending retry so a new debounce-triggered save is the only in-flight PUT.
    if (retryTimer.current) { clearTimeout(retryTimer.current); retryTimer.current = null; }
    debounceTimer.current = setTimeout(() => {
      void performSave(content);
    }, AUTOSAVE_DEBOUNCE_MS);
  }, [enabled, draftKey, performSave]);

  // beforeunload: dispatch keepalive fetch if unsaved
  useEffect(() => {
    if (!enabled) return;
    function handleBeforeUnload() {
      // The page is usually gone before this save is answered, and it waits for any save before it.
      flush();
    }

    if (saveState !== 'saved') {
      globalThis.addEventListener('beforeunload', handleBeforeUnload);
      return () => globalThis.removeEventListener('beforeunload', handleBeforeUnload);
    }
  }, [enabled, saveState, flush]);

  // Online/offline listeners
  useEffect(() => {
    if (!enabled) return;
    function handleOnline() {
      // Only what was typed in this visit goes out by itself. A draft from an earlier one may be older
      // than the saved text, so it waits until the author has accepted it.
      const unsent = pendingContent.current;
      if (unsent !== null && localStorage.getItem(draftKey) !== null) {
        // Cancel any pending retry — it would carry stale content and fire a redundant
        // PUT 5 s later even after the online-triggered save already succeeds.
        if (retryTimer.current) { clearTimeout(retryTimer.current); retryTimer.current = null; }
        // Do NOT remove the draft here — let performSave's success path remove it
        // (line: localStorage.removeItem(draftKey) in the try block). Removing it
        // before the save completes creates a window where a hard-kill loses the content.
        void performSave(unsent);
      }
    }

    globalThis.addEventListener('online', handleOnline);
    return () => globalThis.removeEventListener('online', handleOnline);
  }, [enabled, draftKey, performSave]);

  // External change polling
  useEffect(() => {
    if (!enabled || !onExternalChange) return;
    pollTimer.current = setInterval(async () => {
      if (!storedEtag.current) return;
      // Skip polling while any save is in-flight: the server ETag will change as a result
      // of our own PUT, and a concurrent HEAD would spuriously call onExternalChange.
      if (queued.current > 0) return;
      try {
        const response = await fetch(url, {
          method: 'HEAD',
          headers: { 'If-None-Match': storedEtag.current },
          credentials: 'include',
        });
        if (response.ok && response.status === 200) {
          const newEtag = response.headers.get('ETag');
          if (newEtag && newEtag !== storedEtag.current) {
            storedEtag.current = newEtag;
            onExternalChange();
          }
        }
      } catch {
        // Polling errors are non-fatal
      }
    }, EXTERNAL_CHANGE_POLL_INTERVAL_MS);
    return () => { if (pollTimer.current) clearInterval(pollTimer.current); };
  }, [enabled, url, onExternalChange]);

  // Draft recovery: runs on mount and whenever the target file changes.
  useEffect(() => {
    if (!enabled) return;
    const draft = localStorage.getItem(draftKey);
    if (draft === null) return;
    if (draft === loadedText.current) {
      dropDraft(draftKey);
      return;
    }
    recoveredDraft.current = {
      text: draft,
      base: localStorage.getItem(draftKey + DRAFT_BASE_SUFFIX),
      earlier: localStorage.getItem(draftKey + DRAFT_EARLIER_SUFFIX),
    };
    if (draft && onDraftRecovered) {
      onDraftRecovered(draft);
    }
  }, [enabled, draftKey]); // onDraftRecovered intentionally omitted: it is stable (useCallback) at call sites

  // Cancel debounce and retry timers when the target file (url) changes so
  // stale timers cannot fire against a stale URL after a file switch.
  // (pollTimer is handled by the polling effect's own cleanup when url changes.)
  useEffect(() => {
    return () => {
      if (debounceTimer.current) clearTimeout(debounceTimer.current);
      if (retryTimer.current) clearTimeout(retryTimer.current);
    };
  }, [url]);

  // The flush as of the last render, for the unmount cleanup, which runs once.
  const flushOnUnmount = useRef(flush);
  flushOnUnmount.current = flush;

  // Cleanup all timers on unmount and FLUSH any unsaved content. In-app (SPA) navigation does
  // not fire `beforeunload`, so without this an edit made within the autosave debounce window is
  // silently lost when the user leaves the page (or switches files — the editor is keyed by node
  // id, so a switch unmounts this instance) before the debounce fires. The keepalive PUT is sent
  // immediately and outlives the unmount. `url` is stable for the lifetime of this editor instance.
  useEffect(() => {
    return () => {
      if (debounceTimer.current) clearTimeout(debounceTimer.current);
      if (retryTimer.current) clearTimeout(retryTimer.current);
      if (pollTimer.current) clearInterval(pollTimer.current);
      // The text waits as a draft until a save of it is answered, which the editor offers when the file opens again.
      flushOnUnmount.current();
      pendingContent.current = null;
    };
  }, []); // url is stable for this editor instance; flush must run exactly once, on unmount

  const restoreDraft = useCallback(() => {
    const recovered = recoveredDraft.current;
    recoveredDraft.current = null;
    // A draft from before the version was kept with it is saved against the loaded text, as it always was.
    if (!recovered?.base) return;
    baseVersion.current = recovered.base;
    unconfirmed.current = recovered.earlier;
  }, []);

  const discardDraft = useCallback(() => {
    const recovered = recoveredDraft.current;
    recoveredDraft.current = null;
    // A save that failed since then has replaced the stored draft with newer text, which must stay.
    if (recovered !== null && localStorage.getItem(draftKey) === recovered.text) dropDraft(draftKey);
  }, [draftKey]);

  return { saveState, save, restoreDraft, discardDraft };
}
