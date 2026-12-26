import type { AttributeValues } from './attribute-values';

/** The doctype of a document that names none. */
export const DEFAULT_DOCTYPE = 'article';

/** The backend that makes man pages, and the doctype of all that is rendered to it. */
export const MAN_PAGE = 'manpage';

/** The backends that have a shorter name as well (`BACKEND_ALIASES`, `constants.js`). */
const BACKENDS_BY_SHORT_NAME: ReadonlyMap<string, string> = new Map([['html', 'html5'], ['docbook', 'docbook5']]);

/** The types of the files whose name is not that of what makes them (`DEFAULT_EXTENSIONS`, `constants.js`). */
const FILE_TYPES: ReadonlyMap<string, string> = new Map([['docbook', 'xml'], ['manpage', 'man'], ['asciidoc', 'adoc']]);

/** The width of a page of DocBook, in points, which the widths of the columns of a table are counted from. */
const DOCBOOK_PAGE_WIDTH = '425';

/** The names of the flags that say which doctype a document has, by itself and together with what it is rendered to. */
function doctypeFlags(doctype: string, attributes: Pick<ReadonlyMap<string, string>, 'get'>): string[] {
  const outputs = ['backend', 'basebackend'].flatMap((name) => {
    const value = attributes.get(name);
    return value === undefined ? [] : [`${name}-${value}-doctype-${doctype}`];
  });
  return [`doctype-${doctype}`, ...outputs];
}

/**
 * What Asciidoctor sets that depends on what the render gives: the flags of the doctype and of the backend, and what the output is.
 *
 * @param given - The attributes the render sets.
 * @returns The attributes to add where the render has not set them.
 */
export function defaultsBeside(given: ReadonlyMap<string, string>): Map<string, string> {
  const doctype = given.get('doctype') || DEFAULT_DOCTYPE;
  const found = new Map([['doctype', doctype], ['iconsdir', `${given.get('imagesdir') ?? './images'}/icons`]]);
  for (const flag of doctypeFlags(doctype, given)) found.set(flag, '');
  for (const name of ['backend', 'basebackend', 'filetype']) {
    const value = given.get(name);
    if (value !== undefined) found.set(`${name}-${value}`, '');
  }
  const fileType = given.get('filetype');
  if (fileType !== undefined) found.set('outfilesuffix', `.${fileType}`);
  if (given.get('basebackend') === 'html') found.set('htmlsyntax', 'html');
  return found;
}

/**
 * Changes the doctype and the flags that go with it (`Document._updateDoctypeAttributes`).
 *
 * @param values - The attributes of the document.
 * @param before - The doctype it has.
 * @param doctype - The one it gets.
 */
export function changeDoctype(values: AttributeValues, before: string, doctype: string): void {
  for (const flag of doctypeFlags(before, values)) values.delete(flag);
  for (const flag of doctypeFlags(doctype, values)) values.set(flag, '');
  values.set('doctype', doctype);
}

/** The name without the digits at its end. */
function withoutVersion(backend: string): string {
  let end = backend.length;
  while (end > 0 && backend.charAt(end - 1) >= '0' && backend.charAt(end - 1) <= '9') end--;
  return backend.slice(0, end);
}

/**
 * Changes what the document is rendered to and all that follows from it (`Document._updateBackendAttributes`).
 *
 * @param values - The attributes of the document.
 * @param written - The value of the entry: a name, or one with that of the backend it builds on behind a colon.
 * @param doctype - What the document is.
 * @param keepsSuffix - Whether the render has locked the ending of the output file.
 */
export function changeBackend(values: AttributeValues, written: string, doctype: string, keepsSuffix: boolean): void {
  if (written === '') return;
  const [own = '', base] = written.split(':', 2);
  const named = base ?? own;
  if (named.startsWith('xhtml')) values.set('htmlsyntax', 'xml');
  else if (named.startsWith('html') && !values.has('htmlsyntax')) values.set('htmlsyntax', 'html');
  if (written === values.get('backend')) return;
  const plain = named.startsWith('xhtml') ? named.slice(1) : named;
  const backend = base !== undefined && own !== '' ? own : (BACKENDS_BY_SHORT_NAME.get(plain) ?? plain);
  const kind = withoutVersion(backend);
  const fileType = FILE_TYPES.get(kind) ?? kind;

  for (const flag of doctypeFlags(doctype, values)) values.delete(flag);
  for (const [name, value] of [['backend', backend], ['basebackend', kind], ['filetype', fileType]] as const) {
    values.delete(`${name}-${values.get(name) ?? ''}`);
    values.set(name, value);
    values.set(`${name}-${value}`, '');
  }
  for (const flag of doctypeFlags(doctype, values)) values.set(flag, '');
  if (!keepsSuffix) values.set('outfilesuffix', `.${fileType}`);
  if (kind === 'docbook') values.set('pagewidth', DOCBOOK_PAGE_WIDTH);
  else values.delete('pagewidth');
}
