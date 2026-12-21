import { composeJournaledEdits, textBefore, type JournaledEdit } from '../../src/text/journaled-edit';
import type { TextEdit } from '../../src/text/carry-over';
import { randomSequence } from './random-sequence';

function apply(text: string, edits: readonly TextEdit[]): string {
  let result = text;
  for (const edit of edits.toReversed()) result = result.slice(0, edit.from) + edit.insert + result.slice(edit.to);
  return result;
}

/** Up to three edits at random places of a text, some of them side by side. */
function randomEdits(text: string, random: () => number): JournaledEdit[] {
  const edits: JournaledEdit[] = [];
  let at = 0;
  for (let count = Math.floor(random() * 3); count >= 0; count -= 1) {
    const from = Math.min(text.length, at + Math.floor(random() * 6));
    const to = Math.min(text.length, from + Math.floor(random() * 5));
    const insert = 'xyz'.slice(0, Math.floor(random() * 4));
    if (from !== to || insert !== '') edits.push({ from, to, insert, removed: text.slice(from, to) });
    at = to + 1;
    if (at > text.length) break;
  }
  return edits;
}

/** A text and what became of it in a number of revisions. */
function history(revisions: number, random: () => number) {
  const texts = ['The quick brown fox jumps over the lazy dog'];
  const edits: JournaledEdit[][] = [];
  for (let index = 0; index < revisions; index += 1) {
    const text = texts[index];
    const made = randomEdits(text, random);
    edits.push(made);
    texts.push(apply(text, made));
  }
  return { texts, edits };
}

describe('edits that know what they removed', () => {
  it('compose to one list that knows what the two together removed', () => {
    const composed = composeJournaledEdits([{ from: 1, to: 3, insert: 'XY', removed: 'bc' }], [{ from: 2, to: 4, insert: '', removed: 'Yd' }]);
    expect(composed).toEqual([{ from: 1, to: 4, insert: 'X', removed: 'bcd' }]);
  });

  it('forget what was typed and removed again in between', () => {
    expect(composeJournaledEdits([{ from: 1, to: 1, insert: 'x', removed: '' }], [{ from: 1, to: 2, insert: '', removed: 'x' }])).toEqual([]);
  });

  it('compose to what was in the original text, for any two lists', () => {
    const random = randomSequence(20_261_221);
    for (let round = 0; round < 2000; round += 1) {
      const { texts, edits } = history(2, random);
      const composed = composeJournaledEdits(edits[0], edits[1]);
      expect(apply(texts[0], composed)).toBe(texts[2]);
      for (const { from, to, removed } of composed) expect(removed).toBe(texts[0].slice(from, to));
    }
  });
});

describe('textBefore', () => {
  it('gives the text a document had before any number of revisions', () => {
    const random = randomSequence(7);
    for (let round = 0; round < 200; round += 1) {
      const { texts, edits } = history(round % 20, random);
      expect(textBefore(texts.at(-1) ?? '', edits)).toBe(texts[0]);
    }
  });
});
