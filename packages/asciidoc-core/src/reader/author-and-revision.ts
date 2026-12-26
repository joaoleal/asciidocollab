const WORD = String.raw`\p{Alphabetic}\p{N}\p{Pc}`;
/** The characters JavaScript takes for the end of a line, which the `.` of a pattern does not match. */
const INNER_BREAKS = ['\r', '\u{2028}', '\u{2029}'] as const;
const NAME = new RegExp(String.raw`^[${WORD}][${WORD}\-'.]*$`, 'u');

/** The parts of a name: the first, and as far as there are any the middle and the last one. */
interface AuthorName {
  readonly first: string;
  readonly middle?: string;
  readonly last?: string;
  /** The full name, where it is not the parts put together. */
  readonly full?: string;
  readonly email?: string;
}

const spaced = (name: string): string => name.replaceAll('_', ' ');

/** An author as the author line gives it: up to three names and an address in angle brackets (`AuthorInfoLineRx`). */
function authorOnLine(text: string): AuthorName {
  const open = text.endsWith('>') ? text.lastIndexOf(' <') : -1;
  const email = open === -1 ? '' : text.slice(open + 2, -1);
  const names = (email === '' ? text : text.slice(0, open)).split(/ +/).filter((name) => name !== '');
  if (names.length === 0 || names.length > 3 || text.startsWith(' ') || text.endsWith(' ') || email.includes('>') || !names.every((name) => NAME.test(name))) {
    const whole = text.replaceAll(/ {2,}/g, ' ').trim();
    return { first: whole, full: whole };
  }
  return { ...namesOf(names), ...(email !== '' && { email }) };
}

/** A text without what stands between angle brackets. */
function withoutTags(text: string): string {
  let result = '';
  let copied = 0;
  for (let open = text.indexOf('<'); open !== -1; open = text.indexOf('<', open + 1)) {
    const close = text.indexOf('>', open + 1);
    if (close === -1) break;
    if (close === open + 1) continue;
    result += text.slice(copied, open);
    copied = close + 1;
    open = close;
  }
  return result + text.slice(copied);
}

/** An author as an attribute gives it, where every word is part of the name. */
function authorInAttribute(text: string): AuthorName {
  const words = withoutTags(text).split(/\s+/).filter((word) => word !== '');
  const names = namesOf(words.length > 3 ? [...words.slice(0, 2), words.slice(2).join(' ')] : words);
  return text.includes('<') ? { ...names, full: spaced(text) } : names;
}

function namesOf([first = '', second, third]: readonly string[]): AuthorName {
  if (second === undefined) return { first: spaced(first) };
  return third === undefined ? { first: spaced(first), last: spaced(second) } : { first: spaced(first), middle: spaced(second), last: spaced(third) };
}

/** The attributes of one author, before any number is put behind their names. */
function attributesOf({ first, middle, last, full, email }: AuthorName): Array<readonly [string, string]> {
  const names = [first, middle, last].filter((name) => name !== undefined);
  return [
    ['author', full ?? names.join(' ')],
    ['firstname', first],
    ...(middle === undefined ? [] : [['middlename', middle] as const]),
    ...(last === undefined ? [] : [['lastname', last] as const]),
    ['authorinitials', names.map((name) => name[0] ?? '').join('')],
    ...(email === undefined ? [] : [['email', email] as const]),
  ];
}

/**
 * The authors a line or an `authors` attribute names, between which stands a semicolon.
 *
 * @param text - The line, or the value.
 * @returns One text for each.
 */
export const splitAuthors = (text: string): string[] => text.split(/;(?: |$)/);

/**
 * The attributes that name the authors of a document (`Parser.processAuthors`): `author`, `firstname`, `email` and so on,
 * with a number behind each name as soon as there is a second author.
 *
 * @param entries - The authors, each as it is written.
 * @param source - Where they come from. Only on the author line can an address stand behind a name.
 * @returns The attributes and their values.
 */
export function authorAttributes(entries: readonly string[], source: 'line' | 'attribute'): ReadonlyMap<string, string> {
  const authors = entries.filter((entry) => entry !== '').map((entry) => attributesOf(source === 'line' ? authorOnLine(entry) : authorInAttribute(entry)));
  const found = new Map<string, string>(authors[0]);
  for (const [index, author] of authors.length > 1 ? authors.entries() : []) {
    for (const [name, value] of author) found.set(`${name}_${index + 1}`, value);
  }
  if (authors.length > 0) found.set('authors', authors.map((author) => author[0]?.[1] ?? '').join(', '));
  found.set('authorcount', String(authors.length));
  return found;
}

/** Where the text behind the number of a revision can start, the likeliest place first. */
function* datesIn(text: string): Generator<{ readonly number?: string; readonly rest: string }> {
  const digits = text.search(/[\d{]/);
  const numberStart = digits === -1 ? text.length : digits;
  // Only the words before a number, or before a comma, may hold a line separator.
  const lastBreak = Math.max(...INNER_BREAKS.map((character) => text.lastIndexOf(character)));
  for (let comma = lastBreak > numberStart ? -1 : text.indexOf(',', numberStart); comma !== -1; comma = text.indexOf(',', comma + 1)) {
    yield { number: text.slice(numberStart, comma), rest: text.slice(comma + 1) };
  }
  for (let comma = text.lastIndexOf(',', numberStart - 1); comma > lastBreak && comma < numberStart; comma = comma === 0 ? -1 : text.lastIndexOf(',', comma - 1)) {
    yield { number: '', rest: text.slice(comma + 1) };
  }
  if (lastBreak === -1) yield { rest: text };
}

/**
 * The attributes a revision line sets (`RevisionInfoLineRx`): `revnumber`, `revdate` and `revremark`, each where the line
 * has one.
 *
 * @param text - The line below the author line.
 * @returns The attributes, or null for a line that is no revision, which is one that begins with a colon.
 */
export function revisionAttributes(text: string): ReadonlyMap<string, string> | null {
  for (const { number, rest } of datesIn(text)) {
    if (rest.startsWith(':')) continue;
    const inked = rest.replace(/^ +(?!:)/, '');
    const colon = inked.indexOf(':');
    // A comma before the colon belongs to neither, unless the line starts with it.
    const before = colon === -1 ? inked : inked.slice(0, colon);
    const date = (colon === -1 || (colon === 1 && inked.length === text.length) ? before : before.replace(/,$/, '')).trim();
    const remark = colon === -1 ? '' : inked.slice(colon + 1).trim();
    const found = new Map<string, string>();
    if (number !== undefined && number !== '') found.set('revnumber', number.trimEnd());
    if (!number && date.startsWith('v')) found.set('revnumber', date.slice(1));
    else if (date !== '') found.set('revdate', date);
    if (remark !== '') found.set('revremark', remark);
    return found;
  }
  return null;
}
