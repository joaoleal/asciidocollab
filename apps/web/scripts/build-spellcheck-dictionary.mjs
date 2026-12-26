// Copies the bundled Hunspell dictionaries into the web app's public assets so the
// browser spell-checker can fetch them same-origin, one file pair per supported
// language. The `dictionary-*` packages are Node modules (read files via node:fs) and
// must never be bundled for the client — only nspell (pure JS) runs in the browser,
// fed by these fetched assets.
//
// Each dictionary has a license of its own, so its notice, the license texts and a
// NOTICE.txt that says where the source is go into the same folder (lib/dictionary-notices.mjs).
//
// The set MUST match SPELLCHECK_LANGUAGES in the domain (and the web mirror in
// src/lib/codemirror/spellcheck-languages.ts) — only languages with a bundled Hunspell
// dictionary are offered, so there is exactly one asset pair per selectable language.
//
// Runs in predev/prebuild. Output is git-ignored generated data — do not edit by hand.
// `--out <dir>` writes somewhere else, for the tests.

import { createRequire } from 'node:module';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { DICTIONARIES, assertChecked, renderNotice } from './lib/dictionary-notices.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { values } = parseArgs({ options: { out: { type: 'string' } } });
const outputDir = values.out ? resolve(values.out) : resolve(here, '../public/dictionaries');
const licenseTextDir = resolve(here, '../third-party/dictionaries');

mkdirSync(outputDir, { recursive: true });

for (const record of DICTIONARIES) {
  const { code } = record;
  const dictionaryDir = dirname(require.resolve(`dictionary-${code}`));
  assertChecked(record, JSON.parse(readFileSync(resolve(dictionaryDir, 'package.json'), 'utf8')));
  copyFileSync(resolve(dictionaryDir, 'index.aff'), resolve(outputDir, `${code}.aff`));
  copyFileSync(resolve(dictionaryDir, 'index.dic'), resolve(outputDir, `${code}.dic`));
  copyFileSync(resolve(dictionaryDir, 'license'), resolve(outputDir, `${code}.license.txt`));
}

for (const text of new Set(DICTIONARIES.flatMap((record) => record.texts))) {
  copyFileSync(resolve(licenseTextDir, `${text}.txt`), resolve(outputDir, `${text}.txt`));
}
writeFileSync(resolve(outputDir, 'NOTICE.txt'), renderNotice(DICTIONARIES));

console.log(
  `Copied ${DICTIONARIES.length} Hunspell dictionaries (${DICTIONARIES.map((record) => record.code).join(', ')}) ` +
    'and their licenses → public/dictionaries/',
);
