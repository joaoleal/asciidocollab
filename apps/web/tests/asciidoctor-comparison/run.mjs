/**
 * The long comparison with Asciidoctor, started by hand (it checks no fixed set, so it is no test):
 *
 *   pnpm --filter @asciidocollab/web tool:compare-asciidoctor --kind=regions --seed=7 --seconds=60 --before=origin/main
 *
 *   --kind       plain, regions, includes, books, rare, chapters, or files: the repository's own documents with random edits
 *   --seed       decides the documents; a run with the same seed makes the same ones in the same order
 *   --seconds    how long to go on
 *   --before     a git revision: every document its code reads right and this code reads wrong is printed
 *   --only       the index of one document, to print all that was found in it
 *   --show       how many of the other differences to print for each measure (default 3)
 *   --known      writes what the short run of the tests knows to differ (known-differences.json) and ends. It
 *                refuses when a document that is not listed is wrong now
 *   --accept     with --known: lists such documents too, for new documents or another version of Asciidoctor
 *
 * It exits with 1 when a document was right before and is wrong now, and with 2 when it could not compare.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';
import { answer, IncludeFolder } from './asciidoctor-answers.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.join(HERE, '..', '..');
const ROOT = path.join(WEB, '..', '..');

const KINDS = ['plain', 'regions', 'includes', 'books', 'rare', 'chapters', 'files'];

/** Ends the run because it cannot compare anything. */
function refuse(reason) {
  console.error(reason);
  process.exit(2);
}

function readOptions() {
  try {
    return parseArgs({
      // pnpm hands on the `--` that some write before the options.
      args: process.argv.slice(2).filter((argument) => argument !== '--'),
      options: {
        kind: { type: 'string', default: 'plain' },
        seed: { type: 'string', default: '1' },
        seconds: { type: 'string', default: '60' },
        before: { type: 'string' },
        only: { type: 'string' },
        show: { type: 'string', default: '3' },
        known: { type: 'boolean', default: false },
        accept: { type: 'boolean', default: false },
      },
    }).values;
  } catch (error) {
    return refuse(error.message);
  }
}

const options = readOptions();
if (!KINDS.includes(options.kind)) refuse(`--kind is one of ${KINDS.join(', ')}, not ${options.kind}`);
for (const name of ['seed', 'seconds', 'only', 'show']) {
  if (options[name] !== undefined && !/^\d+$/.test(options[name])) refuse(`--${name} is a whole number, not ${options[name]}`);
}

const scratch = mkdtempSync(path.join(tmpdir(), 'asciidoctor-comparison-run-'));
const folder = new IncludeFolder();
process.on('exit', () => {
  folder.remove();
  rmSync(scratch, { recursive: true, force: true });
});

/** Builds this folder's TypeScript against the sources below a root, and loads it. */
async function loadAgainst(root, name) {
  const outfile = path.join(scratch, `${name}.mjs`);
  await build({
    entryPoints: [path.join(HERE, 'run-entry.ts')],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    logLevel: 'error',
    // A function an older revision does not have yet is undefined there, which the measures allow for.
    logOverride: { 'import-is-undefined': 'silent' },
    alias: { '@': path.join(root, 'apps/web/src'), '@asciidocollab/asciidoc-core': path.join(root, 'packages/asciidoc-core/src/index.ts') },
    nodePaths: [path.join(WEB, 'node_modules')],
  });
  return import(pathToFileURL(outfile).href);
}

/** The sources of a revision, copied out of git without touching the working tree. */
function sourcesOf(revision) {
  const root = path.join(scratch, 'before');
  mkdirSync(root);
  const archive = execFileSync('git', ['-C', ROOT, 'archive', revision, 'packages/asciidoc-core/src', 'apps/web/src/lib'], { maxBuffer: 2 ** 30 });
  execFileSync('tar', ['-x', '-C', root], { input: archive });
  return root;
}

async function loadRevision(revision) {
  try {
    return await loadAgainst(sourcesOf(revision), 'before');
  } catch (error) {
    return refuse(`${revision} cannot be compared: it is no revision here, or too old to have what measures.ts imports.\n${error.message}`);
  }
}

const now = await loadAgainst(ROOT, 'now');
const before = options.before ? await loadRevision(options.before) : null;
const seed = Number(options.seed);

async function writeKnownDifferences() {
  const file = path.join(HERE, 'known-differences.json');
  const listed = JSON.parse(readFileSync(file, 'utf8'));
  const known = Object.fromEntries(Object.keys(now.READERS).map((name) => [name, {}]));
  const added = [];
  for (const run of now.SHORT_RUNS) {
    for (const name of Object.keys(known)) known[name][run.kind] = {};
    for (let index = 0; index < run.count; index++) {
      const document = now.makeDocument(run.kind, run.seed, index);
      const expected = await answer(document, folder);
      for (const [name, read] of Object.entries(now.READERS)) {
        for (const measure of now.differences(read(document), expected)) {
          (known[name][run.kind][measure] ??= []).push(index);
          if (!listed[name]?.[run.kind]?.[measure]?.includes(index)) added.push(`${name} --kind=${run.kind} --seed=${run.seed} --only=${index} (${measure})`);
        }
      }
    }
  }
  if (added.length > 0) console.log(`Not listed and wrong now:\n${added.join('\n')}`);
  if (added.length > 0 && !options.accept) return refuse('Nothing is written: fix the reader, or list these too with --accept.');
  // One line for each list, so that a change of one shows as one.
  writeFileSync(file, `${JSON.stringify(known, null, 2).replaceAll(/\[[^\]]*\]/g, (list) => JSON.stringify(JSON.parse(list)))}\n`);
}

if (options.known) {
  await writeKnownDifferences();
  process.exit(0);
}

/** The documents of the run: invented ones, or the repository's own as they are while someone edits them. */
function documentMaker() {
  if (options.kind !== 'files') return (index) => now.makeDocument(options.kind, seed, index);
  const names = execFileSync('git', ['-C', ROOT, 'ls-files', '*.adoc'], { encoding: 'utf8' }).trim().split('\n');
  const texts = [...new Set(names.map((name) => readFileSync(path.join(ROOT, name), 'utf8')))];
  // The files as they stand come first.
  return (index) => ({ text: index < texts.length ? texts[index] : now.editedText(texts, seed, index), attributes: {}, files: {} });
}

const measured = options.kind === 'files' ? ['headings', 'parts', 'discrete', 'unclosed', 'unclosedInAnyFile'] : now.MEASURES;
const make = documentMaker();
const totals = { documents: 0, crashes: 0 };
const readers = Object.keys(now.READERS);
const wrong = Object.fromEntries([...readers, 'before'].map((name) => [name, { documents: 0 }]));
const shown = {};
let losses = 0;

function report(heading, index, document, measure, found, expected) {
  console.log(`${heading} --kind=${options.kind} --seed=${seed} --only=${index} (${measure})\n  document    ${JSON.stringify(document)}\n  found       ${JSON.stringify(found)}\n  Asciidoctor ${JSON.stringify(expected)}`);
}

function count(name, measures) {
  if (measures.length > 0) wrong[name].documents++;
  for (const measure of measures) wrong[name][measure] = (wrong[name][measure] ?? 0) + 1;
}

async function compare(index) {
  const document = make(index);
  const expected = await answer(document, folder);
  totals.documents++;
  if ('crash' in expected) {
    totals.crashes++;
    return;
  }
  // What each reader of the older revision was right about; where it gave no answer, it was not.
  const rightBefore = Object.fromEntries(
    Object.entries(before?.READERS ?? {}).map(([name, read]) => {
      const reading = read(document);
      const differs = now.differences(reading, expected).filter((measure) => measured.includes(measure));
      if (name === 'scanners') count('before', differs);
      return [name, new Set(measured.filter((measure) => (reading[measure] ?? null) !== null && !differs.includes(measure)))];
    }),
  );
  for (const name of readers) {
    const reading = now.READERS[name](document);
    const differs = now.differences(reading, expected).filter((measure) => measured.includes(measure));
    count(name, differs);
    if (options.only) console.log(name, JSON.stringify(reading, null, 1));
    for (const measure of differs) {
      // A reader may be wrong neither where it was right itself nor where what the features ask today was.
      const isLoss = rightBefore.scanners?.has(measure) || rightBefore[name]?.has(measure) || false;
      if (isLoss) losses++;
      const key = `${name} ${measure}`;
      if (isLoss || (shown[key] = (shown[key] ?? 0) + 1) <= Number(options.show)) report(`${isLoss ? 'RIGHT BEFORE, WRONG NOW' : 'DIFFERS'} ${name}`, index, document, measure, reading[measure], expected[measure]);
    }
  }
  if (options.only) console.log(document.text, '\nAsciidoctor', JSON.stringify(expected, null, 1));
}

if (options.only) await compare(Number(options.only));
else for (let index = 0, end = Date.now() + Number(options.seconds) * 1000; Date.now() < end; index++) await compare(index);
console.log(JSON.stringify({ kind: options.kind, seed, ...totals, wrong, rightBeforeAndWrongNow: before ? losses : 'not compared' }));
if (totals.documents === totals.crashes) refuse('No document was compared.');
process.exitCode = losses > 0 ? 1 : 0;
