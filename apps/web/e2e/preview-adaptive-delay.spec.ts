import { test, expect, type Page } from '@playwright/test';
import { PREVIEW_ADAPTIVE_MIN_MS, PREVIEW_DEBOUNCE_MS } from '@/lib/editor-config';
import { ensureTestUser } from './helpers/test-user';
import { signIn, createProject, cleanupProject } from './helpers/test-project';
import { createAdocFile, openProject, openFile, editorContent, expandPreview } from './helpers/editor';
import { resetEditorPreferences, setEditorPreferences } from './helpers/editor-preferences';
import { selectPreviewStyle } from './helpers/preview';

// How long an author waits between stopping typing and seeing the preview catch up.
//
// A single fixed trailing delay has to be sized for the worst document the editor might be given, so
// every other document pays that price: on a short file the render finishes in a few tens of
// milliseconds and then the preview sits still for the rest of half a second. Deriving the delay from
// what the last render actually cost is meant to collapse that gap at the small end without moving the
// large end, and this spec is the check on both halves of that claim at once.
//
// These are performance assertions, deliberately. The short document is held to a fixed target, which
// any machine that runs the suite can meet. The very large one is held to what the fixed delay would
// have cost in the same run on the same machine: most of its figure is the editor and the renderer
// working through 15,000 lines, and a number recorded on another machine measures that machine.

/** The preview's rendered-output container: the only surface an author actually reads. */
const OUTPUT_SELECTOR = '[data-testid="asciidoc-output"]';

/** Where the in-page refresh timer parks its two instants on the page's global object. */
const TIMER_KEY = 'previewRefreshTiming';

/**
 * The document sizes measured, in source lines, and what each one's refresh must come in under.
 *
 * The small document's target is the criterion this feature set itself; the large one's is what the
 * fixed delay would have cost it, which the change must not exceed. Both are per-size because they say
 * different things: one is a promise about how live a short document feels, the other a promise that
 * buying it cost a long document nothing.
 */
const SMALL_DOCUMENT_LINES = 100;
const LARGE_DOCUMENT_LINES = 15_000;

/**
 * How long the engine requests must stay unchanged before the page's own warm-ups count as settled.
 *
 * Sized against what it has to separate rather than by feel: the two mount-time warm-ups fetch the
 * same 71 MB file, so the second starts once the first is off the connection — a gap measured in
 * hundreds of milliseconds on a loaded runner, not seconds. Three seconds of silence is comfortably
 * past that, and the wait ends as soon as the silence is reached rather than sleeping for it.
 */
const WARMUP_QUIET_MS = 3000;

/** The target for a short document: the refresh must land within this of the last keystroke. */
const SMALL_DOCUMENT_TARGET_MS = 200;

/**
 * The fixed trailing delay every document waited before the delay was derived, in milliseconds.
 *
 * Written out rather than read from `PREVIEW_DEBOUNCE_MS`: that is today's ceiling, and raising it
 * must fail the large document's check instead of moving the figure it is compared with.
 */
const PREVIOUS_FIXED_DELAY_MS = 500;

/** How long no render may have been requested before a large document counts as settled. */
const RENDER_QUIET_MS = 1000;

/** Where the page keeps the render requests seen since the last keystroke. */
const REQUESTS_KEY = 'previewRenderRequests';

/** The recorded pre-change median for the short document, quoted so a run reports what it improved on. */
const SMALL_DOCUMENT_BASELINE_MS = 509;

/**
 * The widest the schedule's own choice of delay can make two refreshes of one document differ.
 *
 * It may wait anywhere between the floor and the ceiling, so two samples can honestly differ by that
 * much before any render variation is counted.
 */
const DELAY_RANGE_MS = PREVIEW_DEBOUNCE_MS - PREVIEW_ADAPTIVE_MIN_MS;

/**
 * How much of the liveliest sample is allowed as ordinary render-to-render variation on top.
 *
 * Proportional, and that is the point: a machine that renders this document in 400 ms varies by tens
 * of milliseconds between renders, one that takes 2,000 ms varies by hundreds, and a fixed allowance
 * would be either uselessly loose on the first or a guaranteed flake on the second. Half is generous
 * for variation and still far too tight to admit a queued render, which costs a whole extra render.
 */
const RENDER_VARIATION_SHARE = 0.5;

/**
 * Assert that a document's refreshes stayed together, whatever this machine's absolute speed.
 *
 * Both figures come from the same machine, the same document and
 * the same run, so what it measures is the SCHEDULE rather than the hardware: a schedule that let a
 * render queue behind another, or that compounded its delay, separates its samples by more than its
 * own range of choices plus the variation of a render, on any hardware at all.
 *
 * @param samples - Every refresh measured for one document, in milliseconds.
 * @param lines - The document's size, for the failure message.
 */
function expectSamplesHoldTogether(samples: readonly number[], lines: number): void {
  const fastest = Math.min(...samples);
  const slowest = Math.max(...samples);
  const allowance = Math.round(DELAY_RANGE_MS + fastest * RENDER_VARIATION_SHARE);
  expect(
    slowest - fastest,
    `the ${lines}-line document's refreshes ranged from ${fastest} to ${slowest} ms after the last ` +
      `keystroke — a spread of ${slowest - fastest} ms, wider than the ${allowance} ms the schedule ` +
      `could account for (its ${DELAY_RANGE_MS} ms of choice, plus half the ${fastest} ms liveliest ` +
      'sample for render variation), so something is queueing behind something else',
  ).toBeLessThanOrEqual(allowance);
}

/** How many refreshes are timed per document. Odd, so the median is a measured sample and not a mean. */
const SAMPLES_PER_DOCUMENT = 5;

/** Budget for one refresh to land; generous, since a failure to appear at all is a different fault. */
const REFRESH_TIMEOUT_MS = 60_000;

/**
 * A document of roughly `lines` lines, with enough structure that conversion has real work to do.
 *
 * Deliberately the same generator the baseline harness used (`e2e/baseline/preview-baseline.spec.ts`):
 * the figures this spec is compared against were taken on these documents, and comparing against a
 * different document would be comparing two different things.
 *
 * @param lines - How many source lines the document should have.
 * @param marker - Distinguishing text put in the title, so one document is told from the other.
 * @returns The AsciiDoc source.
 */
function sizedDocument(lines: number, marker: string): string {
  const out: string[] = [`= Sized Document ${marker}`, '', `A ${lines}-line document.`, ''];
  let index = 0;
  while (out.length < lines) {
    index += 1;
    out.push(
      `== Section ${index}`,
      '',
      `Prose for section ${index}, long enough that the converter has real text to lay out and`,
      'the paragraph is not a single short line.',
      '',
      '* a bullet',
      '* another bullet',
      '',
      '[source,ruby]',
      '----',
      `def method_${index}(argument)`,
      '  argument * 2',
      'end',
      '----',
      '',
    );
  }
  return `${out.slice(0, lines).join('\n')}\n`;
}

/**
 * The middle of a set of samples: the mean of the two central values for an even count.
 *
 * @param samples - The measured figures.
 * @returns The median, rounded to whole milliseconds.
 */
function medianMs(samples: readonly number[]): number {
  const sorted = samples.toSorted((first, second) => first - second);
  const middle = Math.floor(sorted.length / 2);
  const value = sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
  return Math.round(value);
}

/**
 * Arm an in-page timer that will measure from the LAST keystroke to `needle` appearing in the preview.
 *
 * Both instants are taken by the page itself. Starting the clock in the test process instead would
 * begin it whenever the driver's last `type` call returned, which is some unknown time after the
 * browser handled the keystroke — an interval that is not part of what an author waits for and would
 * quietly flatter every figure here. Recording the keystroke inside the page removes it: the start is
 * the keydown the browser dispatched, and the end is the frame on which the text was on screen.
 *
 * The keydown listener keeps overwriting its instant, so what remains when the text appears is the
 * last keystroke before the refresh — which is the one the trailing delay was measured from.
 *
 * @param page - The page to arm.
 * @param needle - Text that appears only once this refresh has landed.
 */
async function armRefreshTimer(page: Page, needle: string): Promise<void> {
  await page.evaluate(
    (options: { key: string; selector: string; text: string }) => {
      const timing = { lastKeystrokeAt: Number.NaN, shownAt: Number.NaN };
      Reflect.set(globalThis, options.key, timing);

      const onKeyDown = (): void => {
        timing.lastKeystrokeAt = performance.now();
      };
      document.addEventListener('keydown', onKeyDown, true);

      // Sampled per animation frame: what is measured is when the text was painted, which is the only
      // thing an author experiences. A mutation observer would report a DOM change that may not have
      // reached the screen for another frame.
      const watch = (): void => {
        const output = document.querySelector(options.selector);
        if (output?.textContent?.includes(options.text) === true) {
          timing.shownAt = performance.now();
          document.removeEventListener('keydown', onKeyDown, true);
          return;
        }
        requestAnimationFrame(watch);
      };
      requestAnimationFrame(watch);
    },
    { key: TIMER_KEY, selector: OUTPUT_SELECTOR, text: needle },
  );
}

/**
 * Wait for the armed refresh to land and report how long it took from the last keystroke.
 *
 * @param page - The page the timer was armed on.
 * @returns The elapsed milliseconds.
 */
async function readRefreshDelayMs(page: Page): Promise<number> {
  await page.waitForFunction(
    (key: string) => {
      const timing: unknown = Reflect.get(globalThis, key);
      if (typeof timing !== 'object' || timing === null) return false;
      return Number.isFinite(Reflect.get(timing, 'shownAt'));
    },
    TIMER_KEY,
    { timeout: REFRESH_TIMEOUT_MS },
  );
  const elapsed: unknown = await page.evaluate((key: string) => {
    const timing: unknown = Reflect.get(globalThis, key);
    if (typeof timing !== 'object' || timing === null) return Number.NaN;
    return Number(Reflect.get(timing, 'shownAt')) - Number(Reflect.get(timing, 'lastKeystrokeAt'));
  }, TIMER_KEY);
  const value = Number(elapsed);
  expect(Number.isFinite(value), 'the refresh landed but no keystroke was recorded before it').toBe(true);
  return value;
}

/**
 * Type a unique marker at the end of the open document and time the refresh that follows it.
 *
 * @param page - The page to type into.
 * @param needle - The marker, unique to this sample so a previous one cannot satisfy the wait.
 * @returns Milliseconds from the last keystroke to the marker being on screen in the preview.
 */
async function timeOneRefresh(page: Page, needle: string): Promise<number> {
  await editorContent(page).click();
  await page.keyboard.press('Control+End');
  // Armed after the navigation keystrokes, so the recorded start is a keystroke that actually changed
  // the document rather than the one that moved the caret.
  await armRefreshTimer(page, needle);
  await page.keyboard.type(`\n\n${needle}`);
  return readRefreshDelayMs(page);
}

/** One refresh of a large document, split into the wait the schedule chose and everything else. */
interface SettledRefresh {
  /** Milliseconds from the last keystroke to the text being on screen. */
  readonly elapsedMs: number;
  /** The delay the schedule asked for before it requested the render. */
  readonly waitMs: number;
}

/**
 * Record each render the page requests, with the delay of the timer that requested it.
 *
 * The delay is read off the `setTimeout` whose callback posts the document to the render worker, so it
 * is the wait the schedule chose, without the time a busy machine adds before a timer fires.
 *
 * @param page - The page, with its preview already rendered once.
 */
async function recordRenderRequests(page: Page): Promise<void> {
  await page.evaluate((key: string) => {
    const recorded: { waits: number[]; lastAt: number } = { waits: [], lastAt: performance.now() };
    Reflect.set(globalThis, key, recorded);

    let runningTimerDelay = Number.NaN;
    globalThis.setTimeout = new Proxy(globalThis.setTimeout, {
      apply(target, receiver, timerArguments: unknown[]) {
        const [callback, delay, ...rest] = timerArguments;
        if (typeof callback !== 'function') return Reflect.apply(target, receiver, timerArguments);
        const timed = (...callbackArguments: unknown[]): void => {
          runningTimerDelay = Number(delay ?? 0);
          try {
            Reflect.apply(callback, undefined, callbackArguments);
          } finally {
            runningTimerDelay = Number.NaN;
          }
        };
        return Reflect.apply(target, receiver, [timed, delay, ...rest]);
      },
    });
    Worker.prototype.postMessage = new Proxy(Worker.prototype.postMessage, {
      apply(target, receiver, messageArguments: unknown[]) {
        const [message] = messageArguments;
        if (typeof message === 'object' && message !== null && 'requestId' in message && 'content' in message) {
          recorded.waits.push(runningTimerDelay);
          recorded.lastAt = performance.now();
        }
        return Reflect.apply(target, receiver, messageArguments);
      },
    });
    document.addEventListener(
      'keydown',
      () => {
        recorded.waits.length = 0;
      },
      true,
    );
  }, REQUESTS_KEY);
}

/**
 * Time the refresh after one keystroke in a large document that has nothing else in flight.
 *
 * Typing the whole marker cannot measure this. On a slow machine that takes longer than the
 * maximum-wait cap, so a refresh is forced partway and the figure depends on where in the cap's
 * interval the last keystroke happened to fall. All but the marker's last character is therefore put
 * in beforehand, and the page is left to go quiet. Refreshes DURING typing are covered by
 * `preview-refresh-guarantee.spec.ts`.
 *
 * @param page - The page, with {@link recordRenderRequests} already applied.
 * @param marker - Text unique to this sample.
 * @returns How long the refresh took and how much of that the schedule chose to wait.
 */
async function timeSettledRefresh(page: Page, marker: string): Promise<SettledRefresh> {
  await editorContent(page).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText(marker);
  await expect(page.locator(OUTPUT_SELECTOR)).toContainText(marker, { timeout: REFRESH_TIMEOUT_MS });
  await expect(page.locator('[aria-label="up to date"]')).toBeVisible({ timeout: REFRESH_TIMEOUT_MS });
  await page.waitForFunction(
    (options: { key: string; quietMs: number }) => {
      const recorded: unknown = Reflect.get(globalThis, options.key);
      if (typeof recorded !== 'object' || recorded === null) return false;
      return performance.now() - Number(Reflect.get(recorded, 'lastAt')) >= options.quietMs;
    },
    { key: REQUESTS_KEY, quietMs: RENDER_QUIET_MS },
    { timeout: REFRESH_TIMEOUT_MS },
  );

  await armRefreshTimer(page, `${marker}X`);
  await page.keyboard.press('X');
  const elapsedMs = Math.round(await readRefreshDelayMs(page));

  const waits = await page.evaluate((key: string): number[] => {
    const recorded: unknown = Reflect.get(globalThis, key);
    if (typeof recorded !== 'object' || recorded === null) return [];
    const seen: unknown = Reflect.get(recorded, 'waits');
    return Array.isArray(seen) ? seen.map(Number) : [];
  }, REQUESTS_KEY);
  expect(waits, 'one keystroke in a settled document must cost exactly one render').toHaveLength(1);
  const [waitMs] = waits;
  expect(Number.isFinite(waitMs), 'the render was not requested by a timer, so its delay is unknown').toBe(true);
  return { elapsedMs, waitMs: Math.round(waitMs) };
}

/**
 * Measure a large document's refresh several times over.
 *
 * @param page - The page, with {@link recordRenderRequests} already applied.
 * @param label - Distinguishes this set's markers from any other's.
 * @returns Every sample, in the order taken.
 */
async function settledRefreshSamples(page: Page, label: string): Promise<SettledRefresh[]> {
  const samples: SettledRefresh[] = [];
  for (let attempt = 1; attempt <= SAMPLES_PER_DOCUMENT; attempt += 1) {
    samples.push(await timeSettledRefresh(page, `REFRESH-${label}-${attempt}-`));
  }
  return samples;
}

/** Everything in a refresh except the wait: handling the keystroke, rendering, painting. */
function workMs(sample: SettledRefresh): number {
  return sample.elapsedMs - sample.waitMs;
}

/**
 * Assert that a large document's refreshes landed no later than the fixed delay would have let them.
 *
 * Each sample's own work plus the old fixed delay is what that refresh would have taken before, on
 * this machine and at that moment, so the comparison holds on a runner of any speed.
 *
 * @param samples - The refreshes measured.
 * @param style - The preview style, for the report and the failure message.
 */
function expectNoLaterThanFixedDelay(samples: readonly SettledRefresh[], style: string): void {
  const measured = medianMs(samples.map((sample) => sample.elapsedMs));
  const previous = medianMs(samples.map((sample) => workMs(sample) + PREVIOUS_FIXED_DELAY_MS));
  const listed = samples.map((sample) => `${sample.elapsedMs} (waited ${sample.waitMs})`).join(', ');
  report(
    `refresh after last keystroke, ${LARGE_DOCUMENT_LINES} lines, ${style}: ${listed} ms → median ` +
      `${measured} ms (the fixed ${PREVIOUS_FIXED_DELAY_MS} ms delay would have made it ${previous} ms)`,
  );
  expectSamplesHoldTogether(
    samples.map((sample) => sample.elapsedMs),
    LARGE_DOCUMENT_LINES,
  );
  expect(
    measured,
    `the median refresh landed ${measured} ms after the last keystroke in the ${style} style, against ` +
      `${previous} ms for the same work behind the fixed ${PREVIOUS_FIXED_DELAY_MS} ms delay it replaced`,
  ).toBeLessThanOrEqual(previous);
}

/**
 * Measure a document's refresh delay several times over.
 *
 * @param page - The page with the document open and its preview showing.
 * @param label - Distinguishes this document's markers from the other's.
 * @returns Every sample, in the order taken.
 */
async function refreshSamples(page: Page, label: string): Promise<number[]> {
  const samples: number[] = [];
  for (let attempt = 1; attempt <= SAMPLES_PER_DOCUMENT; attempt += 1) {
    samples.push(Math.round(await timeOneRefresh(page, `REFRESH-${label}-${attempt}`)));
  }
  return samples;
}

/**
 * Print a measurement so a run reports what it measured, not merely that it passed.
 *
 * @param line - The line to write, without its newline.
 */
function report(line: string): void {
  process.stdout.write(`\n  ${line}\n`);
}

/**
 * Switch the preview to the Print style and wait until the page it presents is on screen.
 *
 * @param page - The page with the preview open.
 */
async function selectPrintStyle(page: Page): Promise<void> {
  await selectPreviewStyle(page, 'print');
  await expect(page.getByTestId('print-page-viewport')).toBeVisible();
}

test.describe('preview refresh delay after the last keystroke', () => {
  // Wide per-test budget, and serial. These are timing measurements: run beside two other browser
  // workers they would measure contention for this machine and report it as the preview being slow.
  test.describe.configure({ mode: 'serial', timeout: 300_000 });

  test.beforeAll(async () => {
    await ensureTestUser();
  });

  let projectId: string;

  test.beforeEach(async ({ page }) => {
    await signIn(page);
    projectId = await createProject(page, `Preview Delay ${Date.now()}`);
    // Every measurement starts in the Asciidocollab style; the Print ones switch style themselves.
    await setEditorPreferences(page, { previewStyle: 'asciidocollab' });
  });

  test.afterEach(async ({ page }) => {
    // Cleanup first, so a failing reset cannot strand the project (the reset asserts on its requests).
    if (projectId) await cleanupProject(page, projectId);
    // These measurements choose a style, which is stored on the shared account — hand it back rather
    // than leaving every later preview spec rendering in the style the last one picked.
    await resetEditorPreferences(page);
  });

  test('a short document refreshes within a fifth of a second of the last keystroke', async ({ page }) => {
    const name = `size-${SMALL_DOCUMENT_LINES}.adoc`;
    await createAdocFile(
      page,
      projectId,
      name,
      sizedDocument(SMALL_DOCUMENT_LINES, `size-${SMALL_DOCUMENT_LINES}`),
    );
    await openProject(page, projectId);
    await openFile(page, name, /Sized Document/);
    await expect(editorContent(page)).toHaveAttribute('contenteditable', 'true', { timeout: 30_000 });

    await expandPreview(page);
    await expect(page.locator(OUTPUT_SELECTOR)).toContainText(`A ${SMALL_DOCUMENT_LINES}-line document.`, {
      timeout: 60_000,
    });
    // Settle before measuring: the first render of a session pays for the engine's start-up, which is
    // not part of what an author waits for after a keystroke.
    await expect(page.locator('[aria-label="up to date"]')).toBeVisible({ timeout: 60_000 });

    const samples = await refreshSamples(page, String(SMALL_DOCUMENT_LINES));
    const measured = medianMs(samples);
    report(
      `refresh after last keystroke, ${SMALL_DOCUMENT_LINES} lines: ${samples.join(', ')} ms → median ` +
        `${measured} ms (baseline ${SMALL_DOCUMENT_BASELINE_MS} ms, target ≤ ${SMALL_DOCUMENT_TARGET_MS} ms; ` +
        `the delay floor is ${PREVIEW_ADAPTIVE_MIN_MS} ms)`,
    );

    // Read the floor alongside this when it fails. The wait cannot be shorter than the configured
    // floor plus one render plus the paint, so a figure close to the target says the schedule is
    // right and the remaining time is the render; a figure far above it says the schedule is not
    // deriving its delay from what the render actually cost.
    expectSamplesHoldTogether(samples, SMALL_DOCUMENT_LINES);

    // Enforced EVERYWHERE, deliberately. This is the criterion the feature set itself, on a 100-line
    // document whose render is tens of milliseconds on any machine that can run the suite at all — so
    // unlike the large document's refresh, almost none of this figure is hardware. Gating it
    // on the runner once seemed reasonable and was simply wrong: it let a real regression pass on CI
    // while still reporting green.
    expect(
      measured,
      `the median refresh landed ${measured} ms after the last keystroke, against a target of ` +
        `${SMALL_DOCUMENT_TARGET_MS} ms and a recorded ${SMALL_DOCUMENT_BASELINE_MS} ms. The shortest ` +
        `delay the schedule may choose is ${PREVIEW_ADAPTIVE_MIN_MS} ms, so ` +
        `${measured - PREVIEW_ADAPTIVE_MIN_MS} ms of this was the render and the paint`,
    ).toBeLessThanOrEqual(SMALL_DOCUMENT_TARGET_MS);
  });

  test('a very large document refreshes no later than it did before', async ({ page }) => {
    const name = `size-${LARGE_DOCUMENT_LINES}.adoc`;
    await createAdocFile(
      page,
      projectId,
      name,
      sizedDocument(LARGE_DOCUMENT_LINES, `size-${LARGE_DOCUMENT_LINES}`),
    );
    await openProject(page, projectId);
    await openFile(page, name, /Sized Document/);
    await expect(editorContent(page)).toHaveAttribute('contenteditable', 'true', { timeout: 60_000 });

    await expandPreview(page);
    await expect(page.locator(OUTPUT_SELECTOR)).toContainText(`A ${LARGE_DOCUMENT_LINES}-line document.`, {
      timeout: 120_000,
    });
    await expect(page.locator('[aria-label="up to date"]')).toBeVisible({ timeout: 120_000 });

    // A document this expensive earns a wait near the ceiling, which is the delay it always had:
    // making a short document livelier must not have been paid for by making a long one slower.
    await recordRenderRequests(page);
    expectNoLaterThanFixedDelay(
      await settledRefreshSamples(page, String(LARGE_DOCUMENT_LINES)),
      'Asciidocollab',
    );
  });

  // The Print style is held to the SAME limits, deliberately measured the same way on the same
  // documents with the same sample count. Its whole design rests on the preview's appearance being
  // decided by reading a theme rather than by running the renderer — no wasm VM, no PDF — and the
  // only honest way to say that is to measure it against the budget the other styles already meet.
  //
  // Raising a threshold to make these pass would be the regression, not the pass.
  test('a short document refreshes just as promptly under the Print style', async ({ page }) => {
    const name = `print-${SMALL_DOCUMENT_LINES}.adoc`;
    await createAdocFile(
      page,
      projectId,
      name,
      sizedDocument(SMALL_DOCUMENT_LINES, `size-${SMALL_DOCUMENT_LINES}`),
    );
    await openProject(page, projectId);
    await openFile(page, name, /Sized Document/);
    await expect(editorContent(page)).toHaveAttribute('contenteditable', 'true', { timeout: 30_000 });

    await expandPreview(page);
    await expect(page.locator(OUTPUT_SELECTOR)).toContainText(`A ${SMALL_DOCUMENT_LINES}-line document.`, {
      timeout: 60_000,
    });
    await selectPrintStyle(page);
    await expect(page.locator('[aria-label="up to date"]')).toBeVisible({ timeout: 60_000 });

    const samples = await refreshSamples(page, `print-${SMALL_DOCUMENT_LINES}`);
    const measured = medianMs(samples);
    report(
      `refresh after last keystroke, ${SMALL_DOCUMENT_LINES} lines, Print style: ${samples.join(', ')} ` +
        `ms → median ${measured} ms (target ≤ ${SMALL_DOCUMENT_TARGET_MS} ms, the same target the ` +
        `other styles meet)`,
    );

    expectSamplesHoldTogether(samples, SMALL_DOCUMENT_LINES);
    expect(
      measured,
      `the median refresh landed ${measured} ms after the last keystroke under the Print style, ` +
        `against the ${SMALL_DOCUMENT_TARGET_MS} ms target the other two styles are held to. ` +
        `Resolving a theme is a YAML parse and about a hundred key reads, memoised on the theme's ` +
        `own text — if this is over, something on the keystroke path is doing more than that`,
    ).toBeLessThanOrEqual(SMALL_DOCUMENT_TARGET_MS);
  });

  test('a very large document refreshes no later under the Print style', async ({ page }) => {
    const name = `print-${LARGE_DOCUMENT_LINES}.adoc`;
    await createAdocFile(
      page,
      projectId,
      name,
      sizedDocument(LARGE_DOCUMENT_LINES, `size-${LARGE_DOCUMENT_LINES}`),
    );
    await openProject(page, projectId);
    await openFile(page, name, /Sized Document/);
    await expect(editorContent(page)).toHaveAttribute('contenteditable', 'true', { timeout: 60_000 });

    await expandPreview(page);
    await expect(page.locator(OUTPUT_SELECTOR)).toContainText(`A ${LARGE_DOCUMENT_LINES}-line document.`, {
      timeout: 120_000,
    });
    await expect(page.locator('[aria-label="up to date"]')).toBeVisible({ timeout: 120_000 });
    await recordRenderRequests(page);
    const otherStyle = await settledRefreshSamples(page, `plain-${LARGE_DOCUMENT_LINES}`);

    await selectPrintStyle(page);
    await expect(page.locator('[aria-label="up to date"]')).toBeVisible({ timeout: 120_000 });
    const samples = await settledRefreshSamples(page, `print-${LARGE_DOCUMENT_LINES}`);
    expectNoLaterThanFixedDelay(samples, 'Print');

    // The wait says nothing about what the style itself costs, so the rest of the refresh is held to
    // what the same page needed in the other style a moment earlier.
    const work = medianMs(samples.map((sample) => workMs(sample)));
    const otherWork = medianMs(otherStyle.map((sample) => workMs(sample)));
    const allowance = Math.round(otherWork * (1 + RENDER_VARIATION_SHARE));
    report(`work per refresh, ${LARGE_DOCUMENT_LINES} lines: Print ${work} ms, Asciidocollab ${otherWork} ms`);
    expect(
      work,
      `a refresh cost ${work} ms besides its wait in the Print style, against ${otherWork} ms in the ` +
        'Asciidocollab style for the same document on the same page',
    ).toBeLessThanOrEqual(allowance);
  });

  test('nothing on the Print style’s path boots a render engine of its own', async ({ page }) => {
    // The claim behind the budget above: the appearance is READ from a theme, never rendered. A wasm
    // engine fetched on this path would be the one cost no amount of memoisation could hide, and it
    // would show up here as a request rather than as a slow sample.
    //
    // Recorded from before the page exists, because the project editor boots engines of its own that
    // have nothing to do with this: `usePdfExport` and `usePdfPreview` are both called unconditionally
    // (project-editor-layout.tsx:744 and :1048) and each creates a worker on mount and warms it, so
    // every project page fetches the 71 MB engine twice before any style is chosen. Listening only
    // from just before the style is selected caught whichever of those two was still starting — the
    // second is queued behind the first — and reported a mount-time warm-up as something the Print
    // path had done. It passed on a fast machine and failed on a CI runner, which is the signature of
    // a window that opens too late rather than of a page that behaves differently.
    const engineRequests: string[] = [];
    page.on('request', (request) => {
      if (/\.wasm(\?|$)/.test(request.url())) engineRequests.push(request.url());
    });

    const name = `print-engine-${SMALL_DOCUMENT_LINES}.adoc`;
    await createAdocFile(
      page,
      projectId,
      name,
      sizedDocument(SMALL_DOCUMENT_LINES, `size-${SMALL_DOCUMENT_LINES}`),
    );
    await openProject(page, projectId);
    await openFile(page, name, /Sized Document/);
    await expandPreview(page);
    await expect(page.locator(OUTPUT_SELECTOR)).toContainText(`A ${SMALL_DOCUMENT_LINES}-line document.`, {
      timeout: 60_000,
    });

    // Wait for the page's own warm-ups to go quiet, so what follows is attributable to the style and
    // to nothing else. The signal is the absence of a NEW engine request for a while, which is the
    // only thing that says the mount-time boots have all started — a fixed sleep would be the same
    // guess that made this fail.
    let lastCount = -1;
    let lastChangeAt = Date.now();
    await expect
      .poll(
        () => {
          if (engineRequests.length !== lastCount) {
            lastCount = engineRequests.length;
            lastChangeAt = Date.now();
          }
          return Date.now() - lastChangeAt;
        },
        { timeout: 120_000, intervals: [250] },
      )
      .toBeGreaterThanOrEqual(WARMUP_QUIET_MS);

    // The readiness signal has to have had something to wait for. Without this the whole test passes
    // trivially on a page that fetched no engine at all — a build with the engine missing, a warm-up
    // that silently stopped being posted — and would go on reporting that the Print style boots
    // nothing while proving only that nothing boots anything.
    expect(
      engineRequests.length,
      'the project page boots its own engines at mount, which is what this test has to see settle first',
    ).toBeGreaterThan(0);

    const beforePrint = engineRequests.length;
    await selectPrintStyle(page);
    await timeOneRefresh(page, 'PRINT-NO-ENGINE');
    const causedByPrint = engineRequests.slice(beforePrint);
    expect(causedByPrint, `the Print style fetched ${causedByPrint.join(', ')}`).toEqual([]);
  });
});
