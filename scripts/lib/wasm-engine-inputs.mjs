#!/usr/bin/env node
// Prints one SHA-256 over every file the Asciidoctor-PDF wasm engine is built from: the Gemfile, its
// lockfile, the build script and the wasm shims gem, which rbwasm bakes into the engine. The PDF
// extensions under ruby/extensions are loaded at runtime, so they are not inputs.
//
// scripts/lib/wasm-engine.sh records this hash next to the engine after a build and compares it on
// the next run, so the engine is rebuilt exactly when one of these files changed.

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rubyDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../packages/asciidoc-pdf/ruby');

/**
 * Lists every regular file under `path`, or `path` itself when it is a file.
 *
 * @param path - Absolute file or directory to walk.
 * @returns The absolute paths of the files found.
 */
function filesUnder(path) {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path).flatMap((name) => filesUnder(join(path, name)));
}

const inputs = ['Gemfile', 'Gemfile.lock', 'build-wasm.sh', 'shims']
  .flatMap((name) => filesUnder(join(rubyDir, name)))
  .map((file) => relative(rubyDir, file).split('\\').join('/'))
  .sort();

const hash = createHash('sha256');
for (const file of inputs) {
  hash.update(`${file}\0`);
  hash.update(readFileSync(join(rubyDir, file)));
  hash.update('\0');
}
process.stdout.write(`${hash.digest('hex')}\n`);
