import { Avatar, Style } from '@dicebear/core';
import { buildAvatarSvg, isAvatarStyleAnimated } from '@/lib/avatar-svg';
import { DEFAULT_AVATAR_STYLE, DICEBEAR_STYLES } from '@/lib/avatars';

// Runs the installed DiceBear core, unmocked. The core validates every option against the style
// definition, so a variant naming an option or value the installed style no longer has fails here.
const ALL_AVATAR_KEYS = Object.entries(DICEBEAR_STYLES).flatMap(([styleKey, entry]) => [
  styleKey,
  ...(entry.variants ?? []).map((variant) => `${styleKey}:${variant.id}`),
]);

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
  test.each(ALL_AVATAR_KEYS)('renders %s as a container-sized SVG', (avatarKey) => {
    const svg = buildAvatarSvg(avatarKey, 'Ada Lovelace', 'token');

    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg).toMatch(/^<svg[^>]*\swidth="100%"/);
    expect(svg).toMatch(/^<svg[^>]*\sheight="100%"/);
  });

  test.each(['bottts-neutral:1', 'pixel-art:1', 'lorelei:1'])(
    'sizes only the root of %s and leaves the drawing\'s own dimensions alone',
    (avatarKey) => {
      const [styleKey, seed] = avatarKey.split(':');
      const entry = DICEBEAR_STYLES[styleKey];
      const raw = new Avatar(new Style(entry.style), { ...entry.options, seed }).toString();

      expect(innerDimensions(buildAvatarSvg(avatarKey, 'Ada Lovelace', 'token'))).toEqual(innerDimensions(raw));
    },
  );

  test('two instances of one avatar share no element id', () => {
    const first = idsOf(buildAvatarSvg('lorelei:3', 'Ada Lovelace', 'first'));
    const second = idsOf(buildAvatarSvg('lorelei:3', 'Ada Lovelace', 'second'));

    expect(first.length).toBeGreaterThan(0);
    expect(first.filter((id) => second.includes(id))).toEqual([]);
  });

  test('an unknown style falls back to the default style', () => {
    const svg = buildAvatarSvg('no-such-style', 'Ada Lovelace', 'token');

    expect(svg).toContain(`<dc:title>${DICEBEAR_STYLES[DEFAULT_AVATAR_STYLE].label}</dc:title>`);
    expect(svg).toContain('>AL</text>');
  });

  test.each(['cats:1', 'dogs:1', 'gaze-3d:1', 'voxel-art:1', 'initial-face:1', 'shapes:1'])(
    'animates %s by default, and leaves reduced-motion viewers a still avatar',
    (avatarKey) => {
      const svg = buildAvatarSvg(avatarKey, 'Ada Lovelace', 'token');

      expect(svg).toMatch(/<style>@media \(prefers-reduced-motion:no-preference\)\{@keyframes /);
      expect(svg).toMatch(/ class="dba-/);
    },
  );

  test('draws a still avatar when asked not to animate', () => {
    const svg = buildAvatarSvg('cats:1', 'Ada Lovelace', 'token', { animated: false });

    expect(svg).not.toContain('<style>');
    expect(animationNamesOf(svg)).toEqual([]);
  });

  test('a style with nothing to animate renders the same either way', () => {
    expect(buildAvatarSvg('pixel-art:1', 'Ada Lovelace', 'token')).toBe(
      buildAvatarSvg('pixel-art:1', 'Ada Lovelace', 'token', { animated: false }),
    );
  });

  test('two animated avatars on one page share no animation class or keyframes name', () => {
    // DiceBear names its rules from the seed, so two Initial Face variants of one name would otherwise
    // define the same class twice in the page-wide stylesheet, and the second definition would win.
    const first = animationNamesOf(buildAvatarSvg('initial-face:1', 'Ada Lovelace', 'first'));
    const second = animationNamesOf(buildAvatarSvg('initial-face:2', 'Ada Lovelace', 'second'));

    expect(first.length).toBeGreaterThan(0);
    expect(first.filter((name) => second.includes(name))).toEqual([]);
  });

  test.each(['cats', 'dogs'])('draws %s on a plain colour, without the scene behind the animal', (styleKey) => {
    const configured: unknown = DICEBEAR_STYLES[styleKey].options?.backgroundColor;
    const palette = Array.isArray(configured) ? configured.filter((colour) => typeof colour === 'string') : [];
    expect(palette).toEqual(expect.arrayContaining([expect.stringMatching(/^#[\da-f]{6}$/)]));

    for (const seed of ['1', '2', '3', '4', '5']) {
      const svg = buildAvatarSvg(`${styleKey}:${seed}`, 'Ada Lovelace', 'token');

      expect(svg).toContain('data-dicebear-component="body"');
      expect(svg).not.toContain('data-dicebear-component="scene"');
      expect(svg).toMatch(new RegExp(`fill="(${palette.join('|')})"`));
    }
  });
});

describe('isAvatarStyleAnimated', () => {
  test('tells the styles that move from the still ones', () => {
    expect(isAvatarStyleAnimated('cats:1')).toBe(true);
    expect(isAvatarStyleAnimated('initials')).toBe(false);
    expect(isAvatarStyleAnimated('pixel-art:1')).toBe(false);
  });

  test('an unknown style, even one named like an object property, reads as the default', () => {
    expect(isAvatarStyleAnimated('constructor')).toBe(isAvatarStyleAnimated(DEFAULT_AVATAR_STYLE));
    expect(buildAvatarSvg('toString:1', 'Ada Lovelace', 'token')).toContain('>AL</text>');
  });
});

describe('a display name longer than DiceBear accepts as a seed', () => {
  test('still draws, seeded by the start of the name', () => {
    const name = `Ada ${'x'.repeat(2000)}`;

    const svg = buildAvatarSvg('cats:1', name, 'token');
    const initials = buildAvatarSvg('initials', name, 'token');

    expect(svg).toMatch(/^<svg/);
    expect(initials).toContain('>AX</text>');
  });
});


describe('a display name a peer or a git author chose', () => {
  // The avatar is written into the page as markup (`innerHTML`) in the remote cursor and the blame
  // gutter, and the name comes from another person, so nothing in it may become markup.
  const HOSTILE_NAMES = [
    '<img src=x onerror=alert(1)>',
    '"><script>alert(1)</script>',
    "' onload='alert(1)",
    '</text><script>alert(1)</script>',
    '&lt;b&gt; & <b>',
    '<<svg onload=alert(1)>',
  ];

  test.each(ALL_AVATAR_KEYS)('lets no name inject markup into %s', (avatarKey) => {
    for (const name of HOSTILE_NAMES) {
      const svg = buildAvatarSvg(avatarKey, name, 'token');

      expect(svg).not.toMatch(/<(?:script|img|b)\b/i);
      expect(svg).not.toMatch(/\son\w+=/i);
      expect(svg.match(/<svg\b/g)).toHaveLength(1);
    }
  });
});
