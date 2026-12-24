'use client';
import { useCallback, useState, useEffect, useRef } from 'react';
import DOMPurify from 'dompurify';
import { PREVIEW_DEBOUNCE_MS, PREVIEW_MAX_WAIT_MS } from '@/lib/editor-config';
import { acquireRenderWorker, type RenderWorkerHandle } from '@/lib/create-render-worker';
import { createMaxWaitDebounce, type MaxWaitDebounce } from '@/lib/max-wait-debounce';
import { adaptiveDelayMs } from '@/lib/preview/adaptive-delay';
import { showCurrentImages, type ImageRevisionOf } from '@/lib/preview/image-revisions';
import { morphPreview } from '@/lib/preview/morph-preview';
import type { RenderRequest, RenderResult, RenderTimings } from '@/workers/render-protocol';

/** Lifecycle state of the preview panel. */
export type PreviewState = 'idle' | 'pending' | 'rendering' | 'up-to-date' | 'error';

/**
 * A scroll request object. Each click in the editor produces a new instance so
 * React always sees a changed value even when the line number is the same.
 *
 * @param line - 1-based line number to scroll the preview to.
 */
export interface ScrollRequest {
  /** 1-based line number to scroll the preview to. */
  line: number;
}

/** Configuration controlling debounce delay and initial content for the AsciiDoc preview. */
export interface UseAsciidocPreviewOptions {
  /** Current AsciiDoc source text. Changing this resets the debounce and transitions state to pending. */
  content: string;
  /** True when the selected file is AsciiDoc and the preview panel is open. False transitions to idle. */
  isEnabled: boolean;
  /**
   * Whether {@link UseAsciidocPreviewOptions.content} for the OPEN FILE is still on its way.
   *
   * This is the one thing an empty buffer cannot say for itself, and without it the two cases it
   * covers are indistinguishable here: a file that genuinely has nothing in it, and a file whose
   * content has simply not arrived yet. Rendering the second publishes a blank panel the reader never
   * asked for — and whether it lands at all is a race with the fetch, so it blanks on a loaded machine
   * and not on an idle one. Absent/false means "this buffer is the file", which is what a caller that
   * does not know says, and is the behaviour this hook has always had.
   */
  contentPending?: boolean;
  /** When set, the hook scrolls the preview to the element with the matching data-source-line. */
  scrollToLine: ScrollRequest | null;
  /** Base path Asciidoctor prepends to relative image targets (the project's image endpoint). */
  imagesDir?: string;
  /** Answers which revision of a project image is current (see `lib/preview/image-revisions`). */
  imageRevisionOf?: ImageRevisionOf;
  /** Bumps whenever {@link imageRevisionOf} may answer differently; the images on screen follow it. */
  imageRevision?: number;
  /**
   * Project-relative path of the configured main file. When set with {@link getFiles}, the preview
   * renders the assembled main document (includes inlined, sandbox-confined) instead of `content`.
   * Leave unset to render the open file as-is (exact source-line scroll-sync).
   */
  mainPath?: string;
  /** Returns the path→content snapshot the include assembler needs; read lazily at render time. */
  getFiles?: () => Record<string, string>;
  /**
   * Project main-file path (root) for cross-document attribute resolution: the open
   * file's `{name}` references resolve to the value in effect at its first include-point under this
   * root. `null`/unset ⇒ standalone resolution (the file's own attributes only).
   */
  rootFileId?: string | null;
  /** The previewed open file's path, whose inherited attribute scope the worker seeds. */
  openFileId?: string;
  /** When false (default), the assembler hides included bodies and emits placeholders. */
  showIncludes?: boolean;
  /**
   * Bumps whenever a reachable INCLUDED file's content changes (a collaborator's live edit or save,
   * delivered as a `content-changed` frame) without the open file's own `content` changing. Changing
   * it re-posts a render that reads the fresh {@link getFiles} snapshot, so an included file's new
   * heading level / content propagates into the assembled preview — the preview's counterpart to the
   * outline recomputing on the same signal. Leave unset when the preview has no include dependencies.
   */
  filesVersion?: number;
  /**
   * Project-level render-config attributes (soft-defaulted with a trailing `@`) applied beneath the
   * document's inherited scope and its own header. A stable (memoized) reference; changing it re-posts.
   */
  projectAttributes?: Record<string, string>;
}

/** The sanitizer configuration this hook applies, in both of the shapes it asks for an answer in. */
const SANITIZE_PROFILE = { USE_PROFILES: { html: true } };

/** Return value of the `useAsciidocPreview` hook. */
export interface UseAsciidocPreviewResult {
  /**
   * Sanitized markup of the latest successful render, or null before the first one.
   *
   * NOT the commit path — the hook commits by patching {@link UseAsciidocPreviewResult.outputRef}
   * itself. This is the render's identity: what was rendered, as opposed to what is currently on
   * screen (which also carries drawn diagrams and typeset expressions the client added afterwards).
   *
   * Produced ON READ, and remembered per render. Nothing on screen depends on it — the panel does not
   * read it at all — so producing it eagerly meant serializing a whole rendered document on the main
   * thread at every refresh, for a string that was usually thrown away unlooked at. Read, it is
   * derived from the same worker output the commit was, through the same sanitizer with the same
   * profile; the two shapes that sanitizer answers in are proved to agree in
   * `use-asciidoc-preview.sanitizer.test.tsx`, which is what makes the deferred one honest.
   */
  html: string | null;
  /** Current lifecycle state. */
  state: PreviewState;
  /** Error message from the last failed render, or null. */
  error: string | null;
  /** Ref to attach to the preview scroll container. */
  previewRef: React.RefObject<HTMLDivElement | null>;
  /**
   * Ref to attach to the rendered-output element — the element this hook patches each render into.
   * It must be attached before the first render lands, and its contents belong to this hook: a
   * consumer that also writes children into it would have them patched away.
   */
  outputRef: React.RefObject<HTMLDivElement | null>;
  /**
   * True when the latest rendered HTML contains in-effect STEM math. The preview uses this to
   * lazy-load MathJax and typeset the container only when there is math to render.
   */
  mathPresent: boolean;
  /**
   * True when the latest rendered HTML contains ≥1 diagram placeholder. The preview uses this to
   * lazy-load the heavy diagram engines (mermaid/vega/graphviz) only when a diagram is present.
   */
  diagramsPresent: boolean;
  /**
   * What the most recent SUCCESSFUL render cost, by stage, or null before the first one completes.
   *
   * A failed render leaves this at the last successful figures rather than clearing them: it carries
   * no breakdown of its own, and both consumers — the development overlay and the delay derived from
   * measured cost — are better served by the last real measurement of this document than by nothing.
   */
  timings: RenderTimings | null;
  /**
   * True when the render engine died more times in a row than supervision is willing to rebuild
   * automatically. Nothing further will be attempted until {@link UseAsciidocPreviewResult.retryEngine}
   * is called, so a consumer that ignores this shows a preview that silently never updates again.
   */
  engineFailed: boolean;
  /**
   * Ask for another engine after {@link UseAsciidocPreviewResult.engineFailed}, restoring the
   * automatic-rebuild budget and replaying the render that was outstanding. A no-op otherwise.
   */
  retryEngine: () => void;
  /**
   * Bumped once per render actually committed to the output element, and the signal anything that has
   * to run AFTER a commit — typesetting math, drawing diagrams — must depend on.
   *
   * {@link UseAsciidocPreviewResult.html} cannot serve as that signal now that the hook commits by
   * patching the DOM: the same markup can be committed into a different element (open a file, come
   * back to it), and a patch can change the element without producing markup that differs. A pass
   * keyed on the markup would then skip a commit that genuinely needed it, leaving raw delimiters or
   * undrawn placeholders on screen with nothing to trigger a retry. This states the event itself
   * rather than inferring it from a value that merely tends to change alongside it.
   */
  renderNonce: number;
}

/**
 * The rendered blocks of other files that a line of `path` leads to (`data-source-lead="path:line"`): the
 * block an `include::` brought in under an anchor or attribute line.
 *
 * @param preview - The element holding the rendered document.
 * @param path - The file whose lines to look for.
 * @returns Each block with that line, in document order.
 */
function blocksLedToFrom(preview: HTMLElement, path: string): { element: HTMLElement; elementLine: number }[] {
  return [...preview.querySelectorAll<HTMLElement>(`[data-source-lead^="${CSS.escape(path)}:"]`)].flatMap((element) => {
    const lead = element.dataset['sourceLead'] ?? '';
    const separator = lead.lastIndexOf(':');
    return lead.slice(0, separator) === path ? [{ element, elementLine: Number(lead.slice(separator + 1)) }] : [];
  });
}

/**
 * Manages the Web Worker lifecycle, debounce timer, PreviewState machine, and
 * click-to-scroll.
 */
export function useAsciidocPreview({
  content,
  isEnabled,
  contentPending = false,
  scrollToLine,
  imagesDir,
  imageRevisionOf,
  imageRevision,
  mainPath,
  getFiles,
  rootFileId,
  openFileId,
  showIncludes,
  filesVersion,
  projectAttributes,
}: UseAsciidocPreviewOptions): UseAsciidocPreviewResult {
  const [state, setState] = useState<PreviewState>('idle');
  /**
   * The worker's own markup for the latest successful render — what
   * {@link UseAsciidocPreviewResult.html} is derived from when somebody asks for it.
   *
   * State rather than a ref because a consumer reading the markup has to re-read it when a new render
   * lands, and only state makes that happen.
   */
  const [renderedSource, setRenderedSource] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mathPresent, setMathPresent] = useState(false);
  const [diagramsPresent, setDiagramsPresent] = useState(false);
  const [timings, setTimings] = useState<RenderTimings | null>(null);
  const [engineFailed, setEngineFailed] = useState(false);
  const [renderNonce, setRenderNonce] = useState(0);

  // Held in a ref so the debounced render always posts the current base path without
  // re-running the debounce effects when it changes (it is stable per editor session).
  const imagesDirectoryReference = useRef(imagesDir);
  imagesDirectoryReference.current = imagesDir;
  const imageRevisionOfReference = useRef(imageRevisionOf);
  imageRevisionOfReference.current = imageRevisionOf;
  /** Points the project images under `root` at their current version. */
  const refreshImages = (root: ParentNode): void => {
    const directory = imagesDirectoryReference.current;
    const revisionOf = imageRevisionOfReference.current;
    if (directory !== undefined && revisionOf !== undefined) showCurrentImages(root, directory, revisionOf);
  };
  // Include-assembly inputs, read lazily at render time (the files snapshot changes identity often).
  const mainPathReference = useRef(mainPath);
  mainPathReference.current = mainPath;
  const getFilesReference = useRef(getFiles);
  getFilesReference.current = getFiles;
  // Cross-document attribute-scope inputs, read lazily at render time so editing a
  // parent's attribute re-resolves on the next debounced render without re-running the debounce effect.
  const rootFileIdReference = useRef(rootFileId);
  rootFileIdReference.current = rootFileId;
  const openFileIdReference = useRef(openFileId);
  openFileIdReference.current = openFileId;
  const showIncludesReference = useRef(showIncludes);
  showIncludesReference.current = showIncludes;
  const projectAttributesReference = useRef(projectAttributes);
  projectAttributesReference.current = projectAttributes;

  const handleReference = useRef<RenderWorkerHandle | null>(null);
  // Mirrors `engineFailed` for code that runs outside a render (the debounced render below), which
  // would otherwise read the value captured when its closure was created.
  const engineFailedReference = useRef(false);
  const requestIdReference = useRef(0);
  const debounceReference = useRef<MaxWaitDebounce | null>(null);
  if (debounceReference.current === null) {
    debounceReference.current = createMaxWaitDebounce(PREVIEW_DEBOUNCE_MS, PREVIEW_MAX_WAIT_MS);
  }
  /**
   * What the most recent SUCCESSFUL render of this document cost, and the only input the trailing
   * delay is derived from.
   *
   * A ref rather than state on purpose. This value changes on every render that completes, and the
   * only thing that reads it is the schedule — nothing on screen depends on it, so making it state
   * would re-run the debounce effects and re-render the panel for a number no reader can see. Held
   * here, each scheduled render reads whatever the latest measurement is at the moment it is
   * scheduled, which is exactly the moment the delay has to be chosen.
   *
   * Seeded `null` for the genuine gap before the first render completes: nothing has been measured,
   * which is not the same as a measurement of zero, and {@link adaptiveDelayMs} answers it with the
   * fixed delay. A FAILED render leaves it untouched for the same reason — it carries no figures, and
   * clearing it would make a document the author has just broken feel slower to preview until they
   * happened to fix it, on the strength of no measurement at all.
   */
  const lastSuccessfulRenderMsReference = useRef<number | null>(null);
  const previewReference = useRef<HTMLDivElement | null>(null);
  const outputReference = useRef<HTMLDivElement | null>(null);
  /**
   * Whether any render has landed yet — whether, that is, there is a rendered document for a later
   * render to correct. Read by {@link isWorthRendering}, where what turns on it is explained.
   */
  const hasRenderedReference = useRef(false);
  /** The markup handed out for {@link renderedSource}, kept so a second reader does not pay again. */
  const markupOfRenderReference = useRef<{ source: string; markup: string } | null>(null);

  /**
   * The sanitized markup of one render, produced on first ask and remembered.
   *
   * @param source - The worker's markup for that render.
   * @returns The same markup the commit was made from, sanitized.
   */
  const sanitizedMarkupOf = (source: string): string => {
    const remembered = markupOfRenderReference.current;
    if (remembered !== null && remembered.source === source) return remembered.markup;
    const markup = DOMPurify.sanitize(source, SANITIZE_PROFILE);
    markupOfRenderReference.current = { source, markup };
    return markup;
  };

  /**
   * Whether `text` is worth scheduling a render of.
   *
   * An empty document is a document. Opening a file that has nothing in it — every file starts that
   * way — or deleting a file's last line must EMPTY the preview, not leave the previous render
   * standing: the panel is no longer torn down and rebuilt per file, so nothing else takes that
   * document off screen, and the reader is left looking at another file's work while the indicator
   * reports the preview is up to date.
   *
   * The single exception is an empty buffer before any render has landed. The output element is empty
   * already, so such a render would change nothing on screen, and a file that has only just been
   * opened is routinely still loading — this is what stops a mount spending a conversion on nothing.
   *
   * @param text - The document that would be rendered.
   * @returns True when the render would have something to say.
   */
  const isWorthRendering = (text: string): boolean => text !== '' || hasRenderedReference.current;

  // Take a share of the shared render engine for as long as this hook is mounted.
  //
  // The engine is NOT this hook's to destroy: it is started once for the app and deliberately outlives
  // the panel, so that opening another file, switching preview formats or closing and reopening the
  // panel costs nothing rather than paying the engine's start-up again each time. Releasing the share
  // is the whole of the cleanup — the holder decides when, or whether, the worker itself goes away.
  useEffect(() => {
    const handle = acquireRenderWorker({
      onMessage: (event: MessageEvent<RenderResult>) => {
        const result = event.data;
        // Every reply that reaches here is one this hook asked for — the holder answers whoever
        // posted, which is what keeps a numbering that restarts at 1 per mount from letting another
        // panel's render in. What is left for this guard is the question only this hook can answer:
        // whether the render it is being told about is still the one it wants, or one it superseded
        // by typing again while the engine was busy.
        if (result.requestId !== requestIdReference.current) return; // stale

        if (result.ok && result.html !== null) {
          // The one and only crossing from worker output to the screen. Same sanitizer, same profile,
          // same allow-list as before — it is asked for nodes rather than markup so that nothing
          // downstream ever parses this HTML again, and the nodes go straight into the document: no
          // serialization of the rendered tree happens on this path at all, because nothing on screen
          // is waiting on the string it would produce.
          // DOMPurify answers null when it cannot parse the input at all. Nothing it could not vet may
          // reach the screen, and leaving the previous render up would claim it still describes the
          // document, so an unparseable render clears the preview.
          const sanitized =
            DOMPurify.sanitize(result.html, {
              ...SANITIZE_PROFILE,
              RETURN_DOM_FRAGMENT: true,
            }) ?? document.createDocumentFragment();
          const output = outputReference.current;
          if (output !== null) {
            refreshImages(sanitized);
            // Patch what is on screen into the shape of this render instead of replacing it, so the
            // work the client already did on the unchanged parts — diagrams drawn, expressions
            // typeset — and the reader's own position and focus all survive the refresh.
            // Its outcome is deliberately not read here: what it counts — diagrams left undrawn,
            // expressions left untypeset — is how the preservation is ASSERTED, in the morph tests
            // and the end-to-end one, rather than anything the panel acts on. The panel's own
            // evidence that preservation worked is that the nodes on screen kept their identity.
            morphPreview(output, sanitized);
            // Only after a commit that actually happened. With no element attached there is nothing on
            // screen to have changed, and announcing one would send the passes that follow a commit
            // over a document that is not there.
            setRenderNonce((previous) => previous + 1);
          }
          // A render has landed, so from here on an empty document is worth rendering: there is
          // something on screen that only a render can take down. See `isWorthRendering`.
          hasRenderedReference.current = true;
          setRenderedSource(result.html);
          // The worker gates this on the resolved `:stem:`; MathJax delimiters (`\(`, `\[`, `\$`) are
          // plain text and survive DOMPurify, so the sanitized HTML still carries the math to typeset.
          setMathPresent(result.mathPresent === true);
          // The `adc-diagram` placeholders survive DOMPurify (a plain div with data-* attributes), so
          // the sanitized HTML still carries the blocks the lazily-loaded engine will hydrate.
          setDiagramsPresent(result.diagramsPresent === true);
          // Only ever replaced by another successful render's figures — see `timings` on the result type.
          if (result.timings !== undefined) {
            setTimings(result.timings);
            // The same figures also decide how long the next refresh waits, so the schedule paces
            // itself by what this document actually costs instead of by one delay sized for the
            // worst document the editor might ever be given.
            lastSuccessfulRenderMsReference.current = result.timings.totalMs;
          }
          setError(null);
          setState('up-to-date');
        } else {
          setError(result.error);
          setState('error');
        }

        // The render this result belongs to has finished — a failure just as much as a success, since
        // both free the worker. Reporting it releases a refresh the max-wait cap held back rather than
        // starting a second render alongside this one; never reporting it would suppress that refresh
        // for the rest of the session. Reported LAST so the released refresh's own state transition is
        // applied after this result's, and only for a result that passed the staleness guard above: a
        // superseded result says nothing about the render that is actually in flight.
        debounceReference.current?.setInProgress(false);
      },
      onEngineFailed: () => {
        engineFailedReference.current = true;
        setEngineFailed(true);
        // Whatever render was in flight died with the engine, so nothing is left to report that it
        // finished. Saying so here is what stops the max-wait cap waiting forever on a render that no
        // longer exists — which would suppress every refresh even after the engine came back.
        debounceReference.current?.setInProgress(false);
        // That render is not merely unfinished, it is never going to finish. Left in `rendering` the
        // panel pulses "catching up" for the rest of the session behind a notice saying the engine is
        // down. No message is set with it: the dedicated failure notice carries the explanation and
        // the retry, and a previous render's error was about the DOCUMENT — repeated here it would
        // read as the reason the engine died.
        setError(null);
        setState('error');
      },
    });
    handleReference.current = handle;

    return () => {
      handle.release();
      handleReference.current = null;
    };
  }, []);

  /** Ask supervision for another engine after it gave up, and start listening for renders again. */
  const retryEngine = useCallback(() => {
    // The holder replays the render that was outstanding, so the preview catches up on its own rather
    // than waiting for the author to type something before it shows anything again.
    const outcome = handleReference.current?.retry();
    // Nothing happened — the engine was not down, or this share is gone. The notice stays exactly as
    // it was: taking it down here would tell the author the engine is back when it is not, and leave
    // them nothing to press.
    if (outcome?.rebuilt !== true) return;

    engineFailedReference.current = false;
    setEngineFailed(false);

    if (outcome.replayed) {
      // A render actually under way, announced here because nothing else can: it does not go through
      // the schedule below. Only when the holder says one of OURS was replayed — otherwise no reply is
      // coming to this hook, and the announcement would be about a render that does not exist: the
      // panel pulsing at a reader for a reply that is not on its way, and the cap holding every later
      // refresh back waiting on a completion nothing will ever report.
      setState('rendering');
      // Paired with the post exactly as the schedule pairs them, and for the same reason: this is the
      // one render that reaches the engine without going through it.
      debounceReference.current?.setInProgress(true);
      return;
    }

    // The engine is back with nothing to catch up on — the ordinary case for a document that had not
    // been rendered when the engine died, an empty file being the everyday one. Left in `error` the
    // panel would go on showing "Preview error" with no message under it, and no way back: the notice
    // that offered the retry is gone, and only typing would clear it.
    setError(null);
    setState(hasRenderedReference.current ? 'up-to-date' : 'idle');
  }, []);

  // Shared debounce helper — captured in effects via closure over current content. Trailing debounce
  // derived from what this document's last render cost, with a PREVIEW_MAX_WAIT_MS cap so a sustained
  // edit still refreshes the preview. Only the trailing delay follows the measurement: the cap is a
  // promise about the burst as a whole and stays where it was set.
  const scheduleRender = (currentContent: string) => {
    debounceReference.current?.schedule(() => {
      requestIdReference.current += 1;
      // When a main file is configured, assemble its include tree; the worker confines
      // every target via resolveSandboxedPath and renders the assembled document. Only assemble once
      // the root file's content is actually available — otherwise fall back to rendering `content`
      // (the open file = the main file here), so the preview never blanks while the tree loads.
      const mainFilePath = mainPathReference.current;
      const rootId = rootFileIdReference.current;
      const openId = openFileIdReference.current;
      // Always fetch files when any open file has an id (for assembly + scope), not only for main file.
      const needsFiles = openId !== undefined || mainFilePath !== undefined || (rootId != null);
      const files = needsFiles ? getFilesReference.current?.() : undefined;
      // Assemble rooted at the OPEN file for any file: the worker takes openFileId as the
      // root. Assembly runs when the open file's content is in the snapshot (even if it's not main).
      const canAssemble = openId !== undefined && files !== undefined && files[openId] !== undefined;
      // Resolve the inherited scope only when the open file is reachable in the snapshot AND is not
      // itself the root (the root's own attributes Asciidoctor parses from the source). The worker
      // still revalidates and falls back to standalone if these inputs are incomplete.
      const canResolveScope =
        rootId != null && openId !== undefined && openId !== rootId && files !== undefined && files[rootId] !== undefined;
      const handle = handleReference.current;
      // Whether a result is actually coming. An engine supervision has given up on will never answer,
      // and a hook that has not been given its share of one yet cannot have asked — in both cases
      // announcing a render leaves the panel pulsing at a reader for a reply that is not on its way.
      // The request is still handed over, because the holder remembers it as the one to replay when
      // the author asks for another engine: without that, the retry would replay whatever was
      // outstanding when the engine died rather than the document as it now stands.
      const engineWillAnswer = handle !== null && !engineFailedReference.current;
      setState(engineWillAnswer ? 'rendering' : 'error');
      handle?.post({
        requestId: requestIdReference.current,
        content: currentContent,
        imagesDir: imagesDirectoryReference.current,
        showIncludes: showIncludesReference.current,
        // The preview navigates by these: `revealLine` below looks the block up with
        // `[data-source-line="N"]`. Stated rather than left to the default, because the export sets it
        // the other way and the pair only makes sense read together.
        sourceLineHints: true,
        ...(projectAttributesReference.current ? { projectAttributes: projectAttributesReference.current } : {}),
        ...(canAssemble ? { files, openFileId: openId } : {}),
        ...(canResolveScope ? { rootFileId: rootId, openFileId: openId, files } : {}),
      } satisfies RenderRequest);
      // A render is now in flight, so the cap holds its next run back instead of stacking a second
      // render on this one. Only when an engine actually took the request: with none — before the
      // share is acquired, or after supervision gave up — nothing would ever report completion, and
      // the flag would suppress every later refresh permanently.
      if (engineWillAnswer) debounceReference.current?.setInProgress(true);
    }, adaptiveDelayMs(lastSuccessfulRenderMsReference.current));
  };

  // Set when the open file's content was found not yet loaded — by a file switch, or by the panel
  // being reopened onto one — and cleared by the content effect below when it arrives. See the
  // file-switch effect for why that is the normal case.
  const openedFileAwaitingContentReference = useRef(false);
  // Read inside effects that run on other signals, so they see the CURRENT answer rather than the one
  // captured when they were last declared.
  const contentPendingReference = useRef(contentPending);
  contentPendingReference.current = contentPending;

  // Handle isEnabled changes.
  useEffect(() => {
    if (!isEnabled) {
      debounceReference.current?.cancel();
      setState('idle');
      return;
    }
    // Reopening onto a file whose content has not arrived yet. `isWorthRendering` says yes — the
    // buffer is empty, but something has rendered before, so the flag it consults has latched — and
    // rendering it would publish exactly the blank the content and switch effects refuse for this
    // case. It reaches here at all because the switch that opened the file happened while the panel
    // was CLOSED: the switch effect took its `!isEnabled` return and so never recorded that the file
    // was still loading. Reopening is the first moment this hook can act on that, which is why it
    // picks up the flag the switch dropped rather than only declining — without it, the file's
    // content arriving would render one full trailing delay late, and a file that settles EMPTY would
    // leave the previous file's document on screen with nothing left to take it off.
    if (contentPending && content === '') {
      openedFileAwaitingContentReference.current = true;
      setState('pending');
      return;
    }
    if (!isWorthRendering(content)) return;
    // Re-enabled with current content — start fresh render.
    setState('pending');
    scheduleRender(content);
  }, [isEnabled]);

  // Debounce content changes.
  //
  // Deliberately WITHOUT a cleanup. React runs an effect's cleanup before every re-run, so cancelling
  // here would cancel on every keystroke — which clears the max-wait cap along with the trailing timer
  // and re-arms it from zero, so the cap could never elapse and the preview never refreshed during
  // sustained typing. It also bought nothing: schedule() already replaces the pending run and restarts
  // the trailing timer, which is all per-edit cancellation was ever achieving. Cancellation belongs to
  // unmount alone, below.
  useEffect(() => {
    if (!isEnabled || !isWorthRendering(content)) return;
    // An empty buffer whose file is still being fetched is not content, it is the absence of it. The
    // switch effect below declines to publish it for that reason, and this effect — which runs on the
    // same commit, because a switch empties the buffer — has to decline for the same one, or the
    // render it schedules lands the blank the other one refused.
    if (contentPending && content === '') return;
    setState('pending');
    scheduleRender(content);
    // This is the content of a file the reader has just opened, arriving after the switch that asked
    // for it. Nothing is being typed, so the trailing delay has nothing to absorb and would only make
    // the previous file's document sit on screen for half a second longer.
    //
    // An EMPTY buffer is not that content: it is what a file switch starts with, whether the file is
    // empty or its content is still on its way. Forcing it through would publish exactly the blank
    // the wait exists to avoid, so it is left to the trailing delay — which the real content, if
    // there is any, arrives inside and replaces.
    if (openedFileAwaitingContentReference.current && content !== '') {
      openedFileAwaitingContentReference.current = false;
      debounceReference.current?.flush();
    }
  }, [content]);

  // The previewed file at the last switch, so the effect below can tell an actual change of file from
  // its own first run. Starting it at the current value is what makes the mount pass a no-op: the file
  // that was open when the panel appeared is already being rendered by the effects above.
  const previewedFileReference = useRef(openFileId);

  // Opening a different file.
  //
  // Declared AFTER the content effect because a file switch changes `content` too, so both run in the
  // same commit and this one has to have the last word.
  useEffect(() => {
    if (previewedFileReference.current === openFileId) return;
    previewedFileReference.current = openFileId;

    // A document the reader has not seen starts at the top. Carrying the previous file's offset over
    // drops them at an arbitrary point in a different document.
    if (previewReference.current !== null) previewReference.current.scrollTop = 0;

    if (!isEnabled) return;
    if (!content) {
      // The usual case, not an edge one: the open file changes as soon as it is clicked, while its
      // content is still being fetched, so this effect almost always runs with nothing to render. That
      // is why the immediate render below is not enough on its own — without handing the switch on to
      // the content effect, the file the reader just opened would appear only after the full trailing
      // delay, which is exactly the wait this effect exists to avoid.
      openedFileAwaitingContentReference.current = true;
      // An empty buffer here is a file still loading and a file that genuinely has nothing in it —
      // and `contentPending` is the caller telling the two apart, which nothing here could.
      //
      // Still loading: rendering it would publish a blank panel for a file that previews perfectly
      // well. It used to be scheduled-but-not-forced, on the reasoning that the real content would
      // arrive inside the trailing delay and replace it — which is a RACE, and one the fetch loses on
      // a loaded machine, where the empty render lands and the panel goes blank mid-switch. The
      // previous document stays on screen instead, marked as catching up, until there is something to
      // replace it with. `state` is set below rather than left alone, so nothing reads as up to date
      // while it is the previous file's document being shown.
      //
      // Genuinely empty: the empty render is scheduled, and deliberately NOT forced, exactly as
      // before — a file that really is empty empties the preview one trailing delay later.
      if (contentPendingReference.current) {
        // Drop whatever was still queued for the file being LEFT. Every other path out of this effect
        // ends in `scheduleRender`, which replaces the pending run; this one renders nothing, so
        // without the cancel an edit made in the previous file seconds ago fires after the switch. It
        // would not even be published as that file's: the render callback reads the open file, root
        // and snapshot at FIRE time, so the old text is assembled and scoped as the new file, accepted
        // by the request-id guard, and painted — and completing it clears the very 'pending' set
        // below, so the panel reads as up to date while showing something that was never a document.
        debounceReference.current?.cancel();
        setState('pending');
        return;
      }
      if (isWorthRendering(content)) scheduleRender(content);
      return;
    }
    // Render at once instead of waiting out the trailing delay. That delay exists to absorb typing,
    // and opening a file is not typing: there is nothing still arriving to wait for, and waiting would
    // leave the previous file's document on screen for the whole delay with nothing explaining why.
    //
    // The previous file's rendering stays visible meanwhile, marked as rendering, rather than the panel
    // blanking — and the request-id guard discards whatever the previous file's render still owes us.
    scheduleRender(content);
    debounceReference.current?.flush();
  }, [openFileId]);

  // The open file's content has settled, and it is empty.
  //
  // This is the only signal that says so. The buffer was already '' when the file was opened, so the
  // content effect never re-ran — the string did not change — and the switch effect published nothing
  // because at that point the file might still have been loading. Without this, opening a genuinely
  // empty file would leave the previous file's document on screen indefinitely, which is worse than
  // the blank flash it was written to prevent: wrong, and permanently so, rather than briefly ugly.
  //
  // A file that arrived with content is not this case — the content effect sees the change, and forces
  // it through rather than waiting out a trailing delay nothing is typing into.
  //
  // `isEnabled` is a dependency as well as `contentPending`: settling while the panel happens to be
  // closed would otherwise be observed once, in the one commit that returns early, and never revisited
  // when it reopens. `content` is deliberately NOT one, though the effect reads it — this must fire
  // when the pending answer SETTLES, and content changes on the switch commit itself, one commit
  // earlier, where it would consume the just-set flag and leave the arriving text with nothing to
  // flush it.
  useEffect(() => {
    if (!isEnabled || contentPending) return;
    if (!openedFileAwaitingContentReference.current || content !== '') return;
    openedFileAwaitingContentReference.current = false;
    if (isWorthRendering(content)) {
      scheduleRender(content);
      return;
    }
    // Nothing to render, and — unlike the branch above — nothing coming that could clear the state
    // later: this is an empty file opened before the panel had ever rendered anything, so there is no
    // previous document being shown and `isWorthRendering` declines. The switch effect set 'pending'
    // on the possibility that content was still on its way; that possibility has now resolved to no,
    // and leaving the indicator saying "catching up" over an empty panel would be a wait for nothing.
    setState('idle');
  }, [contentPending, isEnabled]);

  // Drop any pending render when the hook goes away, so nothing fires into a torn-down component.
  useEffect(() => () => debounceReference.current?.cancel(), []);

  // Re-render when the assembled-main view is toggled on/off (the open file became, or stopped
  // being, the configured main file) so the preview switches between assembled and open-file modes,
  // and when the project main-file setting changes the resolution root (rootFileId) so an open CHILD
  // file re-resolves its inherited cross-document attribute scope under the new root with no document
  // edit — live re-resolution on main-file change for every open file. `filesVersion` bumps when a
  // reachable INCLUDED file changed (collaborator edit/save) with no open-file edit, so the assembled
  // preview picks up the fresh snapshot — the counterpart to the outline recomputing on that signal.
  useEffect(() => {
    if (!isEnabled || !isWorthRendering(content)) return;
    scheduleRender(content);
  }, [mainPath, rootFileId, showIncludes, filesVersion, projectAttributes]);

  // An image file changed without any text changing: no render is due, only another look at the images.
  useEffect(() => {
    if (outputReference.current !== null) refreshImages(outputReference.current);
  }, [imageRevision]);

  // Scroll to line when scrollToLine changes.
  useEffect(() => {
    if (!scrollToLine || !previewReference.current) return;
    const { line } = scrollToLine;

    // Match on the FILE as well as the line. The rendered document can span several files (an assembled
    // include tree), so a line number alone is ambiguous: the open file's line 5 and an included file's
    // line 5 are different places, and whichever happened to come first in the DOM won. That ambiguity is
    // what made clicking a line scroll to the wrong block — every element now states which file it came
    // from, so the candidates are restricted to the file the editor is actually showing.
    const openPath = openFileIdReference.current;
    // Scope only when THIS render actually carried file provenance. A single-file render states just the
    // line (there is only one file it could mean), so insisting on the attribute would match nothing and
    // silently stop scrolling — worse than the ambiguity being fixed.
    const scoped = openPath === undefined ? '' : `[data-source-file="${CSS.escape(openPath)}"]`;
    // An included block under an anchor of the open file belongs to the included file, and says beside it
    // which line of the open file leads to it.
    const leads = openPath === undefined ? [] : blocksLedToFrom(previewReference.current, openPath);
    const scope =
      scoped !== '' && (leads.length > 0 || previewReference.current.querySelector(scoped) !== null) ? scoped : '';
    let target = previewReference.current.querySelector<HTMLElement>(
      `${scope}[data-source-line="${line}"]`,
    );
    if (!target) {
      // Nearest preceding block in the SAME file: a click between blocks (a blank line, a line inside a
      // block's body) has no element of its own and should land on the block it belongs to.
      const all = [...previewReference.current.querySelectorAll<HTMLElement>(`${scope}[data-source-line]`)]
        .map((element) => ({ element, elementLine: Number(element.dataset['sourceLine']) }));
      let best: HTMLElement | null = null;
      let bestLine = 0;
      for (const { element, elementLine } of [...all, ...leads]) {
        if (elementLine <= line && elementLine > bestLine) {
          best = element;
          bestLine = elementLine;
        }
      }
      target = best;
    }
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [scrollToLine]);

  return {
    // A property that computes itself, rather than a value computed for everyone whether or not
    // anyone wants it: see the field's own documentation for why the difference matters here.
    get html(): string | null {
      return renderedSource === null ? null : sanitizedMarkupOf(renderedSource);
    },
    state,
    error,
    previewRef: previewReference,
    outputRef: outputReference,
    mathPresent,
    diagramsPresent,
    timings,
    engineFailed,
    retryEngine,
    renderNonce,
  };
}
