import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Browser, BrowserContext, CDPSession, Locator, Page } from '@playwright/test';
import { path as ghostPath } from 'ghost-cursor';

/**
 * Records the website's demo clips. Each person on screen gets their own browser window, captured
 * frame by frame at twice the page size through the DevTools screencast, so the editor can zoom in
 * without blur. Nothing is drawn into the page: the recorder logs where the pointer went, when each
 * step started and ended, and which region to zoom on, and `site/video/editor` turns that log and the
 * footage into the finished clip.
 */

/** Size of a recorded page, in CSS pixels, unless its clip asks for another. */
export const PAGE_SIZE = { width: 1280, height: 800 };

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
/** The video project: the narration script, its audio, and where footage and timelines go. */
export const VIDEO_ROOT = path.join(REPO_ROOT, 'site/video');
const PUBLIC_ROOT = path.join(VIDEO_ROOT, 'build/public');
const FRAMES_ROOT = path.join(VIDEO_ROOT, 'build/frames');

/** How long the windows are captured before the clip's clock starts. */
const WARM_UP_MS = 2000;

/** Pause after a narration line before the next step starts. */
const AFTER_LINE_MS = 700;

/** The narration script, shared with the editor. */
interface Script {
  readonly clips: Record<string, { readonly title: string; readonly steps: readonly { readonly id: string; readonly caption: string }[] }>;
}

/** A rectangle of a recorded page, in CSS pixels. */
export interface Area {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * How the frame is laid out during a step. Two windows side by side show only the `view` area of their
 * pages, so their text stays large enough to read; without one they show the whole page.
 */
export type Layout =
  | { readonly kind: 'single'; readonly actor: string }
  | { readonly kind: 'split'; readonly actors: readonly [string, string]; readonly view?: Area };

interface Sample {
  t: number;
  x: number;
  y: number;
}

interface StepRecord {
  id: string;
  startMs: number;
  endMs: number;
  layout: Layout;
  caption: string;
  audio: string | null;
}

interface FocusRecord {
  actor: string;
  from: number;
  until: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Frame {
  /** When the frame was drawn, on the clip's clock. */
  t: number;
  file: string;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const random = (low: number, high: number) => low + Math.random() * (high - low);

/** What must never be on screen: checker marks, error messages, warning notes and diagnostics. */
const WARNINGS = [
  '.cm-lintRange',
  '.cm-lint-marker',
  '[role="alert"]',
  '[aria-label="PDF export diagnostics"]',
  '[class*="border-destructive"]',
  '[class*="bg-destructive/"]',
  '[role="status"][class*="--warning-bg"]',
].join(', ');

/**
 * What a window shows that must never be on screen.
 *
 * @param page - The window.
 * @returns One line for each warning, or none.
 */
export async function warningsOn(page: Page): Promise<string[]> {
  return page
    .evaluate((selector) => [...document.querySelectorAll(selector)]
      .filter((element) => {
        const box = element.getBoundingClientRect();
        return box.width > 0 && box.height > 0 && box.bottom > 0 && box.top < innerHeight && element.checkVisibility();
      })
      .map((element) => `${element.className.toString().slice(0, 60)}: ${(element.textContent ?? '').slice(0, 300)}`), WARNINGS)
    // The window is between two pages: there is nothing to read, and the next check covers it.
    .catch(() => []);
}

/** How often a window on screen is checked for warnings. */
const GUARD_EVERY_MS = 400;

/** How long a person pauses after a keystroke: longest after a line, longer after a word. */
function pauseAfter(character: string): number {
  if (character === '\n') return random(260, 420);
  return /[\s.,;:]/.test(character) ? random(110, 200) : random(45, 105);
}

/** One recorded person: their window, its screencast, and their pointer. */
export class Actor {
  private readonly frames: Frame[] = [];
  private captured = 0;
  private screencast: CDPSession | undefined;
  private position: { x: number; y: number };
  readonly samples: Sample[] = [];
  readonly clicks: Sample[] = [];

  /**
   * @param clip - The clip this window belongs to.
   * @param name - The person's name, as shown under a split layout.
   * @param context - The person's signed-in browser context.
   * @param page - The window that is recorded.
   */
  constructor(
    private readonly clip: Clip,
    /** The person's name, as shown under a split layout. */
    readonly name: string,
    /** The person's signed-in browser context. */
    readonly context: BrowserContext,
    /** The window that is recorded. */
    readonly page: Page,
  ) {
    this.position = { x: clip.page.width / 2, y: clip.page.height / 2 };
  }

  private get frameDirectory(): string {
    return path.join(FRAMES_ROOT, this.clip.name, this.slug);
  }

  /** File-safe form of the person's name. */
  get slug(): string {
    return this.name.normalize('NFD').replaceAll(/[\u0300-\u036F]/g, '').replaceAll(/[^A-Za-z]+/g, '-').toLowerCase();
  }

  /**
   * Starts capturing frames. Frames arrive only when the page changes; the gaps are filled when the
   * footage is assembled.
   */
  async startCapture(): Promise<void> {
    rmSync(this.frameDirectory, { recursive: true, force: true });
    mkdirSync(this.frameDirectory, { recursive: true });
    const session = await this.context.newCDPSession(this.page);
    session.on('Page.screencastFrame', (event) => {
      const file = path.join(this.frameDirectory, `${String(this.captured++).padStart(6, '0')}.jpg`);
      writeFileSync(file, Buffer.from(event.data, 'base64'));
      const t = this.clip.at((event.metadata.timestamp ?? Date.now() / 1000) * 1000);
      if (t !== null) this.frames.push({ t, file });
      session.send('Page.screencastFrameAck', { sessionId: event.sessionId }).catch(() => undefined);
    });
    await session.send('Page.startScreencast', {
      format: 'jpeg',
      quality: 92,
      maxWidth: this.clip.page.width * 2,
      maxHeight: this.clip.page.height * 2,
      everyNthFrame: 1,
    });
    this.screencast = session;
  }

  /**
   * Has the page draw one more frame, so the footage shows its state now.
   */
  async refresh(): Promise<void> {
    await this.page.evaluate(() => new Promise<void>((resolve) => {
      const speck = document.createElement('div');
      speck.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;background:rgb(0 0 0 / 1%);z-index:9999';
      document.body.append(speck);
      requestAnimationFrame(() => requestAnimationFrame(() => { speck.remove(); resolve(); }));
    })).catch(() => undefined);
    await sleep(80);
  }

  /**
   * Stops capturing and encodes the frames into constant-rate footage.
   *
   * @param until - Time on the clip's clock the footage must last until.
   * @returns The footage's file name and how much of it lies before the clip's start.
   */
  async finishCapture(until: number): Promise<{ video: string; trimMs: number }> {
    await this.screencast?.send('Page.stopScreencast').catch(() => undefined);
    if (this.frames.length === 0) throw new Error(`No frames were captured for ${this.name}.`);
    const lines: string[] = [];
    // A first frame that came after the clip's start is shown from the start, so the footage keeps the
    // clip's clock.
    const first = this.frames[0];
    if (first.t > 0) lines.push(`file '${first.file}'`, `duration ${(first.t / 1000).toFixed(4)}`);
    for (const [index, frame] of this.frames.entries()) {
      const next = this.frames[index + 1]?.t ?? until;
      lines.push(`file '${frame.file}'`, `duration ${Math.max(0.001, (next - frame.t) / 1000).toFixed(4)}`);
    }
    lines.push(`file '${this.frames.at(-1)?.file}'`);
    const list = path.join(this.frameDirectory, 'frames.txt');
    writeFileSync(list, `${lines.join('\n')}\n`);
    const video = `${this.slug}.mp4`;
    const output = path.join(this.clip.outputDirectory, video);
    execFileSync('ffmpeg', [
      '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list,
      '-vf', 'fps=30,format=yuv420p', '-c:v', 'libx264', '-crf', '14', '-preset', 'slow', output,
    ]);
    return { video, trimMs: Math.max(0, -this.frames[0].t) };
  }

  /**
   * The warnings showing in this window now.
   *
   * @returns One description per warning on screen.
   */
  async warnings(): Promise<string[]> {
    const found = await warningsOn(this.page);
    return found.map((warning) => `${this.name}: ${warning}`);
  }

  /**
   * Moves the pointer to a point on `target` along a curved, eased path, the way a hand moves a mouse.
   *
   * @param target - Element to move to.
   * @returns The point the pointer stopped at.
   */
  async moveTo(target: Locator): Promise<{ x: number; y: number }> {
    await target.scrollIntoViewIfNeeded();
    const box = await target.boundingBox();
    if (!box) throw new Error(`Cannot point at an element that has no box: ${target.toString()}`);
    const destination = {
      x: box.x + box.width * random(0.4, 0.6),
      y: box.y + box.height * random(0.4, 0.6),
    };
    await this.glide(destination);
    return destination;
  }

  /**
   * Moves the pointer to a page coordinate along an eased path, curved unless asked otherwise.
   *
   * @param destination - Where to stop, in CSS pixels.
   * @param options - `straight` for a drag: a curve would select the lines it strays over.
   */
  async glide(destination: { x: number; y: number }, options: { straight?: boolean } = {}): Promise<void> {
    const distance = Math.hypot(destination.x - this.position.x, destination.y - this.position.y);
    if (distance < 2) return;
    const durationMs = Math.min(1100, 380 + distance * 0.55);
    // About one point per 16 ms: each move is a round trip to the browser, and the editor interpolates
    // between samples anyway.
    const start = this.position;
    const curve = ghostPath(start, destination);
    const wanted = Math.max(8, Math.round(durationMs / 16));
    const points = Array.from({ length: wanted }, (_, index) => {
      const share = index / (wanted - 1);
      if (options.straight) return { x: start.x + (destination.x - start.x) * share, y: start.y + (destination.y - start.y) * share };
      return curve[Math.round(share * (curve.length - 1))];
    });
    const started = Date.now();
    for (let index = 0; index < points.length; index++) {
      const progress = (index + 1) / points.length;
      const eased = progress < 0.5 ? 2 * progress * progress : 1 - Math.pow(-2 * progress + 2, 2) / 2;
      const due = started + eased * durationMs;
      const wait = due - Date.now();
      if (wait > 0) await sleep(wait);
      const point = points[index];
      await this.page.mouse.move(point.x, point.y);
      this.samples.push({ t: this.clip.now(), x: point.x, y: point.y });
    }
    await this.page.mouse.move(destination.x, destination.y);
    this.samples.push({ t: this.clip.now(), x: destination.x, y: destination.y });
    this.position = destination;
    await sleep(random(140, 220));
  }

  /**
   * Moves to `target` and clicks it, holding the button like a person does.
   *
   * @param target - Element to click.
   * @param options - `modifiers` to hold during the click.
   */
  async click(target: Locator, options: { modifiers?: ('Control' | 'Shift')[] } = {}): Promise<void> {
    await this.press(await this.moveTo(target), options.modifiers ?? []);
  }

  /**
   * Moves to `target` and shows a click on it without pressing: for a click whose result loads for a
   * while, made inside the `cut` that follows.
   *
   * @param target - Element to point at.
   */
  async showClick(target: Locator): Promise<void> {
    const point = await this.moveTo(target);
    this.clicks.push({ t: this.clip.now(), ...point });
    await sleep(random(300, 400));
  }

  /**
   * Moves to a page coordinate and clicks there.
   *
   * @param point - Where to click, in CSS pixels.
   * @param options - `modifiers` to hold during the click.
   */
  async clickAt(point: { x: number; y: number }, options: { modifiers?: ('Control' | 'Shift')[] } = {}): Promise<void> {
    await this.glide(point);
    await this.press(point, options.modifiers ?? []);
  }

  /** Presses and releases the mouse button at `point`, where the pointer already is. */
  private async press(point: { x: number; y: number }, modifiers: readonly ('Control' | 'Shift')[]): Promise<void> {
    for (const key of modifiers ?? []) await this.page.keyboard.down(key);
    await this.page.mouse.down();
    this.clicks.push({ t: this.clip.now(), x: point.x, y: point.y });
    await sleep(random(70, 120));
    await this.page.mouse.up();
    for (const key of modifiers) await this.page.keyboard.up(key);
    await sleep(random(350, 500));
  }

  /**
   * Types `text` with a human rhythm: uneven keystrokes, a longer pause after words and lines.
   *
   * @param text - What to type; `\n` presses Enter.
   */
  async type(text: string): Promise<void> {
    for (const character of text) {
      await (character === '\n' ? this.page.keyboard.press('Enter') : this.page.keyboard.type(character));
      await sleep(pauseAfter(character));
    }
    await sleep(350);
  }

  /**
   * Has the editor zoom on `target` from now until `holdMs` after `action` finishes.
   *
   * @param target - Element or area of the page to zoom on.
   * @param action - What happens there.
   * @param holdMs - How long to stay zoomed after it.
   */
  async focusOn(target: Locator | Area, action: () => Promise<void>, holdMs = 900): Promise<void> {
    const box = 'boundingBox' in target ? await target.boundingBox() : target;
    const from = this.clip.now();
    await action();
    await sleep(holdMs);
    if (box) {
      this.clip.focus.push({ actor: this.name, from, until: this.clip.now(), x: box.x, y: box.y, width: box.width, height: box.height });
    }
  }
}

/** One clip being recorded: its people, its steps, and the clock they share. */
export class Clip {
  readonly actors: Actor[] = [];
  readonly steps: StepRecord[] = [];
  readonly focus: FocusRecord[] = [];
  /** Wall-clock time the clip starts. */
  zeroWallMs = 0;
  private captureWallMs = 0;
  /** Spans of waiting removed from the clip, in wall-clock time. */
  private readonly cuts: { from: number; until: number }[] = [];
  private readonly seenWarnings = new Set<string>();
  private readonly script: Script;
  private readonly durations: Record<string, Record<string, number>>;

  /**
   * @param name - The clip's id in `site/video/script.json`.
   * @param page - Size of every window in the clip, in CSS pixels.
   */
  constructor(
    /** The clip's id in `site/video/script.json`. */
    readonly name: string,
    /** Size of every window in the clip, in CSS pixels. */
    readonly page: { readonly width: number; readonly height: number } = PAGE_SIZE,
  ) {
    this.script = JSON.parse(readFileSync(path.join(VIDEO_ROOT, 'script.json'), 'utf8'));
    this.durations = JSON.parse(readFileSync(path.join(VIDEO_ROOT, 'build/audio/durations.json'), 'utf8'));
    rmSync(this.outputDirectory, { recursive: true, force: true });
    mkdirSync(this.outputDirectory, { recursive: true });
  }

  /** Where this clip's footage and timeline go. */
  get outputDirectory(): string {
    return path.join(PUBLIC_ROOT, this.name);
  }

  /**
   * Milliseconds since the clip started.
   *
   * @returns Elapsed time on the clip's clock.
   */
  now(): number {
    const now = Date.now();
    return this.at(now) ?? now - this.zeroWallMs - this.removedBefore(now);
  }

  /**
   * A wall-clock time on the clip's clock.
   *
   * @param wallMs - The wall-clock time.
   * @returns The time in the clip, or null when that moment was cut out of it.
   */
  at(wallMs: number): number | null {
    // Capture starts before the clip does: until then, the clock counts down to a start that is not set.
    if (this.zeroWallMs === 0) return wallMs - this.captureWallMs - WARM_UP_MS;
    if (this.cuts.some((cut) => wallMs >= cut.from && wallMs < cut.until)) return null;
    return wallMs - this.zeroWallMs - this.removedBefore(wallMs);
  }

  private removedBefore(wallMs: number): number {
    return this.cuts.reduce((sum, cut) => sum + Math.max(0, Math.min(wallMs, cut.until) - cut.from), 0);
  }

  /**
   * Waits for something slow without showing the wait: the clip jumps from before it to after it.
   *
   * @param wait - What to wait for.
   */
  async cut(wait: () => Promise<unknown>): Promise<void> {
    const cut = { from: Date.now(), until: Number.POSITIVE_INFINITY };
    this.cuts.push(cut);
    await wait();
    cut.until = Date.now();
    // The next frame may only come with the next change on screen, so ask for one: what the wait led to
    // must be in the footage from here on.
    await Promise.all(this.actors.map((actor) => actor.refresh()));
  }

  /** Watches the windows on screen for warnings until `done` resolves. */
  private async guard(layout: Layout, done: Promise<void>): Promise<void> {
    const names = layout.kind === 'single' ? [layout.actor] : layout.actors;
    const onScreen = this.actors.filter((actor) => names.includes(actor.name));
    let running = true;
    const stop = () => { running = false; };
    void done.then(stop, stop);
    while (running) {
      const cutting = this.at(Date.now()) === null;
      const found = await Promise.all(onScreen.map((actor) => actor.warnings()));
      if (!cutting) for (const warning of found.flat()) this.seenWarnings.add(`at ${(this.now() / 1000).toFixed(1)} s, ${warning}`);
      await sleep(GUARD_EVERY_MS);
    }
  }

  /**
   * Opens a recorded window for a person, signed in with the cookies in `storageState`.
   *
   * @param browser - Browser to open the window in.
   * @param name - The person's name.
   * @param storageState - Path of the person's saved session.
   * @param url - Page to open.
   * @returns The recorded person.
   */
  async addActor(browser: Browser, name: string, storageState: string, url: string): Promise<Actor> {
    const context = await browser.newContext({
      storageState,
      // The window's own size and scale, set by the launch arguments: the screencast captures at 1x
      // when the scale is emulated.
      viewport: null,
      colorScheme: 'light',
    });
    const page = await context.newPage();
    if (this.page !== PAGE_SIZE) {
      const session = await context.newCDPSession(page);
      const { windowId } = await session.send('Browser.getWindowForTarget');
      await session.send('Browser.setWindowBounds', { windowId, bounds: { width: this.page.width, height: this.page.height } });
      await page.waitForFunction((width) => innerWidth === width, this.page.width);
      await session.detach();
    }
    const window = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, scale: devicePixelRatio }));
    if (window.width !== this.page.width || window.height !== this.page.height || window.scale !== 2) {
      throw new Error(`The recorded window is ${window.width}x${window.height} at ${window.scale}x, not ${this.page.width}x${this.page.height} at 2x.`);
    }
    await page.goto(url);
    const actor = new Actor(this, name, context, page);
    this.actors.push(actor);
    return actor;
  }

  /** Starts every window's capture and then the clip's clock, a moment later so no window starts mid-frame. */
  async start(): Promise<void> {
    this.captureWallMs = Date.now();
    for (const actor of this.actors) await actor.startCapture();
    await sleep(Math.max(0, this.captureWallMs + WARM_UP_MS - Date.now()));
    this.zeroWallMs = this.captureWallMs + WARM_UP_MS;
    await sleep(600);
  }

  /**
   * Runs one storyboard step and holds it until its narration line has finished.
   *
   * @param id - Step id in the script, e.g. `s2`.
   * @param layout - How the frame is laid out during the step.
   * @param action - What happens on screen.
   */
  async step(id: string, layout: Layout, action: () => Promise<void>): Promise<void> {
    const definition = this.script.clips[this.name]?.steps.find((step) => step.id === id);
    const lineMs = (this.durations[this.name]?.[id] ?? 0) * 1000;
    const startMs = this.now();
    // The hold until the line ends is footage too, so it is watched as well.
    const held = action().then(async () => {
      const due = startMs + lineMs + AFTER_LINE_MS;
      if (this.now() < due) await sleep(due - this.now());
    });
    await this.guard(layout, held);
    await held;
    this.steps.push({
      id,
      startMs,
      endMs: this.now(),
      layout,
      caption: definition?.caption ?? '',
      audio: definition ? `audio/${this.name}/${id}.wav` : null,
    });
  }

  /**
   * Holds the frame without a step, e.g. the music-only hero.
   *
   * @param id - Name for the span.
   * @param layout - How the frame is laid out.
   * @param action - What happens on screen.
   */
  async scene(id: string, layout: Layout, action: () => Promise<void>): Promise<void> {
    const startMs = this.now();
    const running = action();
    await this.guard(layout, running);
    await running;
    this.steps.push({ id, startMs, endMs: this.now(), layout, caption: '', audio: null });
  }

  /**
   * Stops every capture, encodes the footage and writes the timeline the editor reads. A clip that
   * showed a warning gets no timeline, so the editor cannot render it.
   */
  async finish(): Promise<void> {
    const tail = sleep(800);
    const last = this.steps.at(-1);
    if (last) await this.guard(last.layout, tail);
    await tail;
    const end = this.now();
    const actors = [];
    for (const actor of this.actors) actors.push({ name: actor.name, ...(await actor.finishCapture(end)) });
    const timeline = {
      clip: this.name,
      title: this.script.clips[this.name]?.title ?? this.name,
      durationMs: end,
      page: this.page,
      actors,
      steps: this.steps,
      pointers: this.actors.map((actor) => ({ actor: actor.name, samples: actor.samples, clicks: actor.clicks })),
      focus: this.focus,
    };
    for (const actor of this.actors) await actor.context.close();
    const timelineFile = path.join(this.outputDirectory, 'timeline.json');
    if (this.seenWarnings.size > 0) {
      rmSync(timelineFile, { force: true });
      throw new Error(`The clip shows warnings, so it cannot be used:\n${[...this.seenWarnings].join('\n')}`);
    }
    writeFileSync(timelineFile, `${JSON.stringify(timeline, null, 2)}\n`);
  }
}
