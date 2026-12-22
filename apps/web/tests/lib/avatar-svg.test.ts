import { Avatar, Style } from '@dicebear/core';
import { buildAvatarSvg } from '@/lib/avatar-svg';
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
});
