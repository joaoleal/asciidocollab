#!/usr/bin/env node
// Collects the licenses of the Rust crates compiled into Harper's WebAssembly files, which harper.js
// does not list, into third-party/embedded/harper-crates.txt.
//
// Run it after a harper.js update, with a checkout of the same version of
// https://github.com/Automattic/harper and cargo installed:
//
//   node apps/web/scripts/generate-harper-notices.mjs <harper checkout>
//
// build-third-party-notices.mjs stops the build when the file is for another version.

import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [checkout] = process.argv.slice(2);
if (checkout === undefined) throw new Error('Usage: generate-harper-notices.mjs <harper checkout>');

const { version } = JSON.parse(readFileSync(resolve(web, 'node_modules/harper.js/package.json'), 'utf8'));
const source = JSON.parse(readFileSync(resolve(checkout, 'packages/harper.js/package.json'), 'utf8')).version;
if (source !== version) throw new Error(`The checkout is Harper ${source}, but the app has ${version}.`);

const TARGET = 'wasm32-unknown-unknown';
/** Runs cargo on the lockfile of the checkout, so the versions are the ones Harper released. */
const cargo = (...args) =>
  execFileSync('cargo', [...args, '--locked'], { cwd: checkout, encoding: 'utf8', maxBuffer: 2 ** 28 });

const linked = new Set(
  cargo('tree', '-p', 'harper-wasm', '--target', TARGET, '-e', 'normal,no-proc-macro', '--prefix', 'none', '--format', '{p}')
    .split('\n')
    .map((line) => /^(\S+) v(\S+)/.exec(line))
    .filter(Boolean)
    .map(([, name, crateVersion]) => `${name} ${crateVersion}`),
);
const crates = JSON.parse(cargo('metadata', '--format-version', '1', '--filter-platform', TARGET))
  .packages.filter((crate) => crate.source !== null && linked.has(`${crate.name} ${crate.version}`))
  .toSorted((a, b) => (`${a.name} ${a.version}` < `${b.name} ${b.version}` ? -1 : 1));

/** The license files to print: the MIT one alone where MIT is one of the choices, otherwise all. */
function licenseTexts(crate) {
  const directory = dirname(crate.manifest_path);
  const files = readdirSync(directory).filter((name) => /^(?:(?:un)?licen[cs]e|copying|notice|copyright)/i.test(name)).toSorted();
  const mit = /\bMIT\b/.test(crate.license) && !/\bAND\b/.test(crate.license) ? files.filter((name) => /mit/i.test(name)) : [];
  return (mit.length > 0 ? mit : files).flatMap((name) => {
    try {
      return [readFileSync(resolve(directory, name), 'utf8').replaceAll('\r\n', '\n').replaceAll(/[ \t]+$/gm, '').trim()];
    } catch (error) {
      if (error.code === 'EISDIR') return [];
      throw error;
    }
  });
}

const groups = new Map();
for (const crate of crates) {
  const body = licenseTexts(crate).join('\n\n');
  const people = crate.authors.map((author) => author.replace(/\s*<.*/, '')).join(', ');
  const text = body || `No license file in the crate.${people === '' ? '' : ` Authors: ${people}.`} The texts of the MIT License and the Apache License 2.0 are in this file.`;
  if (body === '' && !/MIT|Apache-2\.0/.test(crate.license)) throw new Error(`${crate.name} is under ${crate.license} and has no text.`);
  groups.set(text, [...(groups.get(text) ?? []), `${crate.name} ${crate.version} (${crate.license})`]);
}

writeFileSync(
  resolve(web, 'third-party/embedded/harper-crates.txt'),
  `Harper ${version} contains these Rust crates, unchanged. The source of each is at
https://crates.io/crates/<name>/<version>.

${[...groups].map(([text, names]) => `--- ${names.join('\n    ')}\n\n${text}`).join('\n\n')}\n`,
);
console.log(`Wrote the licenses of ${crates.length} crates in Harper ${version}.`);
