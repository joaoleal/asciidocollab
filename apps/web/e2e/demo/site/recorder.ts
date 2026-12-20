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

/** Size of every recorded page, in CSS pixels. */
export const PAGE_SIZE = { width: 1280, height: 800 };

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
/** The video project: the narration script, its audio, and where footage and timelines go. */
export const VIDEO_ROOT = path.join(REPO_ROOT, 'site/video');
const PUBLIC_ROOT = path.join(VIDEO_ROOT, 'build/public');
const FRAMES_ROOT = path.join(VIDEO_ROOT, 'build/frames');

/** Pause after a narration line before the next step starts. */
const AFTER_LINE_MS = 700;

/** The narration script, shared with the editor. */
interface Script {
  readonly clips: Record<string, { readonly title: string; readonly steps: readonly { readonly id: string; readonly caption: string }[] }>;
}

/** How the frame is laid out during a step. */
export type Layout = { readonly kind: 'single'; readonly actor: string } | { readonly kind: 'split'; readonly actors: readonly [string, string] };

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
  wallMs: number;
  file: string;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const random = (low: number, high: number) => low + Math.random() * (high - low);

/** One recorded person: their window, its screencast, and their pointer. */
export class Actor {
  private readonly frames: Frame[] = [];
  private screencast: CDPSession | undefined;
  private position = { x: PAGE_SIZE.width / 2, y: PAGE_SIZE.height / 2 };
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
  ) {}

  private get frameDirectory(): string {
    return path.join(FRAMES_ROOT, this.clip.name, this.slug);
  }

  /** File-safe form of the person's name. */
  get slug(): string {
    return this.name.normalize('NFD').replaceAll(/[^A-Za-z]+/g, '-').toLowerCase();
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
      const file = path.join(this.frameDirectory, `${String(this.frames.length).padStart(6, '0')}.jpg`);
      writeFileSync(file, Buffer.from(event.data, 'base64'));
      this.frames.push({ wallMs: (event.metadata.timestamp ?? Date.now() / 1000) * 1000, file });
      session.send('Page.screencastFrameAck', { sessionId: event.sessionId }).catch(() => undefined);
    });
    await session.send('Page.startScreencast', {
      format: 'jpeg',
      quality: 92,
      maxWidth: PAGE_SIZE.width * 2,
      maxHeight: PAGE_SIZE.height * 2,
      everyNthFrame: 1,
    });
    this.screencast = session;
  }

  /**
   * Stops capturing and encodes the frames into constant-rate footage.
   *
   * @param untilWallMs - Wall-clock time the footage must last until.
   * @returns The footage's file name and how much of it lies before the clip's start.
   */
  async finishCapture(untilWallMs: number): Promise<{ video: string; trimMs: number }> {
    await this.screencast?.send('Page.stopScreencast').catch(() => undefined);
    if (this.frames.length === 0) throw new Error(`No frames were captured for ${this.name}.`);
    const lines: string[] = [];
    this.frames.forEach((frame, index) => {
      const next = this.frames[index + 1]?.wallMs ?? untilWallMs;
      lines.push(`file '${frame.file}'`, `duration ${Math.max(0.001, (next - frame.wallMs) / 1000).toFixed(4)}`);
    });
    lines.push(`file '${this.frames[this.frames.length - 1].file}'`);
    const list = path.join(this.frameDirectory, 'frames.txt');
    writeFileSync(list, `${lines.join('\n')}\n`);
    const video = `${this.slug}.mp4`;
    const output = path.join(this.clip.outputDirectory, video);
    execFileSync('ffmpeg', [
      '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list,
      '-vf', 'fps=30,format=yuv420p', '-c:v', 'libx264', '-crf', '14', '-preset', 'slow', output,
    ]);
    return { video, trimMs: Math.max(0, this.clip.zeroWallMs - this.frames[0].wallMs) };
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
   * Moves the pointer to a page coordinate along a curved, eased path.
   *
   * @param destination - Where to stop, in CSS pixels.
   */
  async glide(destination: { x: number; y: number }): Promise<void> {
    const distance = Math.hypot(destination.x - this.position.x, destination.y - this.position.y);
    if (distance < 2) return;
    const durationMs = Math.min(1100, 380 + distance * 0.55);
    // About one point per 16 ms: each move is a round trip to the browser, and the editor interpolates
    // between samples anyway.
    const curve = ghostPath(this.position, destination);
    const wanted = Math.max(8, Math.round(durationMs / 16));
    const points = Array.from({ length: wanted }, (_, index) => curve[Math.round((index / (wanted - 1)) * (curve.length - 1))]);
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
    const point = await this.moveTo(target);
    for (const key of options.modifiers ?? []) await this.page.keyboard.down(key);
    await this.page.mouse.down();
    this.clicks.push({ t: this.clip.now(), x: point.x, y: point.y });
    await sleep(random(70, 120));
    await this.page.mouse.up();
    for (const key of options.modifiers ?? []) await this.page.keyboard.up(key);
    await sleep(random(350, 500));
  }

  /**
   * Types `text` with a human rhythm: uneven keystrokes, a longer pause after words and lines.
   *
   * @param text - What to type; `\n` presses Enter.
   */
  async type(text: string): Promise<void> {
    for (const character of text) {
      if (character === '\n') await this.page.keyboard.press('Enter');
      else await this.page.keyboard.type(character);
      const pause = character === '\n' ? random(260, 420) : /[\s.,;:]/.test(character) ? random(110, 200) : random(45, 105);
      await sleep(pause);
    }
    await sleep(350);
  }

  /**
   * Has the editor zoom on `target` from now until `holdMs` after `action` finishes.
   *
   * @param target - Region to zoom on.
   * @param action - What happens there.
   * @param holdMs - How long to stay zoomed after it.
   */
  async focusOn(target: Locator, action: () => Promise<void>, holdMs = 900): Promise<void> {
    const box = await target.boundingBox();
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
  private readonly script: Script;
  private readonly durations: Record<string, Record<string, number>>;

  /**
   * @param name - The clip's id in `site/video/script.json`.
   */
  constructor(
    /** The clip's id in `site/video/script.json`. */
    readonly name: string,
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
    return Date.now() - this.zeroWallMs;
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
      viewport: PAGE_SIZE,
      deviceScaleFactor: 2,
      colorScheme: 'light',
    });
    const page = await context.newPage();
    await page.goto(url);
    const actor = new Actor(this, name, context, page);
    this.actors.push(actor);
    return actor;
  }

  /** Starts every window's capture and then the clip's clock, a moment later so no window starts mid-frame. */
  async start(): Promise<void> {
    for (const actor of this.actors) await actor.startCapture();
    await sleep(1200);
    this.zeroWallMs = Date.now();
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
    await action();
    const due = startMs + lineMs + AFTER_LINE_MS;
    if (this.now() < due) await sleep(due - this.now());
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
    await action();
    this.steps.push({ id, startMs, endMs: this.now(), layout, caption: '', audio: null });
  }

  /** Stops every capture, encodes the footage and writes the timeline the editor reads. */
  async finish(): Promise<void> {
    await sleep(800);
    const endWall = Date.now();
    const actors = [];
    for (const actor of this.actors) actors.push({ name: actor.name, ...(await actor.finishCapture(endWall)) });
    const timeline = {
      clip: this.name,
      title: this.script.clips[this.name]?.title ?? this.name,
      durationMs: endWall - this.zeroWallMs,
      actors,
      steps: this.steps,
      pointers: this.actors.map((actor) => ({ actor: actor.name, samples: actor.samples, clicks: actor.clicks })),
      focus: this.focus,
    };
    writeFileSync(path.join(this.outputDirectory, 'timeline.json'), `${JSON.stringify(timeline, null, 2)}\n`);
    for (const actor of this.actors) await actor.context.close();
  }
}
