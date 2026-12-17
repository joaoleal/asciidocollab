/**
 * Line endings around the conflict resolver. CodeMirror stores every line break as one character, so
 * offsets computed over a text with Windows line endings point further and further past the place they
 * mean. The resolver therefore merges and shows texts in which every break is `\n`
 * ({@link withUnixLineEndings}), and puts the file's own endings back into what it saves
 * ({@link restoreLineEndings}).
 */
import { diffLineUnits } from './three-way-merge';

/** What ends a line; a file's last line may have no ending at all. */
type LineEnding = '\n' | '\r\n' | '\r' | '';

/** Every line break CodeMirror recognises. */
const LINE_BREAK = /\r\n?|\n/g;

/** The versions of one file whose line endings a merged text takes over. */
export interface LineEndingSources {
  /** The merge base, or null when the file has none. */
  base: string | null;
  /** Our version. */
  ours: string;
  /** Their version. */
  theirs: string;
}

/** One version's lines, all ending in `\n`, with the ending each really has. */
interface VersionLines {
  units: string[];
  endings: LineEnding[];
  /** The ending most of its lines have, or null for a version without a line break. */
  usual: LineEnding | null;
}

/**
 * Rewrites every line break as `\n`, which is how CodeMirror counts and returns a document's text.
 *
 * @param text - A file's text with any mix of line breaks.
 * @returns The same lines, each ended by `\n`.
 */
export function withUnixLineEndings(text: string): string {
  return text.replaceAll(LINE_BREAK, '\n');
}

function toEnding(lineBreak: string): LineEnding {
  if (lineBreak === '\r\n' || lineBreak === '\r') return lineBreak;
  return '\n';
}

function usualEnding(endings: readonly LineEnding[]): LineEnding | null {
  const counts = new Map<LineEnding, number>();
  let usual: LineEnding | null = null;
  for (const ending of endings) {
    if (ending === '') continue;
    const count = (counts.get(ending) ?? 0) + 1;
    counts.set(ending, count);
    if (usual === null || count > (counts.get(usual) ?? 0)) usual = ending;
  }
  return usual;
}

function readVersion(text: string): VersionLines {
  const units: string[] = [];
  const endings: LineEnding[] = [];
  let from = 0;
  for (const match of text.matchAll(LINE_BREAK)) {
    units.push(`${text.slice(from, match.index)}\n`);
    endings.push(toEnding(match[0]));
    from = match.index + match[0].length;
  }
  if (from < text.length) {
    units.push(text.slice(from));
    endings.push('');
  }
  return { units, endings, usual: usualEnding(endings) };
}

/** For every line of `units`, the index of the same line in `version`, or undefined when it has none. */
function matchLines(units: readonly string[], version: VersionLines): Array<number | undefined> {
  const matched = Array.from<number | undefined>({ length: units.length });
  let line = 0;
  let other = 0;
  for (const change of [...diffLineUnits(units, version.units), null]) {
    const until = change === null ? units.length : change.fromA;
    while (line < until) matched[line++] = other++;
    if (change === null) break;
    line = change.toA;
    other = change.toB;
  }
  return matched;
}

/** The ending of one line of a version, or undefined when the version or the line does not exist. */
function endingIn(version: VersionLines | null, line: number | undefined): LineEnding | undefined {
  return version === null || line === undefined ? undefined : version.endings[line];
}

/** The three-way rule for one value: the side that changed it wins, and ours when both did. */
function mergeEnding<T>(base: T | null | undefined, ours: T, theirs: T): T {
  return ours === base ? theirs : ours;
}

/**
 * Gives a merged text the line endings of the versions it was made from, line by line, as a git merge
 * would: a line keeps the ending it has in those versions, and where only one side changed the ending,
 * that side wins. A line written by hand, and one only one version has, gets the file's usual ending.
 *
 * @param merged - The merged text, every line ended by `\n`.
 * @param sources - The versions as they were read, with their own endings.
 * @returns The same lines with the file's endings.
 */
export function restoreLineEndings(merged: string, sources: LineEndingSources): string {
  if (![sources.base, sources.ours, sources.theirs].some((text) => text?.includes('\r'))) return merged;

  const ours = readVersion(sources.ours);
  const theirs = readVersion(sources.theirs);
  const base = sources.base === null ? null : readVersion(sources.base);
  const usual = mergeEnding(base?.usual, ours.usual ?? theirs.usual, theirs.usual ?? ours.usual) ?? base?.usual ?? '\n';

  const { units } = readVersion(merged);
  const oursLines = matchLines(units, ours);
  const theirsLines = matchLines(units, theirs);
  const baseLines = base === null ? [] : matchLines(units, base);

  /** The ending of a line only one version has: its own when it is an odd one out, else the file's. */
  const lone = (version: VersionLines, ending: LineEnding): LineEnding => (ending === version.usual ? usual : ending);

  return units
    .map((unit, index) => {
      if (!unit.endsWith('\n')) return unit;
      const inOurs = endingIn(ours, oursLines[index]);
      const inTheirs = endingIn(theirs, theirsLines[index]);
      const inBase = endingIn(base, baseLines[index]);
      let ending = usual;
      if (inOurs !== undefined && inTheirs !== undefined) ending = mergeEnding(inBase, inOurs, inTheirs);
      else if (inOurs !== undefined) ending = lone(ours, inOurs);
      else if (inTheirs !== undefined) ending = lone(theirs, inTheirs);
      else if (base !== null && inBase !== undefined) ending = lone(base, inBase);
      return unit.slice(0, -1) + ending;
    })
    .join('');
}
