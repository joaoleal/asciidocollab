import { selectTaggedLines } from '../extraction/include-selectors';
import type { ListedAttributes } from './attribute-list';
import { BYTE_ORDER_MARK, linesOf, offsetIn, partOf, withoutTrailingBlanks, type SourceLine } from './source-line';

/** Wider indents than anybody writes are cut, so that one number cannot fill the memory. */
const MAX_INDENT = 100;

/** The names or ranges in a value, which stand between commas, or where there are none between semicolons. */
const partsOf = (value: string): string[] => value.split(value.includes(',') ? ',' : ';');

/**
 * The lines whose numbers a value of `lines` names, or null for a value without any number, which asks for nothing.
 * Asciidoctor goes through the file once and waits for the lowest number that is left. A number no line has keeps out
 * what stands behind it.
 */
function linesNumbered(lines: readonly SourceLine[], value: string): readonly SourceLine[] | null {
  const starts = new Map<number, number>();
  const add = (first: number, last: number): void => {
    // The number behind that of the last line stands for all that no line has.
    const from = Math.min(Math.max(0, first), lines.length + 1);
    starts.set(from, Math.max(starts.get(from) ?? 0, Math.min(last, lines.length + 1)));
  };
  let isOpen = false;
  for (const part of partsOf(value)) {
    const at = part.indexOf('..');
    const first = Number.parseInt(part, 10);
    const last = at === -1 ? first : Number.parseInt(part.slice(at + 2), 10);
    const goesOn = at !== -1 && (part.length === at + 2 || last < 0);
    if (Number.isNaN(first) && (at === -1 || goesOn)) {
      // What is no number is waited for in vain.
      if (starts.size === 0) return [];
      break;
    }
    if (goesOn) add(first, first);
    else if (first <= last) add(first, last);
    isOpen ||= goesOn;
  }
  if (starts.size === 0) return null;
  if (starts.has(0)) return [];
  let covered = 0;
  let highest = 0;
  for (const last of starts.values()) highest = Math.max(highest, last);
  return lines.filter((_, index) => {
    covered = Math.max(covered, starts.get(index + 1) ?? 0);
    return index < covered || (isOpen && index >= highest);
  });
}

/**
 * The lines of a file as a selection counts them: with the blanks at their ends, by which a tag may be none, and with a
 * lone `\r` as a character like any other.
 */
function countedLines(content: string, file: string): readonly SourceLine[] {
  const lines = linesOf(content, file, false);
  const isJoined = ({ from }: SourceLine): boolean => from > 0 && content[from - 1] === '\r';
  if (!lines.some((line) => isJoined(line))) return lines;
  const counted: SourceLine[] = [];
  let first = lines[0];
  for (const [index, line] of lines.entries()) {
    const next = lines[index + 1];
    if (next !== undefined && isJoined(next)) continue;
    if (first !== undefined) counted.push({ ...first, text: content.slice(first.from, line.from + line.text.length) });
    first = next;
  }
  return counted;
}

/** The lines an include asks for by number or tag, or null where it asks for all of them. */
function selectedLines(content: string, file: string, attributes: ListedAttributes): readonly SourceLine[] | null {
  const numbers = attributes.get('lines')?.text;
  if (numbers) return linesNumbered(countedLines(content, file), numbers);
  const tag = attributes.get('tag');
  const names = (tag === undefined ? partsOf(attributes.get('tags')?.text ?? '') : [tag.text ?? '']).filter((name) => name !== '' && name !== '!');
  if (names.length === 0) return null;
  const lines = countedLines(content, file);
  const selected = new Set(selectTaggedLines(lines, names).map((line) => line.number));
  return lines.filter((line) => selected.has(line.number));
}

/**
 * Leaves out what stands above a document between two lines of `---` or `+++` (`skip-front-matter`).
 *
 * @param lines - The lines of a file.
 * @returns The lines below the front matter, or all of them where there is none or it does not end.
 */
export function withoutFrontMatter(lines: readonly SourceLine[]): readonly SourceLine[] {
  const mark = lines[0]?.text;
  if (mark !== '---' && mark !== '+++') return lines;
  return lines.slice(lines.findIndex((line, index) => index > 0 && line.text === mark) + 1);
}

/** Gives the lines another indent, keeping how far they stand apart (`indent=` on an include). */
function withIndent(lines: readonly SourceLine[], indent: number): SourceLine[] {
  let common = Infinity;
  for (const { text } of lines) if (text !== '') common = Math.min(common, text.length - text.trimStart().length);
  const blanks = ' '.repeat(indent);
  return lines.map((line) => (line.text === '' ? line : { ...line, text: blanks + line.text.slice(common), from: offsetIn(line, common), added: indent }));
}

/**
 * The lines an include directive puts in its place (`PreprocessorReader.pushInclude`).
 *
 * @param content - The text of the file.
 * @param file - The name its lines carry.
 * @param trims - Whether it is AsciiDoc, where the blanks at the end of a line mean nothing.
 * @param attributes - What stands between the brackets of the directive.
 * @returns The lines. The last is blank when a selection reaches the line break at the end of the file.
 */
export function includedLines(content: string, file: string, trims: boolean, attributes: ListedAttributes): readonly SourceLine[] {
  // The line break at the end of a file starts no line. One that holds only blanks is a line all the same.
  const selected = selectedLines(content, file, attributes);
  const all = selected ?? linesOf(content, file, trims);
  let lines = selected === null && (content === '' || /[\r\n]$/.test(content)) ? all.slice(0, -1) : all;
  if (selected !== null && trims) lines = lines.map((line) => ({ ...line, text: withoutTrailingBlanks(line.text) }));
  const [first] = lines;
  // The mark of the encoding goes from the first line that is taken, wherever that stands in the file.
  if (selected !== null && first !== undefined && first.number > 1 && first.text.startsWith(BYTE_ORDER_MARK)) lines = [partOf(first, 1), ...lines.slice(1)];
  if (attributes.has('skip-front-matter-option')) lines = withoutFrontMatter(lines);
  const indent = attributes.get('indent')?.text;
  if (indent === undefined || indent === null || lines.length === 0) return lines;
  const width = Number.parseInt(indent, 10) || 0;
  // Asciidoctor.js stops with an error at an indent below 0, by which AsciiDoc leaves the lines as they are.
  return width < 0 ? lines : withIndent(lines, Math.min(MAX_INDENT, width));
}
