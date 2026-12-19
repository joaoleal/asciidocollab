import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test as base, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { signIn } from '../helpers/test-project';
import { ensureTestUser } from '../helpers/test-user';
import { resetEditorPreferences } from '../helpers/editor-preferences';

/**
 * Narrated, paced demo recording for feature reviews.
 *
 * Each demo test gets TWO browser contexts signed in as the same user: `setup`, which is never
 * recorded and does the preparation a viewer should not have to sit through, and `page`, which is
 * recorded to video and shows only the feature itself. The recorded page carries an overlay with a
 * caption bar and a visible cursor (Playwright's video has no pointer), and every interaction goes
 * through {@link Narrator} so clicks glide, typing is human-speed, and each step is held long
 * enough to read.
 *
 * Long waits on the system (a background remote refresh, a queued operation) are wrapped in
 * {@link Narrator.fastForward}, which records the span; `build-demo-page.mjs` cuts it out of the
 * video afterwards, leaving a short "fast-forwarded" caption so the cut is never hidden.
 */

/** Where raw videos and their per-feature manifests land; `build-demo-page.mjs` reads from here. */
export const DEMO_ROOT = path.resolve(__dirname, '../../../../.local/demo/git-sync');
const RAW_DIR = path.join(DEMO_ROOT, 'raw');
const VIEWPORT = { width: 1440, height: 900 };

/** What a reviewer is told about one feature video. */
export interface FeatureCard {
  /** Stable id the reviewer quotes in feedback, e.g. `G03`. */
  readonly id: string;
  /** Short feature name shown in the video badge and the page heading. */
  readonly title: string;
  /** One or two sentences on what the video shows. */
  readonly summary: string;
  /** Specific things worth judging while watching. */
  readonly lookFor: readonly string[];
}

/** A span of the recording to cut, in milliseconds from the start of the video. */
interface SkippedSpan {
  readonly startMs: number;
  readonly endMs: number;
  readonly label: string;
}

const OVERLAY_SCRIPT = `
(() => {
  if (window.__demoOverlay) return;
  window.__demoOverlay = true;
  const install = () => {
    if (!document.body) return requestAnimationFrame(install);
    const style = document.createElement('style');
    style.textContent = \`
      #demo-cursor { position: fixed; z-index: 2147483647; width: 22px; height: 22px; margin: -11px 0 0 -11px;
        border-radius: 50%; background: rgba(255, 196, 0, .35); border: 2px solid rgba(230, 150, 0, .95);
        pointer-events: none; transition: left .45s cubic-bezier(.2,.7,.2,1), top .45s cubic-bezier(.2,.7,.2,1), transform .12s; left: -40px; top: -40px; }
      #demo-cursor.down { transform: scale(.7); background: rgba(255, 150, 0, .6); }
      .demo-ripple { position: fixed; z-index: 2147483646; width: 44px; height: 44px; margin: -22px 0 0 -22px; border-radius: 50%;
        border: 3px solid rgba(255, 160, 0, .9); pointer-events: none; animation: demo-ripple .6s ease-out forwards; }
      @keyframes demo-ripple { from { transform: scale(.3); opacity: 1 } to { transform: scale(1.4); opacity: 0 } }
      #demo-caption { position: fixed; z-index: 2147483645; left: 50%; bottom: 22px; transform: translateX(-50%);
        max-width: 78%; padding: 10px 18px; border-radius: 10px; background: rgba(15, 18, 28, .88); color: #fff;
        font: 500 17px/1.4 system-ui, sans-serif; box-shadow: 0 6px 24px rgba(0,0,0,.35); pointer-events: none;
        text-align: center; transition: opacity .25s; }
      #demo-caption:empty { opacity: 0; }
      nextjs-portal { display: none; }
      #demo-caption.side { left: 20px; transform: none; max-width: calc(var(--demo-gutter) - 40px); text-align: left; }
      #demo-caption.ff { background: rgba(120, 60, 0, .92); }
      #demo-badge { position: fixed; z-index: 2147483645; right: 14px; bottom: 22px; padding: 4px 10px; border-radius: 6px;
        background: rgba(15, 18, 28, .7); color: #ffd166; font: 600 12px/1.4 ui-monospace, monospace; pointer-events: none; }
    \`;
    document.head.appendChild(style);
    const cursor = document.createElement('div'); cursor.id = 'demo-cursor';
    const caption = document.createElement('div'); caption.id = 'demo-caption';
    const badge = document.createElement('div'); badge.id = 'demo-badge';
    document.body.append(cursor, caption, badge);
    // A full page load can replace the body's children while the app hydrates, taking the overlay
    // with them; put it back before every update so captions, badge and pointer never silently vanish.
    const ensure = () => {
      if (!style.isConnected) document.head.appendChild(style);
      if (!caption.isConnected || !cursor.isConnected || !badge.isConnected) document.body.append(cursor, caption, badge);
    };
    const saved = sessionStorage.getItem('demo-state');
    if (saved) { const s = JSON.parse(saved); caption.textContent = s.caption || ''; badge.textContent = s.badge || '';
      caption.classList.toggle('ff', !!s.ff); if (s.x !== undefined) { cursor.style.transition = 'none';
      cursor.style.left = s.x + 'px'; cursor.style.top = s.y + 'px'; requestAnimationFrame(() => cursor.style.transition = ''); } }
    const persist = (patch) => { const s = JSON.parse(sessionStorage.getItem('demo-state') || '{}');
      sessionStorage.setItem('demo-state', JSON.stringify({ ...s, ...patch })); };
    window.__demoSet = (patch) => {
      ensure();
      if ('caption' in patch) caption.textContent = patch.caption;
      if ('badge' in patch) badge.textContent = patch.badge;
      if ('ff' in patch) caption.classList.toggle('ff', patch.ff);
      // A tall dialog keeps its buttons where the caption sits: move the caption into the free space beside it.
      caption.classList.remove('side');
      const box = document.querySelector('[role="dialog"]')?.getBoundingClientRect();
      if (box && box.left >= 280 && box.bottom > caption.getBoundingClientRect().top) {
        caption.style.setProperty('--demo-gutter', box.left + 'px');
        caption.classList.add('side');
      }
      persist(patch);
    };
    window.__demoMove = (x, y) => { ensure(); cursor.style.left = x + 'px'; cursor.style.top = y + 'px'; persist({ x, y }); };
    document.addEventListener('mousedown', (e) => { cursor.classList.add('down');
      const r = document.createElement('div'); r.className = 'demo-ripple'; r.style.left = e.clientX + 'px'; r.style.top = e.clientY + 'px';
      document.body.appendChild(r); setTimeout(() => r.remove(), 700); }, true);
    document.addEventListener('mouseup', () => cursor.classList.remove('down'), true);
  };
  install();
})();
`;

/** Drives the recorded page at a watchable pace and narrates each step. */
export class Narrator {
  private readonly skipped: SkippedSpan[] = [];

  /**
   * @param page - The recorded page every interaction targets.
   * @param videoStartedAt - `Date.now()` when the recorded page (and so its video) was created.
   * @param card - The feature this recording demonstrates.
   */
  constructor(
    /** The recorded page every interaction targets. */
    readonly page: Page,
    private readonly videoStartedAt: number,
    private readonly card: FeatureCard,
  ) {}

  /**
   * Shows `text` in the caption bar and holds it long enough to read.
   *
   * @param text - The narration line.
   * @param holdMs - How long to keep the page still afterwards; scaled to the text length when omitted.
   */
  async say(text: string, holdMs?: number): Promise<void> {
    await this.setOverlay({ caption: text, badge: `${this.card.id} · ${this.card.title}`, ff: false });
    await this.page.waitForTimeout(holdMs ?? Math.min(4500, 1400 + text.length * 30));
  }

  /**
   * Holds the current frame so the viewer can take in a result.
   *
   * @param ms - How long to pause.
   */
  async beat(ms = 1200): Promise<void> {
    await this.page.waitForTimeout(ms);
  }

  /**
   * Glides the visible cursor to `target`, presses, and pauses briefly.
   *
   * @param target - The element to click.
   */
  async click(target: Locator): Promise<void> {
    await this.pointAt(target);
    await target.click();
    await this.page.waitForTimeout(450);
  }

  /**
   * Moves the visible cursor onto `target` without clicking, to draw the eye to it.
   *
   * @param target - The element to point at.
   * @param holdMs - How long to rest there.
   */
  async point(target: Locator, holdMs = 900): Promise<void> {
    await this.pointAt(target);
    await this.page.waitForTimeout(holdMs);
  }

  /**
   * Focuses `target` and types `text` at a readable speed.
   *
   * @param target - The input or editor surface to type into.
   * @param text - What to type.
   * @param delayMs - Per-keystroke delay.
   */
  async type(target: Locator, text: string, delayMs = 32): Promise<void> {
    await this.click(target);
    await target.pressSequentially(text, { delay: delayMs });
    await this.page.waitForTimeout(400);
  }

  /**
   * Types into whatever currently has focus (e.g. the CodeMirror editor after a click).
   *
   * @param text - What to type.
   * @param delayMs - Per-keystroke delay.
   */
  async typeHere(text: string, delayMs = 28): Promise<void> {
    await this.page.keyboard.type(text, { delay: delayMs });
    await this.page.waitForTimeout(400);
  }

  /**
   * Waits on the system while marking the span for removal from the final video, so slow
   * background work does not stall the demo. The caption states what is being waited for and the
   * cut is announced in the edited video — it is never silent.
   *
   * @param label - What is being waited for, e.g. "the background refresh to notice the push".
   * @param wait - Resolves when the awaited state is reached.
   */
  async fastForward(label: string, wait: () => Promise<void>): Promise<void> {
    await this.setOverlay({ caption: `⏩ Waiting for ${label}…`, ff: true });
    const startMs = Date.now() - this.videoStartedAt;
    await wait();
    const endMs = Date.now() - this.videoStartedAt;
    this.skipped.push({ startMs, endMs, label });
    await this.setOverlay({ caption: '', ff: false });
    await this.page.waitForTimeout(300);
  }

  /** @returns The spans {@link fastForward} recorded, for the post-processing cut. */
  skippedSpans(): readonly SkippedSpan[] {
    return this.skipped;
  }

  private async pointAt(target: Locator): Promise<void> {
    await target.scrollIntoViewIfNeeded();
    const box = await target.boundingBox();
    if (!box) return;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await this.page.evaluate(([cx, cy]) => {
      const move: unknown = Reflect.get(globalThis, '__demoMove');
      if (typeof move === 'function') move(cx, cy);
    }, [x, y]);
    await this.page.mouse.move(x, y, { steps: 12 });
    await this.page.waitForTimeout(550);
  }

  private async setOverlay(patch: Record<string, unknown>): Promise<void> {
    await this.page
      .evaluate((value) => {
        const set: unknown = Reflect.get(globalThis, '__demoSet');
        if (typeof set === 'function') set(value);
      }, patch)
      .catch(() => undefined);
  }
}

/** The fixtures a demo test receives. */
interface DemoFixtures {
  /** An unrecorded page signed in as the demo user, for preparation the viewer should not watch. */
  setup: Page;
  /**
   * Starts the recording and returns its narrator. Call once per test.
   *
   * @param card - The feature the recording demonstrates.
   * @returns The narrator driving the recorded page.
   */
  record: (card: FeatureCard) => Promise<Narrator>;
}

/**
 * Signs in once in a throwaway context and returns its cookies, so recorded pages start signed in.
 *
 * @param browser - The browser to open the throwaway context in.
 * @returns The signed-in storage state.
 */
async function signedInState(browser: Browser): Promise<Awaited<ReturnType<BrowserContext['storageState']>>> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await signIn(page);
  const state = await context.storageState();
  await context.close();
  return state;
}

/** Playwright `test` extended with the unrecorded `setup` page and the `record` narrator factory. */
export const test = base.extend<DemoFixtures>({
  setup: async ({ browser }, use) => {
    await ensureTestUser();
    const context = await browser.newContext({ storageState: await signedInState(browser), viewport: VIEWPORT });
    const page = await context.newPage();
    // The videos show what a new user sees: the account's editor preferences (the Print preview style
    // among them) are put back on the product defaults, whatever an earlier run or spec left behind.
    // The panel being open is already the default in a fresh browser context.
    await resetEditorPreferences(page);
    await use(page);
    await context.close();
  },
  // Depends on `setup` so that the preferences are reset before anything is recorded.
  record: async ({ browser, setup: _setup }, use, testInfo) => {
    let recorded: { context: BrowserContext; page: Page; narrator: Narrator; card: FeatureCard } | undefined;
    await use(async (card) => {
      mkdirSync(RAW_DIR, { recursive: true });
      const context = await browser.newContext({
        storageState: await signedInState(browser),
        viewport: VIEWPORT,
        recordVideo: { dir: testInfo.outputPath('video'), size: VIEWPORT },
      });
      await context.addInitScript(OVERLAY_SCRIPT);
      const page = await context.newPage();
      const narrator = new Narrator(page, Date.now(), card);
      recorded = { context, page, narrator, card };
      return narrator;
    });
    if (!recorded) return;
    const { context, page, narrator, card } = recorded;
    await page.waitForTimeout(1500);
    const video = page.video();
    await context.close();
    if (!video) return;
    const videoFile = path.join(RAW_DIR, `${card.id}.webm`);
    await video.saveAs(videoFile);
    writeFileSync(
      path.join(RAW_DIR, `${card.id}.json`),
      JSON.stringify(
        { ...card, status: testInfo.status, error: testInfo.error?.message ?? null, skipped: narrator.skippedSpans() },
        null,
        2,
      ),
    );
  },
});

export { expect } from '@playwright/test';
