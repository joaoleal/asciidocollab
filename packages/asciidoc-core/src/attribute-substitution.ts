/**
 * A `{name}` attribute reference in a macro target / value. Names are case-insensitive.
 * The negative lookbehind excludes `\{name}` — backslash escapes the reference so
 * Asciidoctor emits a literal `{name}` instead of the value (AsciiDoc escape semantics).
 */
const ATTR_REF_RE = /(?<!\\)\{([A-Za-z0-9][\w-]*)\}/g;

/**
 * The character-replacement attributes every Asciidoctor document defines unless it overrides them.
 * `{startsb}` and `{endsb}` are how a hand-written `include::` or `image::` target spells a bracket the
 * macro syntax cannot hold, so the readers in the app must know them as Asciidoctor does.
 */
const BUILT_IN_CHARACTER_ATTRIBUTES: ReadonlyMap<string, string> = new Map([
  ['blank', ''],
  ['empty', ''],
  ['sp', ' '],
  ['nbsp', '\u00A0'],
  ['zwsp', '\u200B'],
  ['wj', '\u2060'],
  ['apos', "'"],
  ['quot', '"'],
  ['lsquo', '\u2018'],
  ['rsquo', '\u2019'],
  ['ldquo', '\u201C'],
  ['rdquo', '\u201D'],
  ['deg', '\u00B0'],
  ['plus', '+'],
  ['brvbar', '\u00A6'],
  ['vbar', '|'],
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['startsb', '['],
  ['endsb', ']'],
  ['caret', '^'],
  ['asterisk', '*'],
  ['tilde', '~'],
  ['backslash', '\\'],
  ['backtick', '`'],
  ['two-colons', '::'],
  ['two-semicolons', ';;'],
  ['cpp', 'C++'],
  ['pp', '++'],
]);

/**
 * The text an Asciidoctor built-in character attribute renders as (`nbsp` → a no-break space, `cpp` →
 * `C++`, `empty` → nothing), so a text consumer can read `{nbsp}` the way a reader sees it.
 *
 * @param name - The attribute name, in any case.
 * @returns The built-in value, or `undefined` when `name` is not a built-in character attribute.
 */
export function builtInCharacterAttribute(name: string): string | undefined {
  return BUILT_IN_CHARACTER_ATTRIBUTES.get(name.toLowerCase());
}

/**
 * Replace `{name}` attribute references with their values, resolving nested references up to
 * `maxDepth` passes (a self-referential value therefore cannot loop forever). Names are
 * case-insensitive (Asciidoctor downcases them); Asciidoctor's built-in character attributes
 * (`{startsb}`, `{sp}`, …) apply unless `attributes` overrides them; unknown references are left
 * verbatim so the target simply fails to resolve rather than silently changing.
 *
 * This is the single authority for `{ref}` expansion, shared by the include/image path resolvers
 * (web + domain) and `ifeval` operand resolution so the rule cannot drift between sites.
 *
 * @param target - The raw macro target / value.
 * @param attributes - Attribute name (lowercase) → value map.
 * @param maxDepth - Maximum expansion passes (default 10).
 * @returns The target with all known attribute references expanded.
 */
export function substitutePathAttributes(
  target: string,
  attributes: ReadonlyMap<string, string>,
  maxDepth = 10,
): string {
  let result = target;
  for (let depth = 0; depth < maxDepth; depth += 1) {
    let changed = false;
    result = result.replaceAll(ATTR_REF_RE, (whole, name: string) => {
      const key = name.toLowerCase();
      const value = attributes.get(key) ?? BUILT_IN_CHARACTER_ATTRIBUTES.get(key);
      if (value === undefined) return whole;
      changed = true;
      return value;
    });
    if (!changed) break;
  }
  return result;
}
