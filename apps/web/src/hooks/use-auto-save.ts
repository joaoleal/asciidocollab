import { useState, useEffect, useRef, useCallback } from 'react';
import {
  AUTOSAVE_DEBOUNCE_MS,
  EXTERNAL_CHANGE_POLL_INTERVAL_MS,
  OFFLINE_QUEUE_KEY_PREFIX,
} from '@/lib/editor-config';
import { ContentNotSavedError, contentSaveHeaders, saveDocumentContent, fileContentUrl } from '@/lib/api/file-content';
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

/**
 * Keeps text as the file's draft, with the version it was made against, so that restoring it later is a save
 * made against that version: refused, never replacing anything, when the text moved on since.
 *
 * @param draftKey - The file's draft key.
 * @param text - The text kept.
 * @param base - The version the text was made against, when known.
 */
function keepDraft(draftKey: string, text: string, base: string | null): void {
  localStorage.setItem(draftKey, text);
  if (base === null) localStorage.removeItem(draftKey + DRAFT_BASE_SUFFIX);
  else localStorage.setItem(draftKey + DRAFT_BASE_SUFFIX, base);
}

/** Lets go of the file's draft and the version it was made against. */
function dropDraft(draftKey: string): void {
  localStorage.removeItem(draftKey);
  localStorage.removeItem(draftKey + DRAFT_BASE_SUFFIX);
}

/** A draft offered when the file was opened, and the version its text was made against, if known. */
interface RecoveredDraft {
  text: string;
  base: string | null;
}

/** A save that may have been made, and the generation of the save that sent it. */
interface SaveOfUnknownOutcome {
  content: string;
  generation: number;
}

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
  // Counter instead of boolean so concurrent saves (debounce + retry overlap) don't
  // prematurely clear the in-flight guard when the first of two saves finishes.
  const savesInFlight = useRef(0);
  // Monotonically-increasing save generation. Each performSave captures its generation
  // on entry; the success/error path only runs if the generation still matches, ensuring
  // a stale in-flight retry cannot overwrite a more recent completed save.
  const saveGeneration = useRef(0);
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const storedEtag = useRef<string | null>(initialEtag ?? null);
  // The version of the text the next save is made against.
  const baseVersion = useRef<string | null>(initialTextVersion ?? null);
  // The saves sent and not yet answered.
  const savesUnderWay = useRef(new Set<Promise<unknown>>());
  // The text the editor loaded, read when a draft is found.
  const loadedText = useRef(initialContent);
  loadedText.current = initialContent;
  // The draft offered when the file was opened, until it is restored or discarded.
  const recoveredDraft = useRef<RecoveredDraft | null>(null);
  // A save that may have been made though its answer was lost. Made, it moved the text from the version a newer
  // save names, so it is sent again before any newer one: the server confirms it if it was made.
  const outcomeUnknown = useRef<SaveOfUnknownOutcome | null>(null);
  // The generation of the newest save answered as saved. One sent after a lost save proves that save was not
  // made over it, so the lost save is never sent again over a newer text.
  const landedGeneration = useRef(0);

  const draftKey = OFFLINE_QUEUE_KEY_PREFIX + fileNodeId;
  const url = fileContentUrl(projectId, fileNodeId);

  const performSave = useCallback(async (content: string): Promise<void> => {
    saveGeneration.current += 1;
    const myGeneration = saveGeneration.current;
    savesInFlight.current += 1;
    setSaveState('saving');
    let sending = content;
    let sentBase = baseVersion.current;
    let request: Promise<{ etag: string | null; version?: string }> = Promise.resolve({ etag: null });
    const send = (text: string) => {
      sending = text;
      sentBase = baseVersion.current;
      request = saveDocumentContent(projectId, fileNodeId, text, sentBase);
      savesUnderWay.current.add(request);
      return request;
    };
    try {
      const unsure = outcomeUnknown.current;
      if (unsure !== null && unsure.content !== content) {
        const { version } = await send(unsure.content);
        savesUnderWay.current.delete(request);
        if (version !== undefined) baseVersion.current = version;
        if (outcomeUnknown.current === unsure) outcomeUnknown.current = null;
      }
      const { etag, version } = await send(content);
      // Whichever save landed last moved the text, so the next one is made against it, stale or not.
      if (version !== undefined) baseVersion.current = version;
      landedGeneration.current = Math.max(landedGeneration.current, myGeneration);
      if (outcomeUnknown.current !== null && outcomeUnknown.current.generation <= myGeneration) outcomeUnknown.current = null;
      // Discard stale results: a newer save already completed while this one was in-flight.
      if (myGeneration !== saveGeneration.current) return;
      if (etag) storedEtag.current = etag;
      dropDraft(draftKey);
      // Text typed while this save was under way is still waiting for its own.
      const typedMeanwhile = pendingContent.current !== null && pendingContent.current !== content;
      if (!typedMeanwhile) pendingContent.current = null;
      setSaveState(typedMeanwhile ? 'unsaved' : 'saved');
    } catch (error) {
      // Recorded even when a newer save is under way: that one was sent against the version this one may have moved.
      // A save naming no version replaces the text whatever it holds, so one lost needs no sending again first.
      if (sentBase !== null && mayHaveLanded(error) && landedGeneration.current < myGeneration) {
        outcomeUnknown.current = { content: sending, generation: myGeneration };
      }
      if (myGeneration !== saveGeneration.current) return;
      keepDraft(draftKey, content, baseVersion.current);
      if (isTextChanged(error)) {
        // The server says the text is not this one: a lost save of it was not made, or was overwritten since.
        if (outcomeUnknown.current?.content === sending) outcomeUnknown.current = null;
        // This editor's own earlier save, still under way when this one went, may be what moved the text:
        // once those are answered, a base they moved on, or a lost one to send again first, is tried again.
        const earlier = request;
        await Promise.allSettled([...savesUnderWay.current].filter((other) => other !== earlier));
        if (myGeneration !== saveGeneration.current) return;
        if (baseVersion.current !== sentBase || outcomeUnknown.current !== null) {
          void performSave(content);
          return;
        }
        // Someone else changed it: sending it again would be refused again, or replace a text the person has not seen.
        setSaveState('conflict');
        onExternalChange?.();
        return;
      }
      setSaveState(isRefusedDuringGit(error) ? 'held' : 'error');
      scheduleRetry(content);
    } finally {
      savesUnderWay.current.delete(request);
      savesInFlight.current -= 1;
    }
  }, [projectId, fileNodeId, draftKey, onExternalChange]);

  function scheduleRetry(content: string) {
    if (retryTimer.current) clearTimeout(retryTimer.current);
    // Capture generation at arm time — if a newer save starts before the timer
    // fires, the retry is stale and must not send old content to the server.
    const genAtArm = saveGeneration.current;
    retryTimer.current = setTimeout(() => {
      if (saveGeneration.current !== genAtArm) return;
      void performSave(content);
    }, 5000);
  }

  const save = useCallback((content: string) => {
    // Collab path: the collaboration server owns persistence — never PUT.
    if (!enabled) return;
    if (!navigator.onLine) {
      // Bump the generation so any in-flight save's generation guard fires and
      // it cannot removeItem the draft we are about to write.
      saveGeneration.current += 1;
      pendingContent.current = content;
      setSaveState('unsaved');
      keepDraft(draftKey, content, baseVersion.current);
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
      if (pendingContent.current !== null) {
        // The page is usually gone before this save is answered, and a browser may drop it or the server refuse
        // it: the text waits as a draft first, and is let go only if the page lives to hear it was saved.
        keepDraft(draftKey, pendingContent.current, baseVersion.current);
        void fetch(url, {
          method: 'PUT',
          headers: contentSaveHeaders(baseVersion.current),
          credentials: 'include',
          body: pendingContent.current,
          keepalive: true,
        }).then((response) => {
          if (response.ok) dropDraft(draftKey);
        }).catch(() => {
          // Dropped or unreachable: the draft written above stays.
        });
      }
    }

    if (saveState !== 'saved') {
      globalThis.addEventListener('beforeunload', handleBeforeUnload);
      return () => globalThis.removeEventListener('beforeunload', handleBeforeUnload);
    }
  }, [enabled, saveState, url, draftKey]);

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
      if (savesInFlight.current > 0) return;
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
    recoveredDraft.current = { text: draft, base: localStorage.getItem(draftKey + DRAFT_BASE_SUFFIX) };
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
      if (pendingContent.current !== null) {
        const content = pendingContent.current;
        // The server can refuse this one as well, and nobody is left to try again: the text then waits
        // as a draft, which the editor offers the next time the file is opened.
        const base = baseVersion.current;
        const keepAsDraft = () => keepDraft(draftKey, content, base);
        void fetch(url, {
          method: 'PUT',
          headers: contentSaveHeaders(baseVersion.current),
          credentials: 'include',
          body: content,
          keepalive: true,
        }).then((response) => {
          if (response.ok) dropDraft(draftKey);
          else keepAsDraft();
        }).catch(keepAsDraft);
        pendingContent.current = null;
      }
    };
  }, []); // url is stable for this editor instance; flush must run exactly once, on unmount

  const restoreDraft = useCallback(() => {
    const recovered = recoveredDraft.current;
    recoveredDraft.current = null;
    // A draft from before the version was kept with it is saved against the loaded text, as it always was.
    if (recovered?.base) baseVersion.current = recovered.base;
  }, []);

  const discardDraft = useCallback(() => {
    const recovered = recoveredDraft.current;
    recoveredDraft.current = null;
    // A save that failed since then has replaced the stored draft with newer text, which must stay.
    if (recovered !== null && localStorage.getItem(draftKey) === recovered.text) dropDraft(draftKey);
  }, [draftKey]);

  return { saveState, save, restoreDraft, discardDraft };
}
