import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { makeDocument } from './documents';
import { differences, MEASURES, readWithScanners, type Answer } from './measures';
import { SHORT_RUNS } from './short-runs';
import known from './known-differences.json';

/** Asciidoctor is an ES module, which the Jest of this package cannot load, so it answers from a process of its own. */
function asciidoctorAnswers(documents: readonly unknown[]): Answer[] {
  const run = spawnSync(process.execPath, [path.join(__dirname, 'asciidoctor-answers.mjs')], {
    input: JSON.stringify({ documents }),
    encoding: 'utf8',
    maxBuffer: 2 ** 28,
    // The limit of the hook cannot end a call that blocks, and Asciidoctor has documents it never finishes.
    timeout: 50_000,
  });
  if (run.status !== 0) throw new Error(`Asciidoctor did not answer: ${String(run.error ?? run.signal ?? run.stderr)}`);
  return JSON.parse(run.stdout) as Answer[];
}

/**
 * The readers of the editor and the server against Asciidoctor, on invented documents that are the same in every run.
 * `known-differences.json` lists those a reader gets wrong, by index. A document that is not listed and differs was
 * right before: fix the reader. A listed one that no longer differs is an improvement: write the list again with
 * `pnpm --filter @asciidocollab/web tool:compare-asciidoctor --known`, so that it cannot be lost unnoticed.
 */
describe.each(SHORT_RUNS)('documents of $kind compared with Asciidoctor', ({ kind, seed, count }) => {
  const documents = Array.from({ length: count }, (_, index) => makeDocument(kind, seed, index));
  let answers: Answer[];
  beforeAll(() => {
    answers = asciidoctorAnswers(documents);
  }, 60_000);

  it('gets an answer for nearly every document', () => {
    expect(answers).toHaveLength(count);
    expect(answers.filter((answer) => 'crash' in answer).length).toBeLessThan(count / 50);
  });

  it('finds the scanners wrong in the documents known to be, and in no other', () => {
    const found = Object.fromEntries(MEASURES.map((measure) => [measure, new Array<number>()]));
    for (const [index, document] of documents.entries()) {
      for (const measure of differences(readWithScanners(document), answers[index]!)) found[measure]!.push(index);
    }
    expect(found).toEqual(known[kind]);
  });
});
