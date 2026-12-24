import { withUnixLineEndings } from '@asciidocollab/asciidoc-core';

/** A change as the person who decides about it reads it. */
export interface DescribedChange {
  /** The first line it is on, from 1. */
  readonly line: number;
  /** The text it removes; empty when it only adds. */
  readonly expected: string;
  /** The text it puts there; empty when it only removes. */
  readonly replacement: string;
}

/** What a batch does to its file. */
export interface DescribedEdit {
  /** The file's project path. */
  readonly path: string;
  /** Its changes, in the order of the request. */
  readonly changes: readonly DescribedChange[];
  /** Characters that disappear. */
  readonly removedChars: number;
  /** The file's length in characters. */
  readonly documentChars: number;
}

/** Says what one change does, with its whole text: a person approves exactly this. */
function changeLine({ line, expected, replacement }: DescribedChange): string {
  const before = withUnixLineEndings(expected);
  const after = withUnixLineEndings(replacement);
  if (after === '') return `Line ${line}: removes “${before}”`;
  return before === '' ? `Line ${line}: adds “${after}”` : `Line ${line}: replaces “${before}” with “${after}”`;
}

/**
 * Says exactly what an edit would do to a file, for the person who approves it.
 *
 * @param edit - The file and the changes that fit it.
 * @returns A line that sums it up, then one for each change with its complete text.
 */
export function editEffects({ path, changes, removedChars, documentChars }: DescribedEdit): string[] {
  const places = changes.length === 1 ? '1 place' : `${changes.length} places`;
  return [
    `Changes ${path} in ${places} and removes ${removedChars} of its ${documentChars} characters.`,
    ...changes.map((change) => changeLine(change)),
  ];
}
