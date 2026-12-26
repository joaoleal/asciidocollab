#!/usr/bin/env node
/**
 * Collect the notices of everything compiled into the PDF engine, so the web app can serve them
 * beside it.
 *
 * The engine is one `.wasm` file that holds Ruby, the C libraries Ruby links, and every vendored gem
 * with its fonts and hyphenation patterns. Whoever loads the app gets a copy, and nobody can look
 * inside it for a license, so the texts have to travel next to it.
 *
 * - Ruby and its C libraries: `vendor/ruby.wasm/`, copied from the ruby.wasm release that
 *   `ruby/build-wasm.sh` pins, and from the projects its notice only refers to. The
 *   terms of RDoc, with its fonts, and of the gems that come with Ruby are from the files of that release.
 * - Gems: every license, notice and font license file in the vendored closure.
 * - Hyphenation patterns: the comment at the top of each language file, which is where text-hyphen
 *   keeps the terms of each author.
 *
 * Run `pnpm --filter @asciidocollab/asciidoc-pdf generate:engine-notices` after a gem or ruby.wasm
 * bump. The output is committed; `--check` compares it with the gems and changes nothing.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const GEM_ROOT = join(PACKAGE_ROOT, 'ruby/.wasm-build/vendor/bundle/ruby/3.3.0/gems');
const RUBY_NOTICES = join(PACKAGE_ROOT, 'vendor/ruby.wasm');
const OUTPUT = join(PACKAGE_ROOT, 'assets/engine-notices/NOTICE.txt');
const RULE = '='.repeat(80);

/** Gems whose package has no license file, with the notice that covers them. */
const COVERED_ELSEWHERE = { js: 'Part of ruby.wasm: MIT, Copyright (c) 2022 Yuta Saito. See the ruby.wasm notices above.' };

/** Fonts a gem ships without their license, and where we keep it. */
const EXTRA_LICENSES = { 'prawn-icon': ['data/fonts/DejaVuSans.ttf', 'vendor/dejavu/LICENSE.txt'] };

/** The ways a hyphenation file says that it may be distributed. */
const GRANT =
  /permission is (?:hereby )?granted|\bLPPL\b|LaTeX Project Public Licen[cs]e|General Public Licen[cs]e|name: GPL|belongs to the public domain|(?:may be|to) freely (?:copied|distributed?)|copying and distribution of this file|used and redistributed|redistribution and use in source|use this software for any purpose/i;

/** Data files with terms of their own at the top, which the gem's license file does not mention. */
const DATA_WITH_OWN_TERMS = {
  public_suffix: {
    file: 'data/list.txt',
    says: 'Mozilla Public',
    terms: 'The Public Suffix List, under the Mozilla Public License 2.0. Source: https://publicsuffix.org/list/',
    license: 'vendor/publicsuffix/MPL-2.0.txt',
  },
};

/** Orders by code unit, so the output does not depend on the runner's locale. */
function byCodeUnit(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function read(file) {
  return readFileSync(file, 'utf8').replaceAll('\r\n', '\n').replaceAll(/[ \t]+$/gm, '').trim();
}

/** A gem's file as plain text: Adobe's terms for the core fonts come as a small HTML page. */
function readGemFile(file) {
  const text = read(file);
  if (!file.endsWith('.html')) return text;
  return text.replaceAll(/<[^>]*>/g, ' ').replaceAll(/\s+/g, ' ').trim();
}

/** Every license, notice and font description file of a gem, as paths below it. */
function licenseFiles(gem) {
  return readdirSync(gem, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(gem, join(entry.parentPath, entry.name)).split('\\').join('/'))
    .filter((path) => /^(?:mit-)?(?:licen[cs]e|copying|bsdl$|notice|about-|gplv\d$|mustread)/i.test(basename(path)))
    .filter((path) => !/^(?:spec|test)\/|\.rb$/.test(path))
    .toSorted(byCodeUnit);
}

/** Fonts of a gem that no license file covers: none in the font's folder or in one above it, the gem's own aside. */
function fontsWithoutLicense(gem, files) {
  const covered = files.map((file) => dirname(file)).filter((folder) => folder !== '.');
  return readdirSync(gem, { recursive: true })
    .map((path) => path.split('\\').join('/'))
    .filter((path) => /\.(?:ttf|ttc|otf|woff2?|pf[ab]|afm)$/i.test(path))
    .filter((path) => !covered.some((folder) => path.startsWith(`${folder}/`)));
}

/**
 * The terms at the top of one hyphenation file: its comments before the first line of code.
 *
 * Refuses terms that rule out commercial use, and a file that nowhere says it may be distributed. Some
 * of the gem's files are like that, and the build replaces those (`ruby/shims/text-hyphen`); a gem
 * update can bring another. What stands before `#--` is about
 * the conversion to Ruby, not the author's terms.
 */
function hyphenationTerms(file) {
  const lines = read(file).split('\n');
  const end = lines.findIndex((line) => line.startsWith('require '));
  if (end === -1) throw new Error(`${file} has no comment header to read its terms from.`);
  const authorTerms = lines.slice(lines.indexOf('#--') + 1, end).join('\n');
  if (/non-?(?:commercial|profit)|commercial\s+(?:use|or)/i.test(authorTerms)) {
    throw new Error(`${file} may not be distributed commercially. Replace it, as in ruby/shims/text-hyphen.`);
  }
  if (!GRANT.test(authorTerms.replaceAll(/\n#\s*/g, ' '))) {
    throw new Error(`${file} does not say that it may be distributed. Replace it, as in ruby/shims/text-hyphen.`);
  }
  return lines
    .slice(0, end)
    .filter((line) => !/coding:|^#(?:--|\+\+)$/.test(line))
    .map((line) => line.replace(/^# ?/, ''))
    .join('\n')
    .trim();
}

function render() {
  if (!existsSync(GEM_ROOT)) {
    throw new Error(`The gems are not vendored at ${GEM_ROOT}. Build the wasm engine first (scripts/ci/wasm.sh).`);
  }
  const seen = new Map();
  /** A text that several gems share is printed once and referred to after that. */
  const once = (text, owner) => {
    const first = seen.get(text);
    if (first !== undefined) return `The same text as ${first}.`;
    seen.set(text, owner);
    return text;
  };
  const section = (title, body) => `${RULE}\n${title}\n${RULE}\n\n${body}`;

  const gems = readdirSync(GEM_ROOT).toSorted(byCodeUnit);
  const sections = [
    `Notices for the AsciiDoCollab PDF engine

asciidoctor-pdf.wasm is Asciidoctor PDF and the Ruby libraries it needs, compiled to WebAssembly.
The parts keep their own licenses, which follow. Where a part offers the GPL and other terms,
AsciiDoCollab uses the other terms. The Ruby code is in the file as source; the same versions can be
downloaded from https://rubygems.org. How the file is built is in packages/asciidoc-pdf/ruby of
https://github.com/asciidocollab/asciidocollab.`,
    section('ruby.wasm: Ruby and the libraries compiled with it', read(join(RUBY_NOTICES, 'NOTICE.txt'))),
    ...['openssl', 'musl', 'cloudlibc', 'rdoc', 'bundled-gems'].map((name) =>
      section(`${name}, in ruby.wasm`, once(read(join(RUBY_NOTICES, `${name}.txt`)), name)),
    ),
  ];

  for (const gem of gems) {
    const directory = join(GEM_ROOT, gem);
    const files = licenseFiles(directory);
    const name = gem.replace(/-[\d.]+$/, '');
    if (files.length === 0) {
      if (!Object.hasOwn(COVERED_ELSEWHERE, name)) throw new Error(`${gem} has no license file. Find its terms first.`);
      sections.push(section(gem, COVERED_ELSEWHERE[name]));
      continue;
    }
    const parts = files.map((file) => [file, readGemFile(join(directory, file))]);
    const [covered] = Object.hasOwn(EXTRA_LICENSES, name) ? EXTRA_LICENSES[name] : [];
    const unlicensed = fontsWithoutLicense(directory, files).filter((font) => font !== covered);
    if (unlicensed.length > 0) throw new Error(`${gem} has fonts without a license: ${unlicensed.join(', ')}.`);
    if (covered !== undefined) {
      const [font, license] = EXTRA_LICENSES[name];
      if (!existsSync(join(directory, font))) throw new Error(`${gem} no longer has ${font}. Update EXTRA_LICENSES.`);
      parts.push([font, read(join(PACKAGE_ROOT, license))]);
    }
    if (Object.hasOwn(DATA_WITH_OWN_TERMS, name)) {
      const { file, says, terms, license } = DATA_WITH_OWN_TERMS[name];
      if (!read(join(directory, file)).slice(0, 500).includes(says)) throw new Error(`${gem}, ${file}: its terms changed.`);
      parts.push([file, `${terms}\n\n${read(join(PACKAGE_ROOT, license))}`]);
    }
    sections.push(
      section(gem, parts.map(([file, text]) => `--- ${file} ---\n\n${once(text, `${gem}, ${file}`)}`).join('\n\n')),
    );
  }

  const [hyphen] = gems.filter((gem) => gem.startsWith('text-hyphen-'));
  const languages = join(GEM_ROOT, hyphen, 'lib/text/hyphen/language/1.9');
  for (const file of readdirSync(languages).filter((entry) => entry.endsWith('.rb')).toSorted(byCodeUnit)) {
    const terms = hyphenationTerms(join(languages, file));
    sections.push(section(`Hyphenation patterns, ${file}`, terms));
  }
  return `${sections.join('\n\n')}\n`;
}

const fresh = render();
if (process.argv.includes('--check')) {
  if (!existsSync(OUTPUT) || readFileSync(OUTPUT, 'utf8') !== fresh) {
    console.error(
      'The committed engine notices do not match the vendored gems.\n' +
        'Run: pnpm --filter @asciidocollab/asciidoc-pdf generate:engine-notices',
    );
    process.exitCode = 1;
  } else {
    console.log('The committed engine notices match the vendored gems.');
  }
} else {
  mkdirSync(dirname(OUTPUT), { recursive: true });
  writeFileSync(OUTPUT, fresh);
  console.log(`Wrote ${OUTPUT}`);
}
