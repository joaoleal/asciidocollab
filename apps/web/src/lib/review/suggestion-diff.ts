/**
 * What a suggested change looks like: small enough to read in the line it changes, or a block of its
 * own, and which words differ. Every view of a suggestion (editor, rail, tray, project list) asks here,
 * so the same change is never drawn in two ways. Words are compared with the diff the commit views use.
 */
import type { SuggestionDto } from '@asciidocollab/shared';
import { diffWords, WORD_DIFF_MAX_LENGTH, type WordRange } from '@/lib/git/word-diff';
import { diffLineUnits, splitLineUnits } from '@/lib/git/three-way-merge';

/** The most lines a change may take or give to be shown inside its line; a longer one gets a block. */
export const INLINE_CHANGE_MAX_LINES = 3;

/** How many lines one block of a long change holds; each block's words are compared when it is seen. */
export const CHANGE_BLOCK_LINES = 40;

/** The most lines, old and new together, that are aligned to find what changed in a long change. */
const MAX_ALIGNED_LINES = 4000;

/** The least part of the longer text that must stay for a change to be shown word by word. */
const KEPT_WORDS_MIN_SHARE = 0.5;

/** A change to a text: what is there and what replaces it; either may be empty. */
export interface TextChange {
  /** The text the change removes. */
  before: string;
  /** The text it puts there. */
  after: string;
}

/** A run of a change shown in one line: kept, taken out or put in. */
export interface DiffPiece {
  /** What happens to the run. */
  kind: 'same' | 'removed' | 'added';
  /** Its characters. */
  text: string;
}

/**
 * Reads the change a suggestion makes.
 *
 * @param suggestion - Its expected and proposed text.
 * @returns The text removed and the text put there.
 */
export function changeOf(suggestion: Pick<SuggestionDto, 'expected' | 'text'>): TextChange {
  return { before: suggestion.expected.text, after: suggestion.text?.text ?? '' };
}

/**
 * Counts the lines of a text the way a reader does: a final line break starts no further line.
 *
 * @param text - Any run of the document or a proposal.
 * @returns The number of lines; none for an empty text.
 */
export function countLines(text: string): number {
  return splitLineUnits(text).length;
}

/**
 * Tells whether a change is too long to show inside its line.
 *
 * @param change - What is taken away and what comes instead.
 * @returns True when it takes or gives more than {@link INLINE_CHANGE_MAX_LINES} lines.
 */
export function isLongChange({ before, after }: TextChange): boolean {
  return Math.max(countLines(before), countLines(after)) > INLINE_CHANGE_MAX_LINES;
}

function lines(count: number): string {
  return `${count} ${count === 1 ? 'line' : 'lines'}`;
}

/**
 * Says how big a change is, in words.
 *
 * @param change - What is taken away and what comes instead.
 * @returns Such as `Replaces 5 lines with 8`.
 */
export function describeSize({ before, after }: TextChange): string {
  if (before === '') return `Adds ${lines(countLines(after))}`;
  if (after === '') return `Deletes ${lines(countLines(before))}`;
  return `Replaces ${lines(countLines(before))} with ${countLines(after)}`;
}

function countVisible(text: string): number {
  return text.replaceAll(/\s/g, '').length;
}

/** Whether so little stays that struck and added words in turns would read worse than one text after the other. */
function isMostlyRewritten({ before, after }: TextChange, pieces: readonly DiffPiece[]): boolean {
  // A text that only grows or only shrinks reads well however much of it is new.
  if (!pieces.some(({ kind }) => kind === 'removed') || !pieces.some(({ kind }) => kind === 'added')) return false;
  const kept = countVisible(pieces.filter(({ kind }) => kind === 'same').map(({ text }) => text).join(''));
  return kept < KEPT_WORDS_MIN_SHARE * Math.max(countVisible(before), countVisible(after));
}

/**
 * Splits a change into kept, removed and added words, in reading order.
 *
 * @param change - What is taken away and what comes instead.
 * @returns The runs; a text mostly rewritten, or too long to compare, is one removed and one added run.
 */
export function diffPieces(change: TextChange): DiffPiece[] {
  const { before, after } = change;
  const whole: DiffPiece[] = [
    { kind: 'removed', text: before },
    { kind: 'added', text: after },
  ];
  const pieces: DiffPiece[] = [];
  const push = (kind: DiffPiece['kind'], text: string) => {
    if (text !== '') pieces.push({ kind, text });
  };
  if (before.length + after.length > WORD_DIFF_MAX_LENGTH && before !== after) {
    return whole.filter(({ text }) => text !== '');
  }
  const { a: removed, b: added } = diffWords(before, after);
  let [positionBefore, positionAfter] = [0, 0];
  let [nextRemoved, nextAdded] = [0, 0];
  while (positionBefore < before.length || positionAfter < after.length) {
    const out = removed.at(nextRemoved);
    const into = added.at(nextAdded);
    const kept = Math.min((out?.from ?? before.length) - positionBefore, (into?.from ?? after.length) - positionAfter);
    push('same', before.slice(positionBefore, positionBefore + kept));
    positionBefore += kept;
    positionAfter += kept;
    if (out?.from === positionBefore) {
      push('removed', before.slice(out.from, out.to));
      positionBefore = out.to;
      nextRemoved += 1;
    }
    if (into?.from === positionAfter) {
      push('added', after.slice(into.from, into.to));
      positionAfter = into.to;
      nextAdded += 1;
    }
  }
  return isMostlyRewritten(change, pieces) ? whole : pieces;
}

/** One block of one side of a long change. */
export interface ChangeBlock {
  /** Offset of its first character in that side's text. */
  from: number;
  /** Its text, whole lines. */
  text: string;
}

/** A long change cut into blocks, whose changed words are found one block at a time. */
export interface BlockDiff {
  /** The blocks of each side, in order. */
  blocks: Readonly<Record<keyof TextChange, readonly ChangeBlock[]>>;
  /**
   * Finds the changed words of one block; nothing is compared before the first call.
   *
   * @param side - Which text.
   * @param index - Which of its blocks.
   * @returns The changed runs, as offsets inside the block.
   */
  changedWords(side: keyof TextChange, index: number): { from: number; to: number }[];
}

/** One changed stretch of lines, as character ranges, with its words compared at most once. */
interface ChangedStretch {
  before: { from: number; to: number };
  after: { from: number; to: number };
  words: Record<keyof TextChange, WordRange[]> | null;
}

function toBlocks(units: readonly string[]): ChangeBlock[] {
  const blocks: ChangeBlock[] = [];
  let from = 0;
  for (let index = 0; index < units.length; index += CHANGE_BLOCK_LINES) {
    const text = units.slice(index, index + CHANGE_BLOCK_LINES).join('');
    blocks.push({ from, text });
    from += text.length;
  }
  return blocks;
}

function lineOffsets(units: readonly string[]): number[] {
  const offsets = [0];
  for (const unit of units) offsets.push((offsets.at(-1) ?? 0) + unit.length);
  return offsets;
}

/** Compares the words of a changed stretch; one with nothing on the other side, or too long, changed throughout. */
function wordsOf(change: TextChange, stretch: ChangedStretch): Record<keyof TextChange, WordRange[]> {
  if (stretch.words !== null) return stretch.words;
  const before = change.before.slice(stretch.before.from, stretch.before.to);
  const after = change.after.slice(stretch.after.from, stretch.after.to);
  const comparable = before !== '' && after !== '' && before.length + after.length <= WORD_DIFF_MAX_LENGTH;
  const diff = comparable
    ? diffWords(before, after)
    : { a: [{ from: 0, to: before.length, kind: 'removed' as const }], b: [{ from: 0, to: after.length, kind: 'added' as const }] };
  stretch.words = { before: diff.a, after: diff.b };
  return stretch.words;
}

/**
 * Prepares a long change for showing block by block. Aligning the two texts and comparing words both
 * wait for the first question about a block, and a stretch is compared once however many blocks it spans.
 *
 * @param change - What is taken away and what comes instead.
 * @returns The blocks and the lazy comparison.
 */
export function createBlockDiff(change: TextChange): BlockDiff {
  const units = { before: splitLineUnits(change.before), after: splitLineUnits(change.after) };
  const blocks = { before: toBlocks(units.before), after: toBlocks(units.after) };
  let stretches: ChangedStretch[] | null = null;

  const align = (): ChangedStretch[] => {
    if (units.before.length + units.after.length > MAX_ALIGNED_LINES) {
      return [{ before: { from: 0, to: change.before.length }, after: { from: 0, to: change.after.length }, words: null }];
    }
    const offsets = { before: lineOffsets(units.before), after: lineOffsets(units.after) };
    return diffLineUnits(units.before, units.after).map((range) => ({
      before: { from: offsets.before[range.fromA], to: offsets.before[range.toA] },
      after: { from: offsets.after[range.fromB], to: offsets.after[range.toB] },
      words: null,
    }));
  };

  return {
    blocks,
    changedWords(side, index) {
      const block = blocks[side].at(index);
      if (block === undefined) return [];
      stretches ??= align();
      const end = block.from + block.text.length;
      return stretches
        .filter((stretch) => stretch[side].from < end && stretch[side].to > block.from)
        .flatMap((stretch) =>
          wordsOf(change, stretch)[side].map((range) => ({
            from: Math.max(0, stretch[side].from + range.from - block.from),
            to: Math.min(block.text.length, stretch[side].from + range.to - block.from),
          })),
        )
        .filter(({ from, to }) => from < to);
    },
  };
}
