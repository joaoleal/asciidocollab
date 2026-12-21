/** More columns than any table has; a number an author mistypes must not size anyone's work. */
export const MAX_COLUMNS = 200;

/** The `cols` attribute in a block attribute line, its value in one of the groups. */
export const COLS_ATTRIBUTE_RE = /(?<![\w-])cols[ \t]*=[ \t]*(?:"([^"]*)"|'([^']*)'|([^\s"',\]]+))/;

/**
 * The columns a `cols` value declares, one entry each, by Asciidoctor's rule: `3` is three plain columns,
 * `2*m` two of that kind, and an empty entry a default column.
 *
 * @param cols - The attribute's value (`1,l`, `3*`, `2*>m,1`, `3`).
 * @returns Each column's own specifier, without a multiplier; none for an empty value.
 */
export function columnEntries(cols: string): string[] {
  const value = cols.replaceAll(/[ \t]/g, '');
  if (value === '') return [];
  if (/^\d+$/.test(value)) return Array.from({ length: Math.min(MAX_COLUMNS, Number.parseInt(value, 10)) }, () => '1');
  const entries: string[] = [];
  for (const entry of value.split(value.includes(',') ? ',' : ';')) {
    const multiplier = /^(\d+)\*/.exec(entry);
    const copies = multiplier === null ? 1 : Number.parseInt(multiplier[1], 10);
    const own = multiplier === null ? entry : entry.slice(multiplier[0].length) || '1';
    for (let copy = 0; copy < copies && entries.length < MAX_COLUMNS; copy++) entries.push(own);
  }
  return entries;
}

/**
 * Writes a `cols` value from its columns.
 *
 * @param entries - Each column's specifier.
 * @returns The value; a lone plain number is written `1`, since by itself it would count columns.
 */
export function columnsValue(entries: readonly string[]): string {
  return entries.length === 1 && /^\d*$/.test(entries[0]) ? '1' : entries.join(',');
}
