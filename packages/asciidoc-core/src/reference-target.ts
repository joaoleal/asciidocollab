/**
 * @file How a path is written as the target of an `include::`, `image::`/`image:` or cross reference, so
 * that every reader in the app takes it back as the same file.
 *
 * The app reads a target the way a browser reads an address: after `{attribute}` references are
 * replaced, percent escapes are decoded exactly once (the editor's resolution, the preview's includes
 * and images, the PDF export's includes and images). So a character the macro syntax cannot hold is
 * written as its escape (`[` as `%5B`), and everything else is written as it is, which keeps the common
 * case readable and identical to what plain Asciidoctor reads. An inline image and a cross reference are
 * read by Asciidoctor only after the inline substitutions, so there a character those would change is
 * escaped too (`John's` as `John%27s`, `logo@2x` as `logo%402x`); and a cross reference whose name
 * cannot start one is written from the current folder (`./-intro.adoc`). A block image's target is
 * copied into the HTML `src` attribute unescaped, so there the characters that would end that attribute
 * or tag (`"`, `<`, `>`) are escaped. A target that starts like a URI scheme (`fig:1.png`, `ch:one.adoc`)
 * is written from the current folder too (`./fig:1.png`): Asciidoctor, and a browser reading the address
 * it writes, would take it for a URL.
 *
 * What cannot be written at all is a name that already holds `%` followed by two hexadecimal digits:
 * `a%20b.png` written as it is names `a b.png`, and written as `a%2520b.png` it is refused, because an
 * escape that survives decoding is how a reference smuggles `..` past the sandbox. Nor can a target
 * start or end with whitespace: every reader trims it, escaped or not.
 */

import { startsLikeUriScheme } from './uri-target';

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
  // Asciidoctor copies the target into `src="…"` as it is, so these would end the attribute or the tag.
  'block-image': new Set(['[', '"', '<', '>']),
  'inline-image': new Set(['[']),
  // The first `#` separates the file from the anchor.
  'xref-macro': new Set(['[', '#']),
  // `,` starts the reference text and `<`/`>` end the brackets.
  'xref-angle': new Set(['[', '#', ',', '<', '>']),
};

const ESCAPE_REASON =
  'a name holding "%" followed by two hexadecimal digits (such as "%20") is read as an escaped character, so a reference cannot name it';

const EDGE_WHITESPACE_REASON = 'a reference drops the space at the start or end of a name, so it cannot name this one';

/**
 * Forms whose target Asciidoctor reads only after the inline substitutions that run before macros:
 * special characters, quotes and replacements. A character those would change must be escaped, or the
 * target Asciidoctor resolves is not the one written (`John's` becomes `John&#8217;s`).
 */
const INLINE_FORMS: ReadonlySet<ReferenceForm> = new Set(['inline-image', 'xref-macro', 'xref-angle']);

/**
 * Characters the inline substitutions act on wherever they stand: the HTML special characters, the
 * apostrophe, the quote marks, the passthrough marks and the backslash that escapes any of them. None is
 * common in a file name, so each is escaped rather than told apart by its neighbours.
 */
const ALWAYS_SUBSTITUTED: ReadonlySet<string> = new Set(['<', '>', '&', "'", '"', '*', '`', '^', '~', '+', '$', '\\', '#', '@']);

/** A copyright, registered or trademark sign written as letters in parentheses, which becomes the sign. */
const SIGN_AT = /^\((?:C|R|TM)\)/;

/** A character that belongs to a word, as Asciidoctor's quote rules read one. */
const WORD_CHARACTER = /^[\p{L}\p{M}\p{Nd}\p{Pc}]$/u;

/**
 * Whether `character` at `index` is a dot or a dash that, with its neighbours, makes an ellipsis or a
 * dash: three dots in a row, or two dashes. Every one of the run but the last is escaped, which keeps a
 * file's extension readable and its dot literal.
 */
function inReplacedRun(characters: readonly string[], index: number, character: '.' | '-'): boolean {
  if (characters[index + 1] !== character) return false;
  let start = index;
  while (start > 0 && characters[start - 1] === character) start -= 1;
  let end = index;
  while (end + 1 < characters.length && characters[end + 1] === character) end += 1;
  return end - start + 1 >= (character === '.' ? 3 : 2);
}

/**
 * Whether an underscore in `characters` can open or close emphasis: two in a row always can, and one
 * can where what comes before it is not a word character, `;`, `:` or `}`.
 */
function underscoresEmphasise(characters: readonly string[]): boolean {
  return characters.some(
    (character, index) =>
      character === '_' &&
      (characters[index + 1] === '_' || (index > 0 && !WORD_CHARACTER.test(characters[index - 1]) && !';:}'.includes(characters[index - 1]))),
  );
}

/**
 * Whether the character at `index` would be changed by the inline substitutions; see {@link INLINE_FORMS}.
 *
 * @param characters - The target's code points.
 * @param index - The position to decide.
 * @param underscores - Whether the target's underscores can make emphasis.
 * @returns True when the character must be escaped.
 */
function substituted(characters: readonly string[], index: number, underscores: boolean): boolean {
  const character = characters[index];
  if (ALWAYS_SUBSTITUTED.has(character)) return true;
  if (character === '_') return underscores;
  if (character === '.' || character === '-') return inReplacedRun(characters, index, character);
  return character === '(' && SIGN_AT.test(characters.slice(index, index + 4).join(''));
}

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
function mustEscape(characters: readonly string[], index: number, form: ReferenceForm, underscores: boolean): boolean {
  const character = characters[index];
  if (FORBIDDEN_IN_FORM[form].has(character)) return true;
  if (character === '{' && ATTRIBUTE_REFERENCE_AT.test(characters.slice(index).join(''))) return true;
  if (INLINE_FORMS.has(form) && substituted(characters, index, underscores)) return true;
  // `image::x` is a block macro, so an inline target cannot start with `:`.
  return index === 0 && form === 'inline-image' && character === ':';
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
  const written = escapedTarget(path, form);
  // A cross reference must start with one of a few characters, and an escape is not one of them; and a
  // target that starts like a URI scheme is read as a URL. Either way the path is written from the
  // current folder, which names the same file.
  const isXref = form === 'xref-macro' || form === 'xref-angle';
  const fromCurrentFolder = startsLikeUriScheme(written) || (isXref && !XREF_FIRST_CHARACTER.test([...written][0] ?? ''));
  return { ok: true, target: fromCurrentFolder ? escapedTarget(`./${path}`, form) : written };
}

/**
 * Writes `path` with the characters `form` cannot hold as they are escaped; see {@link referenceTargetFor}.
 *
 * @param path - The path to name, already free of escapes and edge whitespace.
 * @param form - The reference shape, whose syntax decides what is escaped.
 * @returns The path as written into the reference, unchanged when nothing needs an escape.
 */
function escapedTarget(path: string, form: ReferenceForm): string {
  const characters = [...path];
  const underscores = INLINE_FORMS.has(form) && underscoresEmphasise(characters);
  const escaped = characters.map((_, index) => mustEscape(characters, index, form, underscores));
  if (!escaped.includes(true)) return path;
  return characters
    .map((character, index) => (escaped[index] || character === '%' ? percentEncode(character) : character))
    .join('');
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
