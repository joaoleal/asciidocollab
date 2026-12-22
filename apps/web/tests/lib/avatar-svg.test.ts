import { Avatar, Style } from '@dicebear/core';
import { buildAvatarSvg, loadAvatarStyle } from '@/lib/avatar-svg';
import { DEFAULT_AVATAR_STYLE, DICEBEAR_STYLES } from '@/lib/avatars';

// Runs the installed DiceBear core, unmocked. The core validates every option against the style
// definition, so a variant naming an option or value the installed style no longer has fails here.
const ALL_AVATAR_KEYS = Object.entries(DICEBEAR_STYLES).flatMap(([styleKey, entry]) => [
  styleKey,
  ...(entry.variants ?? []).map((variant) => `${styleKey}:${variant.id}`),
]);

/** Draws an avatar whose style the suite has loaded, failing the test if it comes back empty. */
function drawn(...arguments_: Parameters<typeof buildAvatarSvg>): string {
  const svg = buildAvatarSvg(...arguments_);
  expect(svg).not.toBeNull();
  return svg ?? '';
}

/** Every `width`/`height` attribute below the root `<svg>` tag, in document order. */
function innerDimensions(svg: string): string[] {
  return [...svg.replace(/^<svg[^>]*>/, '').matchAll(/\s(width|height)="([^"]*)"/g)].map((match) => match[0]);
}

/** Every DiceBear animation class and keyframes name in the SVG, deduplicated. */
function animationNamesOf(svg: string): string[] {
  return [...new Set([...svg.matchAll(/\bdb[ak]-[\w-]+/g)].map((match) => match[0]))];
}

/** Every element id in the SVG, in document order. */
function idsOf(svg: string): string[] {
  return [...svg.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]);
}

describe('buildAvatarSvg with the installed DiceBear', () => {
  beforeAll(async () => {
    await Promise.all(Object.keys(DICEBEAR_STYLES).map((styleKey) => loadAvatarStyle(styleKey)));
  });

  test.each(ALL_AVATAR_KEYS)('renders %s as a container-sized SVG', (avatarKey) => {
    const svg = drawn(avatarKey, 'Ada Lovelace', 'token');

    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg).toMatch(/^<svg[^>]*\swidth="100%"/);
    expect(svg).toMatch(/^<svg[^>]*\sheight="100%"/);
  });

  test.each(['bottts-neutral:1', 'pixel-art:1', 'lorelei:1'])(
    'sizes only the root of %s and leaves the drawing\'s own dimensions alone',
    async (avatarKey) => {
      const [styleKey, seed] = avatarKey.split(':');
      const entry = DICEBEAR_STYLES[styleKey];
      const raw = new Avatar(new Style(await entry.load()), { ...entry.options, seed }).toString();

      expect(innerDimensions(drawn(avatarKey, 'Ada Lovelace', 'token'))).toEqual(innerDimensions(raw));
    },
  );

  test('two instances of one avatar share no element id', () => {
    const first = idsOf(drawn('lorelei:3', 'Ada Lovelace', 'first'));
    const second = idsOf(drawn('lorelei:3', 'Ada Lovelace', 'second'));

    expect(first.length).toBeGreaterThan(0);
    expect(first.filter((id) => second.includes(id))).toEqual([]);
  });

  test('an unknown style falls back to the default style', () => {
    const svg = drawn('no-such-style', 'Ada Lovelace', 'token');

    expect(svg).toContain(`<dc:title>${DICEBEAR_STYLES[DEFAULT_AVATAR_STYLE].label}</dc:title>`);
    expect(svg).toContain('>AL</text>');
  });

  test.each(['cats:1', 'dogs:1', 'gaze-3d:1', 'voxel-art:1', 'initial-face:1', 'shapes:1'])(
    'animates %s by default, and leaves reduced-motion viewers a still avatar',
    (avatarKey) => {
      const svg = drawn(avatarKey, 'Ada Lovelace', 'token');

      expect(svg).toMatch(/<style>@media \(prefers-reduced-motion:no-preference\)\{@keyframes /);
      expect(svg).toMatch(/ class="dba-/);
    },
  );

  test('draws a still avatar when asked not to animate', () => {
    const svg = drawn('cats:1', 'Ada Lovelace', 'token', { animated: false });

    expect(svg).not.toContain('<style>');
    expect(animationNamesOf(svg)).toEqual([]);
  });

  test('a style with nothing to animate renders the same either way', () => {
    expect(drawn('pixel-art:1', 'Ada Lovelace', 'token')).toBe(
      drawn('pixel-art:1', 'Ada Lovelace', 'token', { animated: false }),
    );
  });

  test('two animated avatars on one page share no animation class or keyframes name', () => {
    // DiceBear names its rules from the seed, so two Initial Face variants of one name would otherwise
    // define the same class twice in the page-wide stylesheet, and the second definition would win.
    const first = animationNamesOf(drawn('initial-face:1', 'Ada Lovelace', 'first'));
    const second = animationNamesOf(drawn('initial-face:2', 'Ada Lovelace', 'second'));

    expect(first.length).toBeGreaterThan(0);
    expect(first.filter((name) => second.includes(name))).toEqual([]);
  });

  test.each(['cats', 'dogs'])('draws %s on a plain colour, without the scene behind the animal', (styleKey) => {
    const configured: unknown = DICEBEAR_STYLES[styleKey].options?.backgroundColor;
    const palette = Array.isArray(configured) ? configured.filter((colour) => typeof colour === 'string') : [];
    expect(palette).toEqual(expect.arrayContaining([expect.stringMatching(/^#[\da-f]{6}$/)]));

    for (const seed of ['1', '2', '3', '4', '5']) {
      const svg = drawn(`${styleKey}:${seed}`, 'Ada Lovelace', 'token');

      expect(svg).toContain('data-dicebear-component="body"');
      expect(svg).not.toContain('data-dicebear-component="scene"');
      expect(svg).toMatch(new RegExp(`fill="(${palette.join('|')})"`));
    }
  });
});

type FreshModules = typeof import('@/lib/avatar-svg') & { styles: typeof DICEBEAR_STYLES };

/** Fresh copies of the module and the catalogue it reads, so its cache of loaded styles starts empty. */
async function freshAvatarSvg(): Promise<FreshModules> {
  let fresh: FreshModules | undefined;
  await jest.isolateModulesAsync(async () => {
    const avatarSvg = await import('@/lib/avatar-svg');
    const { DICEBEAR_STYLES: styles } = await import('@/lib/avatars');
    fresh = { ...avatarSvg, styles };
  });
  return fresh!;
}

describe('loading style definitions on demand', () => {
  test('the default style draws at once, without loading anything', async () => {
    const { buildAvatarSvg: build, avatarStyleStatus } = await freshAvatarSvg();

    expect(avatarStyleStatus('initials')).toBe('ready');
    expect(build('initials', 'Ada Lovelace', 'token')).toContain('>AL</text>');
  });

  test('any other style draws nothing until its definition has loaded', async () => {
    const { buildAvatarSvg: build, avatarStyleStatus, loadAvatarStyle: load } = await freshAvatarSvg();

    expect(avatarStyleStatus('cats:3')).toBe('loading');
    expect(build('cats:3', 'Ada Lovelace', 'token')).toBeNull();

    await load('cats:3');

    expect(avatarStyleStatus('cats:7')).toBe('ready');
    expect(build('cats:3', 'Ada Lovelace', 'token')).toMatch(/^<svg/);
  });

  test('only the default style counts as bundled, whatever has loaded since', async () => {
    const { isAvatarStyleBundled, loadAvatarStyle: load } = await freshAvatarSvg();
    await load('lorelei');

    expect(isAvatarStyleBundled(null)).toBe(true);
    expect(isAvatarStyleBundled('initials')).toBe(true);
    expect(isAvatarStyleBundled('no-such-style')).toBe(true);
    expect(isAvatarStyleBundled('lorelei:2')).toBe(false);
  });

  test('an unknown style counts as the default, so it never waits', async () => {
    const { buildAvatarSvg: build, avatarStyleStatus } = await freshAvatarSvg();

    expect(avatarStyleStatus('no-such-style')).toBe('ready');
    expect(build('no-such-style', 'Ada Lovelace', 'token')).toContain('>AL</text>');
  });

  test('tells subscribers when a style arrives, and stops once they unsubscribe', async () => {
    const { loadAvatarStyle: load, subscribeToAvatarStyles } = await freshAvatarSvg();
    const listener = jest.fn();
    const unsubscribe = subscribeToAvatarStyles(listener);

    await load('dogs');
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    await load('clay');
    expect(listener).toHaveBeenCalledTimes(1);
  });

  test('asks for each definition once, however many avatars wait on it', async () => {
    const { loadAvatarStyle: load, styles } = await freshAvatarSvg();
    const spy = jest.spyOn(styles['voxel-bot'], 'load');

    await Promise.all([load('voxel-bot:1'), load('voxel-bot:2'), load('voxel-bot')]);
    await load('voxel-bot:3');

    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  test('a failed load is not remembered, so the next avatar tries again', async () => {
    const { loadAvatarStyle: load, avatarStyleStatus, styles } = await freshAvatarSvg();
    const spy = jest.spyOn(styles['critters'], 'load').mockRejectedValueOnce(new Error('chunk failed'));

    await expect(load('critters')).rejects.toThrow('chunk failed');
    expect(avatarStyleStatus('critters')).toBe('loading');

    await load('critters');
    expect(avatarStyleStatus('critters')).toBe('ready');
    expect(spy).toHaveBeenCalledTimes(2);
    spy.mockRestore();
  });
});

/** Stands in for a DOM element: the markup and data attributes `renderAvatarInto` writes. */
class FakeElement {
  innerHTML = '';
  readonly dataset: DOMStringMap = {};
}

describe('renderAvatarInto', () => {
  test('fills the element at once when the style is ready, and later when it is not', async () => {
    const { renderAvatarInto, loadAvatarStyle: load } = await freshAvatarSvg();
    const ready = new FakeElement();
    const waiting = new FakeElement();

    renderAvatarInto(ready, 'initials', 'Ada Lovelace', 'ready');
    renderAvatarInto(waiting, 'shapes:2', 'Ada Lovelace', 'waiting');

    expect(ready.innerHTML).toContain('>AL</text>');
    expect(ready.dataset.state).toBeUndefined();
    expect(waiting.innerHTML).toBe('');
    expect(waiting.dataset.state).toBe('loading');

    await load('shapes:2');

    expect(waiting.innerHTML).toMatch(/^<svg/);
    expect(waiting.dataset.state).toBeUndefined();
  });

  test('keeps the element an empty placeholder when the style cannot load', async () => {
    const { renderAvatarInto, styles } = await freshAvatarSvg();
    const spy = jest.spyOn(styles['identicon'], 'load').mockRejectedValueOnce(new Error('chunk failed'));
    const element = new FakeElement();

    const release = renderAvatarInto(element, 'identicon:4', 'Ada Lovelace', 'token');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(element.innerHTML).toBe('');
    expect(element.dataset.state).toBe('loading');
    // Stop waiting, which also cancels the retry the failure scheduled.
    release();
    spy.mockRestore();
  });
});

describe('renderAvatarInto when drawing fails after a late load', () => {
  test('swallows the error, leaving the placeholder, instead of an unhandled rejection', async () => {
    let fresh: (typeof import('@/lib/avatar-svg') & { styles: typeof DICEBEAR_STYLES }) | undefined;
    await jest.isolateModulesAsync(async () => {
      jest.doMock('@dicebear/core', () => ({
        Style: class {
          constructor() {
            throw new Error('definition rejected');
          }
        },
        Avatar: class {},
      }));
      const avatarSvg = await import('@/lib/avatar-svg');
      const { DICEBEAR_STYLES: styles } = await import('@/lib/avatars');
      fresh = { ...avatarSvg, styles };
    });
    const unhandled = jest.fn();
    process.on('unhandledRejection', unhandled);
    const element = new FakeElement();

    fresh!.renderAvatarInto(element, 'pixel-art:1', 'Ada Lovelace', 'token');
    await fresh!.loadAvatarStyle('pixel-art:1');
    await new Promise((resolve) => setTimeout(resolve, 0));

    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
    expect(element.innerHTML).toBe('');
    expect(element.dataset.state).toBe('error');
    jest.dontMock('@dicebear/core');
  });
});

describe('retrying a style that failed to load', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  test('an editor avatar redraws when someone else loads its style after its own load failed', async () => {
    const { renderAvatarInto, loadAvatarStyle: load, styles } = await freshAvatarSvg();
    jest.spyOn(styles['dogs'], 'load').mockRejectedValueOnce(new Error('chunk failed'));
    const element = new FakeElement();

    renderAvatarInto(element, 'dogs:1', 'Ada Lovelace', 'token');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(element.dataset.state).toBe('loading');

    await load('dogs:2');

    expect(element.innerHTML).toMatch(/^<svg/);
    expect(element.dataset.state).toBeUndefined();
  });

  test('retries with growing delays while something waits, then draws', async () => {
    jest.useFakeTimers();
    const { renderAvatarInto, styles } = await freshAvatarSvg();
    const spy = jest
      .spyOn(styles['clay'], 'load')
      .mockRejectedValueOnce(new Error('chunk failed'))
      .mockRejectedValueOnce(new Error('chunk failed'));
    const element = new FakeElement();

    renderAvatarInto(element, 'clay:1', 'Ada Lovelace', 'token');
    await jest.advanceTimersByTimeAsync(0);
    expect(spy).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(5000);
    expect(spy).toHaveBeenCalledTimes(2);

    await jest.advanceTimersByTimeAsync(5000);
    expect(spy).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(5000);
    expect(spy).toHaveBeenCalledTimes(3);

    expect(element.innerHTML).toMatch(/^<svg/);
  });

  test('stops retrying once nothing waits for that style, whatever else is on screen', async () => {
    jest.useFakeTimers();
    const { waitForAvatarStyle, subscribeToAvatarStyles, styles } = await freshAvatarSvg();
    const spy = jest.spyOn(styles['voxel-art'], 'load').mockRejectedValue(new Error('chunk failed'));
    // Another avatar (the account menu's, say) stays subscribed to style changes throughout.
    subscribeToAvatarStyles(() => {});

    const release = waitForAvatarStyle('voxel-art:2');
    await jest.advanceTimersByTimeAsync(0);
    release();
    await jest.advanceTimersByTimeAsync(120_000);

    expect(spy).toHaveBeenCalledTimes(1);
  });

  test('an avatar that starts waiting during the backoff leaves the next fetch to the retry timer', async () => {
    jest.useFakeTimers();
    const { waitForAvatarStyle, styles } = await freshAvatarSvg();
    const spy = jest.spyOn(styles['gaze-3d'], 'load').mockRejectedValue(new Error('chunk failed'));

    const first = waitForAvatarStyle('gaze-3d:1');
    await jest.advanceTimersByTimeAsync(0);
    const second = waitForAvatarStyle('gaze-3d:2');
    const third = waitForAvatarStyle('gaze-3d:3');
    await jest.advanceTimersByTimeAsync(0);
    expect(spy).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(5000);
    expect(spy).toHaveBeenCalledTimes(2);
    first();
    second();
    third();
  });

  test('an avatar that comes back within the backoff window waits out the rest of it', async () => {
    jest.useFakeTimers();
    const { waitForAvatarStyle, styles } = await freshAvatarSvg();
    const spy = jest.spyOn(styles['voxel-bot'], 'load').mockRejectedValue(new Error('chunk failed'));

    const first = waitForAvatarStyle('voxel-bot');
    await jest.advanceTimersByTimeAsync(1000);
    first();
    // Unmounting and remounting (a virtualised list, a reconnecting peer) must not refetch at once.
    const second = waitForAvatarStyle('voxel-bot');
    await jest.advanceTimersByTimeAsync(3999);
    expect(spy).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(1);
    expect(spy).toHaveBeenCalledTimes(2);
    second();
  });

  test('gives up after five retries, marking the waiting avatar as failed', async () => {
    jest.useFakeTimers();
    const { renderAvatarInto, styles } = await freshAvatarSvg();
    // A chunk a redeploy removed: every request for it fails.
    const spy = jest.spyOn(styles['lorelei'], 'load').mockRejectedValue(new Error('chunk 404'));
    const element = new FakeElement();

    const release = renderAvatarInto(element, 'lorelei:1', 'Ada Lovelace', 'token');
    await jest.advanceTimersByTimeAsync(5000 + 10_000 + 20_000 + 40_000 + 60_000);
    expect(spy).toHaveBeenCalledTimes(6);
    expect(element.dataset.state).toBe('error');

    // No more fetches until the ten-minute give-up ends (covered with the React avatar).
    await jest.advanceTimersByTimeAsync(10 * 60_000 - 1);
    expect(spy).toHaveBeenCalledTimes(6);
    release();
  });

  test('failures more than a quiet minute apart never add up to giving up on the style', async () => {
    jest.useFakeTimers();
    const { avatarStyleStatus, waitForAvatarStyle, styles } = await freshAvatarSvg();
    const spy = jest.spyOn(styles['clay'], 'load').mockRejectedValue(new Error('offline'));

    // Eight short waits two minutes apart, each failing once: a flaky connection while a virtualised list
    // scrolls avatars in and out.
    for (let attempt = 0; attempt < 8; attempt += 1) {
      // Each row leaves before its fetch fails, so the failure lands with nobody waiting.
      waitForAvatarStyle('clay')();
      await jest.advanceTimersByTimeAsync(120_000);
    }
    expect(spy).toHaveBeenCalledTimes(8);
    expect(avatarStyleStatus('clay')).toBe('loading');

    spy.mockRestore();
    const release = waitForAvatarStyle('clay');
    await jest.advanceTimersByTimeAsync(0);
    expect(avatarStyleStatus('clay')).toBe('ready');
    release();
  });

  test('an editor avatar rebuilt every few seconds keeps backing off, then gives up on a dead chunk', async () => {
    jest.useFakeTimers();
    const { avatarStyleStatus, renderAvatarInto, styles } = await freshAvatarSvg();
    const spy = jest.spyOn(styles['voxel-bot'], 'load').mockRejectedValue(new Error('chunk 404'));

    // A peer's caret moving line every three seconds for five minutes: each move rebuilds its widget.
    for (let move = 0; move < 100; move += 1) {
      const release = renderAvatarInto(new FakeElement(), 'voxel-bot:1', 'Ada Lovelace', `caret-${move}`);
      await jest.advanceTimersByTimeAsync(3000);
      release();
    }

    expect(spy).toHaveBeenCalledTimes(6);
    expect(avatarStyleStatus('voxel-bot')).toBe('failed');
  });

  test('a fetch that hangs past the quiet minute does not start the run of failures over', async () => {
    jest.useFakeTimers();
    const { avatarStyleStatus, waitForAvatarStyle, styles } = await freshAvatarSvg();
    // A server under strain: each request hangs for ninety seconds, then fails.
    const spy = jest
      .spyOn(styles['shapes'], 'load')
      .mockImplementation(() => new Promise((_resolve, reject) => setTimeout(() => reject(new Error('504')), 90_000)));

    const held = waitForAvatarStyle('shapes');
    // Widgets mounting and leaving every ten seconds, as carets do.
    for (let second = 0; second < 700; second += 10) {
      waitForAvatarStyle('shapes')();
      await jest.advanceTimersByTimeAsync(10_000);
    }

    expect(spy).toHaveBeenCalledTimes(6);
    expect(avatarStyleStatus('shapes')).toBe('failed');
    held();
  });

  test('the backoff window ignores changes to the wall clock', async () => {
    jest.useFakeTimers();
    const { waitForAvatarStyle, styles } = await freshAvatarSvg();
    const spy = jest.spyOn(styles['adventurer-neutral'], 'load').mockRejectedValue(new Error('chunk failed'));

    const first = waitForAvatarStyle('adventurer-neutral');
    await jest.advanceTimersByTimeAsync(0);
    first();
    // The system clock steps back an hour (an NTP correction, a resumed VM).
    jest.setSystemTime(Date.now() - 3_600_000);
    await jest.advanceTimersByTimeAsync(5000);
    const second = waitForAvatarStyle('adventurer-neutral');
    await jest.advanceTimersByTimeAsync(0);

    expect(spy).toHaveBeenCalledTimes(2);
    second();
  });

  test('a style waited for again after a quiet minute starts from the shortest retry delay', async () => {
    jest.useFakeTimers();
    const { waitForAvatarStyle, styles } = await freshAvatarSvg();
    const spy = jest.spyOn(styles['dogs'], 'load').mockRejectedValue(new Error('chunk failed'));

    const first = waitForAvatarStyle('dogs');
    await jest.advanceTimersByTimeAsync(5000 + 10_000 + 20_000);
    expect(spy).toHaveBeenCalledTimes(4);
    first();
    // A quiet minute past the window the last failure set (its next delay was 40 seconds).
    await jest.advanceTimersByTimeAsync(40_000 + 60_001);

    const second = waitForAvatarStyle('dogs');
    await jest.advanceTimersByTimeAsync(0);
    expect(spy).toHaveBeenCalledTimes(5);
    await jest.advanceTimersByTimeAsync(5000);
    expect(spy).toHaveBeenCalledTimes(6);
    second();
  });

  test('an editor avatar released before its style arrives is neither retried nor drawn', async () => {
    jest.useFakeTimers();
    const { renderAvatarInto, loadAvatarStyle: load, styles } = await freshAvatarSvg();
    const spy = jest.spyOn(styles['critters'], 'load').mockRejectedValueOnce(new Error('chunk failed'));
    const element = new FakeElement();

    const release = renderAvatarInto(element, 'critters:1', 'Ada Lovelace', 'token');
    await jest.advanceTimersByTimeAsync(0);
    release();
    await jest.advanceTimersByTimeAsync(120_000);
    expect(spy).toHaveBeenCalledTimes(1);

    await load('critters');
    expect(element.innerHTML).toBe('');
  });
});

describe('isAvatarStyleAnimated', () => {
  test('tells the styles that move from the still ones, once loaded', async () => {
    const { isAvatarStyleAnimated, loadAvatarStyle: load } = await freshAvatarSvg();

    expect(isAvatarStyleAnimated('initials')).toBe(false);
    expect(isAvatarStyleAnimated('cats:1')).toBe(false);

    await Promise.all([load('cats'), load('pixel-art')]);

    expect(isAvatarStyleAnimated('cats:1')).toBe(true);
    expect(isAvatarStyleAnimated('pixel-art:1')).toBe(false);
  });
});

/** Fresh modules whose DiceBear core is replaced by `core`, for drawing failures the real one never has. */
async function freshAvatarSvgWithCore(core: object): Promise<FreshModules> {
  let fresh: FreshModules | undefined;
  await jest.isolateModulesAsync(async () => {
    jest.doMock('@dicebear/core', () => core);
    const avatarSvg = await import('@/lib/avatar-svg');
    const { DICEBEAR_STYLES: styles } = await import('@/lib/avatars');
    fresh = { ...avatarSvg, styles };
  });
  jest.dontMock('@dicebear/core');
  return fresh!;
}

describe('a style DiceBear cannot draw', () => {
  test('an editor avatar for a loaded style that fails to draw keeps the placeholder', async () => {
    const { renderAvatarInto } = await freshAvatarSvgWithCore({
      Style: class {
        hasAnimations(): boolean {
          return false;
        }
      },
      Avatar: class {
        constructor() {
          throw new Error('options rejected');
        }
      },
    });
    const element = new FakeElement();

    expect(() => renderAvatarInto(element, 'initials', 'Ada Lovelace', 'token')).not.toThrow();
    expect(element.innerHTML).toBe('');
    expect(element.dataset.state).toBe('error');
  });

  test('a definition DiceBear rejects is validated once, not on every draw', async () => {
    const construct = jest.fn(() => {
      throw new Error('definition rejected');
    });
    const { buildAvatarSvg: build, isAvatarStyleAnimated } = await freshAvatarSvgWithCore({
      Style: class {
        constructor() {
          construct();
        }
      },
      Avatar: class {},
    });

    expect(build('initials', 'Ada Lovelace', 'one')).toBeNull();
    expect(isAvatarStyleAnimated('initials')).toBe(false);
    expect(build('initials', 'Ada Lovelace', 'two')).toBeNull();

    expect(construct).toHaveBeenCalledTimes(1);
  });
});
