/**
 * @file How a path is written as the target of an `include::`, `image::`/`image:` or cross reference, so
 * that every reader in the app takes it back as the same file.
 *
 * The app reads a target the way a browser reads an address: after `{attribute}` references are
 * replaced, percent escapes are decoded exactly once (the editor's resolution, the preview's includes
 * and images, the PDF export's includes and images). So a character the macro syntax cannot hold is
 * written as its escape (`[` as `%5B`), and everything else is written as it is, which keeps the common
 * case readable and identical to what plain Asciidoctor reads.
 *
 * What cannot be written at all is a name that already holds `%` followed by two hexadecimal digits:
 * `a%20b.png` written as it is names `a b.png`, and written as `a%2520b.png` it is refused, because an
 * escape that survives decoding is how a reference smuggles `..` past the sandbox. Nor can a target
 * start or end with whitespace: every reader trims it, escaped or not.
 */

/** The shape of the reference a target is written into; each has its own syntax limits. */
export type ReferenceForm = 'include' | 'block-image' | 'inline-image' | 'xref-macro' | 'xref-angle';

/** A path written as a target, or the reason no target can name it. */
export type ReferenceTargetResult =
  | {
      /** A target was found. */
      readonly ok: true;
      /** The text to write between the macro name and its `[`, or between `<<` and `>>`. */
      readonly target: string;
    }
  | {
      /** No target names this path. */
      readonly ok: false;
      /** Why, in words a user can act on. */
      readonly reason: string;
    };

/** A percent sign followed by two hexadecimal digits: what a reader decodes as an escaped character. */
const PERCENT_ESCAPE = /%[0-9A-Fa-f]{2}/;

/** An attribute reference, which every reader replaces before it looks at the path. */
const ATTRIBUTE_REFERENCE_AT = /^\{[A-Za-z0-9][\w-]*\}/;

/** Characters Asciidoctor accepts as the first one of a cross-reference target. */
const XREF_FIRST_CHARACTER = /^[\p{L}\p{M}\p{Nd}\p{Pc}#/.:{]$/u;

/** Characters each form cannot hold anywhere in its target, beyond the `[` no macro can hold. */
const FORBIDDEN_IN_FORM: Readonly<Record<ReferenceForm, ReadonlySet<string>>> = {
  include: new Set(['[']),
  'block-image': new Set(['[']),
  'inline-image': new Set(['[']),
  // The first `#` separates the file from the anchor.
  'xref-macro': new Set(['[', '#']),
  // `,` starts the reference text and `<`/`>` end the brackets.
  'xref-angle': new Set(['[', '#', ',', '<', '>']),
};

const ESCAPE_REASON =
  'a name holding "%" followed by two hexadecimal digits (such as "%20") is read as an escaped character, so a reference cannot name it';

const EDGE_WHITESPACE_REASON = 'a reference drops the space at the start or end of a name, so it cannot name this one';

/** Whitespace at the start or the end, which every reader trims from a target, escaped or not. */
const EDGE_WHITESPACE = /^\s|\s$/u;

/**
 * Percent-encodes one character as the UTF-8 escapes a reader decodes back to it.
 *
 * @param character - One code point.
 * @returns Its escapes, such as `%5B`.
 */
function percentEncode(character: string): string {
  let encoded = '';
  for (const byte of new TextEncoder().encode(character)) {
    encoded += `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
  }
  return encoded;
}

/**
 * Whether the character at `index` must be written as an escape in `form`, `%` aside.
 *
 * @param characters - The target's code points.
 * @param index - The position to decide.
 * @param form - The reference shape.
 * @returns True when the character cannot be written as it is.
 */
function mustEscape(characters: readonly string[], index: number, form: ReferenceForm): boolean {
  const character = characters[index];
  if (FORBIDDEN_IN_FORM[form].has(character)) return true;
  if (character === '{' && ATTRIBUTE_REFERENCE_AT.test(characters.slice(index).join(''))) return true;
  if (index === 0) {
    // `image::x` is a block macro, so an inline target cannot start with `:`.
    if (form === 'inline-image' && character === ':') return true;
    if ((form === 'xref-macro' || form === 'xref-angle') && !XREF_FIRST_CHARACTER.test(character)) return true;
  }
  return false;
}

/**
 * Why no reference can name a file called `name`, or null when one can.
 *
 * @param name - A file or folder name, or a whole project-relative path.
 * @returns The reason, or null.
 */
export function unreferenceableNameReason(name: string): string | null {
  if (PERCENT_ESCAPE.test(name)) return ESCAPE_REASON;
  // A name ends every target that names it; where it starts, a folder or `../` usually comes first.
  if (/\s$/u.test(name)) return EDGE_WHITESPACE_REASON;
  return null;
}

/**
 * Writes `path` as the target of a reference of the given form, escaping only what the form's syntax
 * cannot hold. Once anything is escaped, every `%` is escaped too, because a reader decodes all escapes
 * of a target or none of them.
 *
 * @param path - The path to name, relative to wherever the form resolves from (`/` between folders).
 * @param form - The shape of the reference the target goes into.
 * @returns The target, or the reason no target can name the path.
 */
export function referenceTargetFor(path: string, form: ReferenceForm): ReferenceTargetResult {
  if (PERCENT_ESCAPE.test(path)) return { ok: false, reason: ESCAPE_REASON };
  if (EDGE_WHITESPACE.test(path)) return { ok: false, reason: EDGE_WHITESPACE_REASON };
  const characters = [...path];
  const escaped = characters.map((_, index) => mustEscape(characters, index, form));
  if (!escaped.includes(true)) return { ok: true, target: path };
  const target = characters
    .map((character, index) => (escaped[index] || character === '%' ? percentEncode(character) : character))
    .join('');
  return { ok: true, target };
}

/**
 * The form of a reference, read from the start of its macro text.
 *
 * @param kind - What the reference points at.
 * @param macroText - The reference as written, starting at its macro name or `<<`.
 * @returns The form whose syntax rules a new target must follow.
 */
export function referenceFormOf(kind: 'include' | 'image' | 'xref', macroText: string): ReferenceForm {
  if (kind === 'include') return 'include';
  if (kind === 'image') return macroText.startsWith('image::') ? 'block-image' : 'inline-image';
  return macroText.startsWith('<<') ? 'xref-angle' : 'xref-macro';
}
