// Writes the notices of the software this app hands to its users, to public/THIRD-PARTY-NOTICES.txt.
//
// The browser bundle is minified and the vendored assets are copied without their packages, so the
// license files that npm installs beside each package never reach anybody. This collects them for the
// app's production dependencies. Three parts are not npm packages of ours to describe here and have a
// file of their own: the PDF engine, the spelling dictionaries and the fonts.
//
// The build stops on a package under a license nobody has reviewed (scripts/lib/third-party-licenses.mjs
// at the repository root).
//
// Runs in predev/prebuild. Output is git-ignored generated data — do not edit by hand.
// `--out <dir>` writes somewhere else, for the tests.

import { copyFileSync, globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { APPROVED, licenseTexts, matches, productionPackages, reviewOf, unreviewed } from '../../../scripts/lib/third-party-licenses.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({ options: { out: { type: 'string' } } });
const outputDir = values.out ? resolve(values.out) : resolve(here, '../public');
const embeddedDir = resolve(here, '../third-party/embedded');
const RULE = '='.repeat(80);

/**
 * Software inside a package that the package's own license does not cover. `package` ties the entry to
 * the dependency: the build stops when it is gone, so the list cannot outlive what it describes.
 * `readme` adds the part of the package's README that lists the licenses of what is inside it.
 * `comment` adds the comment of a source file that holds the words given, for terms that a package has
 * nowhere else. `version` is the version that a text was collected for.
 */
const EMBEDDED = [
  {
    package: 'next',
    title: 'Inter, Urbanist, Open Sans, Noto Serif and Ubuntu Mono, the fonts of the app',
    terms: 'SIL Open Font License 1.1, and the Ubuntu Font Licence 1.0 for Ubuntu Mono. Source: https://github.com/google/fonts',
    texts: ['app-fonts-OFL-1.1', 'ubuntu-mono-UFL-1.0'],
  },
  {
    package: '@hpcc-js/wasm',
    title: 'Graphviz',
    terms: 'Eclipse Public License 2.0, unchanged. Source: https://gitlab.com/graphviz/graphviz',
    texts: ['graphviz-EPL-2.0'],
  },
  {
    package: 'fonteditor-core',
    title: 'WOFF2 and Brotli',
    terms: 'MIT. Source: https://github.com/google/woff2',
    texts: ['woff2-LICENSE', 'brotli-LICENSE'],
  },
  {
    package: '@mathjax/mathjax-newcm-font',
    title: 'New Computer Modern fonts',
    terms: 'GUST Font License, converted to web fonts by MathJax. Source: https://ctan.org/pkg/newcomputermodern',
    texts: ['GUST-FONT-LICENSE'],
  },
  {
    package: '@citation-js/plugin-csl',
    title: 'Citation styles and locales of the Citation Style Language project',
    terms:
      'Creative Commons Attribution-ShareAlike 3.0, unchanged. The authors are named in each style. ' +
      'Source: https://github.com/citation-style-language',
    texts: ['CC-BY-SA-3.0'],
  },
  {
    package: '@img/sharp-libvips-*',
    title: 'libvips and the libraries built into it',
    terms: 'GNU Lesser General Public License 3.0, and the licenses listed here. Source: https://github.com/lovell/sharp-libvips',
    readme: true,
    texts: ['LGPL-3.0', '../dictionaries/GPL-3.0'],
  },
  {
    package: 'harper.js',
    version: '2.7.0', // after an update, run generate-harper-notices.mjs
    title: 'The Rust libraries and word lists built into Harper',
    terms:
      'Each library is under its own license. The dictionary is based on SCOWL, whose notice is in ' +
      '/dictionaries/en.license.txt, and the thesaurus is Moby Thesaurus II, in the public domain. ' +
      'Source: https://github.com/Automattic/harper',
    texts: ['harper-crates'],
  },
  {
    package: 'vega-expression',
    title: 'Esprima',
    terms: 'BSD 2-Clause. Source: https://github.com/jquery/esprima',
    comment: ['build/vega-expression.js', 'Ariya Hidayat'],
  },
  {
    package: 'vega-wordcloud',
    title: 'd3-cloud and science.js, by Jason Davies',
    terms: 'BSD 3-Clause. Source: https://github.com/jasondavies/d3-cloud and https://github.com/jasondavies/science.js',
    comment: ['build/vega-wordcloud.js', 'Jason Davies'],
  },
  {
    package: 'cytoscape',
    title: 'Thenable',
    terms: 'Copyright (c) 2013-2014 Ralf S. Engelschall, http://engelschall.com. MIT, the text under cytoscape below.',
  },
  {
    package: 'd3-array',
    title: 'quickselect',
    terms: 'Copyright 2018 Vladimir Agafonkin. ISC, the text under d3-array below.',
  },
  {
    package: 'katex',
    title: 'Glyphs of the KaTeX fonts',
    terms:
      'Copyright (c) 2009-2010, Design Science, Inc. (www.mathjax.org). Copyright (c) 2014-2017 Khan Academy ' +
      '(www.khanacademy.org). SIL Open Font License 1.1, the text under the fonts of the app above.',
  },
  { package: 'citeproc', title: 'License text for citeproc', terms: 'See citeproc below.', texts: ['CPAL-1.0'] },
];

/** Who holds the copyright of a package that ships no license file, by the license in its repository. */
const COPYRIGHT = {
  '@asciidoctor/core':
    '(C) 2014-present Dan Allen, Guillaume Grossetie, Anthonny Quérouil and the Asciidoctor Project',
  '@ruby/wasm-wasi': '(c) 2022 Yuta Saito',
  'client-only': '(c) Meta Platforms, Inc. and affiliates.',
  'data-uri-to-buffer': '(c) 2014 Nathan Rajlich <nathan@tootallnate.net>',
  'react-remove-scroll-bar': '(c) 2025 Anton Korzunov <thekashey@gmail.com>',
};

/**
 * The standard text of a license, for a package that declares it and ships no license file.
 *
 * @throws {Error} When we have no text for it, or do not know whose copyright to name.
 */
function standardText({ name, license, author }) {
  if (license === 'Apache-2.0') return readFileSync(resolve(here, '../../../LICENSE'), 'utf8').trim();
  const holder = COPYRIGHT[name] ?? (author === '' ? undefined : `(c) ${author}`);
  if (license !== 'MIT' || holder === undefined) {
    throw new Error(`${name} has no license text. It declares ${license}. Find its text and its copyright holder.`);
  }
  return readEmbedded('MIT').replace('{copyright}', holder);
}

// Types are gone after the build. Playwright is there only because Next.js can use it in tests, and the
// canvas only because PDF.js uses it in Node; neither is in the image.
const packages = productionPackages(resolve(here, '..')).filter(
  (entry) => !entry.name.startsWith('@types/') && !/^(?:@playwright\/test|playwright(?:-core)?|@napi-rs\/canvas.*)$/.test(entry.name),
);
const problems = unreviewed(packages);
if (problems.length > 0) {
  throw new Error(`${problems.join('\n')}\nReview them in scripts/lib/third-party-licenses.mjs.`);
}
const absent = EMBEDDED.filter((entry) => !packages.some((shipped) => matches(entry.package, shipped.name)));
if (absent.length > 0) {
  throw new Error(`No longer shipped: ${absent.map((entry) => entry.package).join(', ')}. Update EMBEDDED.`);
}
const outdated = EMBEDDED.filter(
  (entry) => entry.version && !packages.some((shipped) => shipped.name === entry.package && shipped.version === entry.version),
);
if (outdated.length > 0) {
  throw new Error(`Another version is installed of ${outdated.map((entry) => entry.package).join(', ')}. Collect its texts again.`);
}
const withoutText = packages.filter(
  (shipped) =>
    !APPROVED.has(shipped.license) &&
    !EMBEDDED.some((entry) => matches(entry.package, shipped.name)) &&
    licenseTexts(shipped.directory).length === 0,
);
if (withoutText.length > 0) {
  throw new Error(`No license text for ${withoutText.map((entry) => entry.name).join(', ')}. Add it to EMBEDDED.`);
}

const section = (title, body) => `${RULE}\n${title}\n${RULE}\n\n${body}`;
const readEmbedded = (name) => readFileSync(resolve(embeddedDir, `${name}.txt`), 'utf8').replaceAll('\r\n', '\n').trim();

/** Where the package that an entry is about is installed. */
const directoryOf = (entry) => packages.find((shipped) => matches(entry.package, shipped.name)).directory;

/** The licensing part of the README of the package an entry is about. */
function licensingInReadme(entry) {
  const directory = directoryOf(entry);
  const licensing = /^## Licensing\n[\s\S]*/m.exec(readFileSync(resolve(directory, 'README.md'), 'utf8'))?.[0];
  if (licensing === undefined) throw new Error(`The README of ${entry.package} no longer lists its licenses.`);
  return licensing.replace(/^## Licensing\n+/, '').trim();
}

/** The comment in a source file that holds an entry's words, without the comment marks. */
function commentInSource(entry) {
  const [file, words] = entry.comment;
  const source = readFileSync(resolve(directoryOf(entry), file), 'utf8');
  const comment = [...source.matchAll(/\/\*([\s\S]*?)\*\//g)].find((match) => match[1].includes(words) && /redistribut/i.test(match[1]));
  if (comment === undefined) throw new Error(`${entry.package} no longer has the terms of ${entry.title} in ${file}.`);
  return comment[1].trim();
}

/** The packages compiled into Next.js without a license file or a complete package.json. */
const COMPILED_WITHOUT_TERMS = {
  'babel-packages': 'Used only while the app is built.',
  'constants-browserify': readEmbedded('MIT').replace('{copyright}', '(c) 2013 Julian Gruber <julian@juliangruber.com>'),
  'string-hash': 'CC0 1.0, in the public domain. Source: https://github.com/darkskyapp/string-hash',
};

/** The packages compiled into Next.js. Each is in a folder of its own, most with their license file. */
function compiledIntoNext() {
  const root = resolve(directoryOf({ package: 'next' }), 'dist/compiled');
  const groups = new Map();
  for (const path of globSync(['*/package.json', '@*/*/package.json'], { cwd: root }).toSorted()) {
    const directory = resolve(root, dirname(path));
    const { name = dirname(path), license, author } = JSON.parse(readFileSync(resolve(directory, 'package.json'), 'utf8'));
    const person = typeof author === 'string' ? author : author?.name;
    const text =
      licenseTexts(directory).join('\n\n') ||
      (license === 'MIT'
        ? readEmbedded('MIT').replace('{copyright}', `(c) ${person ?? `the authors of ${name}`}`)
        : COMPILED_WITHOUT_TERMS[name]);
    if (text === undefined) throw new Error(`${name}, compiled into Next.js, has no license text. It declares ${license}.`);
    groups.set(text, [...(groups.get(text) ?? []), name]);
  }
  if (groups.size === 0) throw new Error('Next.js no longer has dist/compiled. Find where its packages are.');
  return [...groups].map(([text, names]) => `--- ${names.join(', ')}\n\n${text}`).join('\n\n');
}

// Many packages share a text word for word (one author, one license), so each is printed once, under
// all the packages it covers.
const groups = new Map();
for (const shipped of packages) {
  const review = reviewOf(shipped.name);
  const texts = licenseTexts(shipped.directory);
  // A dictionary's texts are beside it, in dictionaries/.
  const body = shipped.name.startsWith('dictionary-') ? '' : texts.join('\n\n');
  const terms = review?.terms ?? '';
  const text = [terms, body || (terms === '' ? standardText(shipped) : '')].filter(Boolean).join('\n\n');
  groups.set(text, [...(groups.get(text) ?? []), `${shipped.name} ${shipped.version} (${shipped.license})`]);
}

const notices = [
  `Third-party notices for AsciiDoCollab

AsciiDoCollab is licensed under the Apache License 2.0: https://github.com/asciidocollab/asciidocollab
It includes the software below, which keeps its own licenses. These parts have a file of their own:

  PDF engine             /vendor/asciidoctor-pdf/NOTICE.txt
  Spelling dictionaries  /dictionaries/NOTICE.txt
  PDF fonts and icons    the license files in /vendor/catalogue-fonts, /vendor/base14-fonts and
                         /vendor/admonition-icons`,
  ...EMBEDDED.map((entry) =>
    section(
      `${entry.title}, in ${entry.package.replace(/-\*$/, '')}`.replace(/, in (?:citeproc|next)$/, ''),
      [
        entry.terms,
        ...(entry.readme ? [licensingInReadme(entry)] : []),
        ...(entry.comment ? [commentInSource(entry)] : []),
        ...(entry.texts ?? []).map(readEmbedded),
      ].join('\n\n'),
    ),
  ),
  section('The packages compiled into Next.js', compiledIntoNext()),
  ...[...groups].map(([text, names]) => section(names.join('\n'), text)),
];

mkdirSync(resolve(outputDir, 'vendor/asciidoctor-pdf'), { recursive: true });
writeFileSync(resolve(outputDir, 'THIRD-PARTY-NOTICES.txt'), `${notices.join('\n\n')}\n`);
copyFileSync(
  resolve(here, '../../../packages/asciidoc-pdf/assets/engine-notices/NOTICE.txt'),
  resolve(outputDir, 'vendor/asciidoctor-pdf/NOTICE.txt'),
);
console.log(`Wrote the notices of ${packages.length} packages → THIRD-PARTY-NOTICES.txt`);
