/**
 * What the app's HTML render sets on every document, whatever the project's render options say: `stem`
 * so math renders without a `:stem:` header, `showtitle` so embedded output has its title. The web's
 * `htmlRenderAttributes` is what hands them to Asciidoctor.
 */
const HTML_APP_ATTRIBUTES: ReadonlyMap<string, string> = new Map([
  ['stem', ''],
  ['showtitle', ''],
]);

/**
 * The attributes this app's embedded html5/article render sets before the document: the app's own two,
 * and the intrinsic ones Asciidoctor injects. They are set on every document yet never written as
 * `:name:` lines in the source. They must be in scope wherever the app reasons about what the render
 * will resolve: the preview include assembler's conditional gating and `{attr}` target substitution,
 * and the editor's effective-level walk (so an include guarded by `ifdef::backend-html5[]` is treated
 * consistently in both). The intrinsic ones are captured from Asciidoctor.js's default attribute set
 * for `load({ safe: 'safe' })` with no explicit doctype/backend override.
 *
 * **HTML preview only.** These describe what the HTML render resolves, and a PDF snapshot must seed
 * the PDF backend's own set instead.
 */
export const RENDER_INTRINSIC_ATTRIBUTES: ReadonlyMap<string, string> = new Map([
  ['backend', 'html5'],
  ['backend-html5', ''],
  ['basebackend', 'html'],
  ['basebackend-html', ''],
  ['filetype', 'html'],
  ['filetype-html', ''],
  ['doctype', 'article'],
  ['doctype-article', ''],
  ['backend-html5-doctype-article', ''],
  ['basebackend-html-doctype-article', ''],
  ['safe-mode-name', 'safe'],
  ['safe-mode-safe', ''],
  ['safe-mode-level', '1'],
  ...HTML_APP_ATTRIBUTES,
]);

/**
 * The counterpart of `RENDER_INTRINSIC_ATTRIBUTES` for the PDF render: what the PDF backend resolves
 * on every document.
 *
 * A PDF snapshot's `attributes` are handed to `Asciidoctor.convert_file(attributes: …)` as API
 * attributes, and an API attribute **overrides the document header** unless it carries the `@`
 * soft-default marker. Seeding the html5 set there was therefore not a harmless default — it
 * rewrote what every document declared:
 *
 *   - `doctype: article` overrode `:doctype: book`, so no PDF the app produced had a title page or
 *     chapters, whatever the author wrote. The theme editor's own sample declares `:doctype: book`,
 *     and its preview rendered as an article — which is how this was found: the
 *     `per-chapter-contents` and `title-block-document-details` extensions both hook furniture that
 *     only exists in a book, so switching either on visibly did nothing at all.
 *   - `backend: html5` independently did the same damage, and inverted every `ifdef::backend-pdf[]`
 *     and `ifdef::backend-html5[]` gate in a PDF render — each resolving to the opposite of the
 *     truth.
 *
 * Note what is ABSENT here, deliberately: `doctype`. It is not an intrinsic of the backend — it is
 * the document's own declaration, and the renderer derives it from the header. Seeding any value
 * would override that again, which is the whole defect. The `doctype-*` and
 * `backend-…-doctype-…` flags are absent for the same reason.
 *
 * Verified against the canonical toolchain: rendering with exactly these attributes is BYTE-IDENTICAL
 * to rendering with no attributes at all, which is what an intrinsic set should be — visible to code
 * reasoning about the render, inert in the render itself.
 */
export const PDF_RENDER_INTRINSIC_ATTRIBUTES: ReadonlyMap<string, string> = new Map([
  ['backend', 'pdf'],
  ['backend-pdf', ''],
  ['basebackend', 'pdf'],
  ['basebackend-pdf', ''],
  ['filetype', 'pdf'],
  ['filetype-pdf', ''],
  ['safe-mode-name', 'safe'],
  ['safe-mode-safe', ''],
  ['safe-mode-level', '1'],
]);

/**
 * The attributes that decide a conditional region before a document sets anything: the renderer's
 * own, with the project's render options over them. An option that sets the doctype also moves the
 * flags Asciidoctor derives from it (`doctype-book`, `backend-html5-doctype-book`), so an
 * `ifdef::doctype-book[]` region opens as it does in the render. Renderer attributes without a doctype,
 * as the PDF set is, gate as the `article` the render defaults to.
 *
 * @param intrinsics - What the renderer sets: {@link RENDER_INTRINSIC_ATTRIBUTES} or {@link PDF_RENDER_INTRINSIC_ATTRIBUTES}.
 * @param options - The project's render options as attribute values (lowercase name → value).
 * @returns The merged attributes, for conditional regions only.
 */
export function renderGatingAttributes(
  intrinsics: ReadonlyMap<string, string>,
  options: ReadonlyMap<string, string>,
): ReadonlyMap<string, string> {
  const merged = new Map([...intrinsics, ...options]);
  // The HTML render puts its own over a project option of the same name.
  for (const [name, value] of HTML_APP_ATTRIBUTES) if (intrinsics.has(name)) merged.set(name, value);
  // The PDF set leaves the doctype out so the render reads it from the header, and the render then
  // falls back to `article`; a region gated on the doctype must open as it does there.
  const option = options.get('doctype');
  const doctype = option === undefined || option === '' ? (merged.has('doctype') ? undefined : 'article') : option;
  if (doctype === undefined) return merged;
  merged.set('doctype', doctype);
  for (const name of merged.keys()) {
    if (name.startsWith('doctype-') || /^(?:base)?backend-[^-]+-doctype-/.test(name)) merged.delete(name);
  }
  merged.set(`doctype-${doctype}`, '');
  const backend = merged.get('backend');
  if (backend) merged.set(`backend-${backend}-doctype-${doctype}`, '');
  const basebackend = merged.get('basebackend');
  if (basebackend) merged.set(`basebackend-${basebackend}-doctype-${doctype}`, '');
  return merged;
}

/** Nothing set or unset: the seed and unsets of a walk whose map already holds what the render sets. */
const NOTHING: ReadonlyMap<string, string> = new Map();
const NONE: ReadonlySet<string> = new Set();

/**
 * {@link gatingScope} for a walk whose one running map started from what the render sets and records
 * unsets by deleting.
 *
 * @param attributes - The walk's running attributes, read live.
 * @returns A read-only view in which the doctype flags follow the doctype in effect.
 */
export function flatGatingScope(attributes: ReadonlyMap<string, string>): ReadonlyMap<string, string> {
  return gatingScope(NOTHING, attributes, NONE);
}

/** A flag Asciidoctor derives from the doctype: `doctype-book`, `backend-pdf-doctype-book`, `basebackend-pdf-doctype-book`. */
const DOCTYPE_FLAG = /^(?:doctype-|(?:base)?backend-[^-]+-doctype-)/;

/**
 * The attributes a conditional region is decided against during a walk: what the document has set so
 * far over the render's `seed`, read live so opening a region copies nothing. A name the document unset
 * is unset even when the seed sets it, and the flags derived from the doctype follow the doctype in
 * effect (`article` until something sets one, as in Asciidoctor), so a header `:doctype: book` turns
 * `doctype-article` off as it does in the render, whatever flags the seed or the walk's map carry.
 *
 * @param seed - What the render sets before the document: the output of {@link renderGatingAttributes},
 *   or empty for a walk whose `attributes` started from the seed.
 * @param attributes - The walk's running attributes, which this view reads but never changes.
 * @param unsets - The names the walk has unset and not set again since.
 * @returns A read-only view that tracks both maps as they change.
 */
export function gatingScope(
  seed: ReadonlyMap<string, string>,
  attributes: ReadonlyMap<string, string>,
  unsets: ReadonlySet<string>,
): ReadonlyMap<string, string> {
  const plain = (name: string): string | undefined =>
    attributes.has(name) ? attributes.get(name) : (unsets.has(name) ? undefined : seed.get(name));
  const doctypeInEffect = (): string => plain('doctype') || 'article';
  const derivedFlags = (): Set<string> => {
    const doctype = doctypeInEffect();
    const flags = new Set([`doctype-${doctype}`]);
    const backend = plain('backend');
    if (backend) flags.add(`backend-${backend}-doctype-${doctype}`);
    const basebackend = plain('basebackend');
    if (basebackend) flags.add(`basebackend-${basebackend}-doctype-${doctype}`);
    return flags;
  };
  const get = (name: string): string | undefined => {
    if (DOCTYPE_FLAG.test(name)) return derivedFlags().has(name) ? '' : undefined;
    if (name === 'doctype') return doctypeInEffect();
    return plain(name);
  };
  const merged = (): Map<string, string> => {
    const all = new Map<string, string>();
    for (const [name, value] of seed) if (!unsets.has(name)) all.set(name, value);
    for (const [name, value] of attributes) all.set(name, value);
    for (const name of all.keys()) if (DOCTYPE_FLAG.test(name)) all.delete(name);
    for (const flag of derivedFlags()) all.set(flag, '');
    all.set('doctype', doctypeInEffect());
    return all;
  };
  return {
    get,
    has: (name) => get(name) !== undefined,
    get size() { return merged().size; },
    forEach: (callback) => {
      const all = merged();
      for (const [name, value] of all) callback(value, name, all);
    },
    entries: () => merged().entries(),
    keys: () => merged().keys(),
    values: () => merged().values(),
    [Symbol.iterator]: () => merged()[Symbol.iterator](),
  };
}

/**
 * The values a set of API attributes gives a document, for an include walk to seed with. An API value
 * ending in `@` is a soft default the document may override; the marker is not part of the value, so a
 * condition on `doctype-book` or `{doctype}` must see `book`, not `book@`.
 *
 * @param apiAttributes - Attributes as handed to the renderer (name → value, possibly `@`-suffixed).
 * @returns The same attributes by value, the `@` marker removed.
 */
export function apiAttributeSeed(apiAttributes: Readonly<Record<string, string>>): Map<string, string> {
  return new Map(Object.entries(apiAttributes).map(([name, value]) => [name, value.endsWith('@') ? value.slice(0, -1) : value]));
}
