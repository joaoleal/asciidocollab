import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { THEME_SETTINGS, canonicalThemeKey, isKnownThemeKey } from '../../src/render-config/theme-catalogue';

const GEM_ROOT = path.join(
  __dirname,
  '../../../asciidoc-pdf/ruby/.wasm-build/vendor/bundle/ruby/3.3.0/gems',
);

/** The one vendored gem's directory. */
function gemDirectory(): string {
  const gems = existsSync(GEM_ROOT) ? readdirSync(GEM_ROOT).filter((name) => name.startsWith('asciidoctor-pdf-')) : [];
  if (gems.length !== 1) throw new Error(`Expected one asciidoctor-pdf gem in ${GEM_ROOT}; build the wasm engine (pnpm wasm).`);
  return path.join(GEM_ROOT, gems[0]);
}

/**
 * Every `@theme.<key>` the converter's Ruby reads, flattened.
 *
 * The SECOND half of the ground truth, and the half this file used to be missing. A theme file
 * contains only the keys it SETS; a key whose default lives in Ruby appears in no theme file, so
 * checking offered keys against the default theme alone declared 134 real settings invented — which
 * is the same wrong premise that kept them out of the catalogue and had the editor underlining
 * `running-content.start-at` in a theme that renders perfectly.
 */
function readConverterKeys(): string {
  const parts: string[] = [];
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.rb')) parts.push(readFileSync(full, 'utf8'));
    }
  };
  walk(path.join(gemDirectory(), 'lib'));
  return parts.join('\n');
}

const theme = readFileSync(path.join(gemDirectory(), 'data/themes/default-theme.yml'), 'utf8');
const converterSource = readConverterKeys();

describe('theme descriptor catalogue — coverage of the gem', () => {
  it('offers no key the renderer does not recognise', () => {
    // Checked against BOTH halves of what "the renderer recognises" means: a key it is given a value
    // for in the default theme, or a key its own code reads. Either is evidence; neither alone is
    // the set. A key supported by neither is one we invented.
    //
    // The two are matched differently on purpose. The theme is searched by LEAF, because its nesting
    // is not the catalogue's nesting. The converter is searched by the WHOLE key flattened, because
    // that is literally the identifier Ruby writes — which makes it the stricter of the two, and the
    // reason a code-only key cannot slip through on a leaf that merely looks familiar.
    const flattenedTheme = canonicalThemeKey(theme);
    const flattenedSource = canonicalThemeKey(converterSource);
    const invented = THEME_SETTINGS.filter((descriptor) => {
      const canonical = canonicalThemeKey(descriptor.key);
      if (flattenedSource.includes(canonical)) return false;
      const leaf = canonicalThemeKey(descriptor.key.slice(descriptor.key.lastIndexOf('.') + 1));
      return !flattenedTheme.includes(leaf);
    }).map((descriptor) => descriptor.key);
    expect(invented).toEqual([]);
  });

  it('offers the settings the converter reads but no shipped theme sets', () => {
    // The defect that sent an author here, pinned by name. Each of these is read by the converter
    // and set by NO shipped theme, so a catalogue derived from theme files alone cannot contain
    // them — and the editor underlines every one of them in a theme that renders correctly.
    for (const key of [
      'running-content.start-at',
      'page.numbering.start-at',
      // Read by this repo's OWN shipped extensions, which is how far the gap reached.
      'toc.dot-leader.content',
      'toc.hanging-indent',
      'page.column-gap',
    ]) {
      expect(isKnownThemeKey(key)).toBe(true);
    }
  });

  it('accepts every spelling the renderer flattens together', () => {
    // The renderer joins nested keys with `_` and normalises `-` to `_`, so it cannot distinguish
    // these three. The catalogue must not either, or an author gets underlined for choosing a
    // nesting the catalogue happens not to use — which is what the reported theme did.
    expect(isKnownThemeKey('page-numbering.start-at')).toBe(true);
    expect(isKnownThemeKey('page.numbering.start-at')).toBe(true);
    expect(isKnownThemeKey('page_numbering_start_at')).toBe(true);
  });

  it('covers at least 90% of the settings the default theme sets', () => {
    // Re-derive the theme's leaf settings INDEPENDENTLY of the generator, so this measures coverage
    // rather than agreeing with the generator about its own output.
    const parsed = parse(theme) as Record<string, unknown>;
    const settings: string[] = [];
    const walk = (node: Record<string, unknown>, prefix: string): void => {
      for (const [rawKey, value] of Object.entries(node)) {
        const path = prefix === '' ? rawKey : `${prefix}.${rawKey}`;
        // The font catalogue maps author-chosen family names to files; its children are data, not
        // settings, so counting them would understate coverage of the settings that exist.
        if (canonicalThemeKey(path) === 'font_catalog') {
          settings.push(path);
        } else if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
          walk(value as Record<string, unknown>, path);
        } else {
          settings.push(path);
        }
      }
    };
    walk(parsed, '');

    const missing = settings.filter((path) => !isKnownThemeKey(path));
    expect(settings.length).toBeGreaterThan(100);
    expect(1 - missing.length / settings.length).toBeGreaterThanOrEqual(0.9);
  });
});
