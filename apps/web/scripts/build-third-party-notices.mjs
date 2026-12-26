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

import { copyFileSync, globSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { APPROVED, licenseTexts, matches, productionPackages, reviewOf, unreviewed } from '../../../scripts/lib/third-party-licenses.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({ options: { out: { type: 'string' } } });
const outputDir = values.out ? resolve(values.out) : resolve(here, '../public');
const embeddedDir = resolve(here, '../third-party/embedded');
/** "Copyright (c) 2014 Somebody" at the start of a line of a comment; the name begins with a capital. */
const STATED_COPYRIGHT =
  /^[ \t]*(?:\/\/|\/?\*+!?)?[ \t]*(?:Copyright|COPYRIGHT)(?: ?(?:\([cC]\)|©))?:?[ \t]*(?:\d{4}[\d ,–-]*(?:present)?[ ,]*)?(?:by )?(\p{Lu}[^\n]{2,80})/gmu;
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
    texts: ['newcomputermodern-GUST-FONT-LICENSE'],
  },
  {
    package: '@citation-js/plugin-csl',
    title: 'Citation styles and locales of the Citation Style Language project',
    terms:
      'Creative Commons Attribution-ShareAlike 3.0, unchanged. The authors are named in each style. ' +
      'Source: https://github.com/citation-style-language',
    texts: ['citation-styles-CC-BY-SA-3.0'],
  },
  {
    package: '@img/sharp-libvips-*',
    title: 'libvips and the libraries built into it',
    terms: 'GNU Lesser General Public License 3.0, and the licenses listed here. Source: https://github.com/lovell/sharp-libvips',
    readme: true,
    texts: ['libvips-LGPL-3.0', '../dictionaries/GPL-3.0'],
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
    package: '@mixmark-io/domino',
    title: 'Error names and messages of the W3C DOM specification',
    terms:
      'Copyright © 2011 W3C® (MIT, ERCIM, Keio), All Rights Reserved. ' +
      'http://www.w3.org/Consortium/Legal/2002/copyright-documents-20021231',
  },
  {
    package: 'katex',
    title: 'Glyphs of the KaTeX fonts',
    terms:
      'Copyright (c) 2009-2010, Design Science, Inc. (www.mathjax.org). Copyright (c) 2014-2017 Khan Academy ' +
      '(www.khanacademy.org). SIL Open Font License 1.1, the text under the fonts of the app above.',
  },
  { package: 'citeproc', title: 'License text for citeproc', terms: 'See citeproc below.', texts: ['citeproc-CPAL-1.0'] },
];

/**
 * Code that a package took over from another project, which the package's own license file does not name,
 * by the license of that code: the package, what it took over, and whose copyright it is.
 */
const TAKEN_OVER = {
  MIT: [
    ['@hpcc-js/wasm', 'Expat, inside Graphviz', '(c) 1998-2000 Thai Open Source Software Center Ltd and Clark Cooper, (c) 2001-2026 Expat maintainers'],
    ['@mathjax/src', 'ASCIIMathML', '(c) 2014 Peter Jipsen and other ASCIIMathML.js contributors'],
    ['@mixmark-io/domino', 'the style parser of Angular', '(c) 2010-2026 Google LLC'],
    ['@radix-ui/primitive', 'Ariakit', '(c) AriaKit'],
    ['cytoscape', 'Thenable', '(c) 2013-2014 Ralf S. Engelschall, http://engelschall.com'],
    ['cytoscape', 'the spring physics of Framer.js', '(c) 2014 Koen Bok'],
    ['cytoscape', 'a generator of Bezier curves', 'Gaetan Renaudeau'],
    ['cytoscape', 'the event object of jQuery', 'OpenJS Foundation and other contributors, https://openjsf.org/'],
    ['highlight.js', 'the WebAssembly language of Prism', '(c) 2012 Lea Verou'],
    ['layout-base', 'layout-base', '2007-present i-Vis Research Group, Bilkent University'],
    ['react-dom', 'MurmurHash3', '(c) 2011 Gary Court'],
    ['styled-jsx', 'big number arithmetic', '(c) 2018 Michael Mclaughlin <M8ch88l@gmail.com>'],
    ['turndown', 'collapse-whitespace', '(c) 2014 Luc Thevenard <lucthevenard@gmail.com>'],
    ['vega-lite', 'fast-deep-equal and fast-json-stable-stringify', '(c) 2017 Evgeny Poberezkin, (c) 2013 James Halliday'],
    ['vega-statistics', 'regression-js', '(c) Tom Alexander <me@tomalexander.co.nz>'],
    ['vega-util', 'hashlru', "(c) 2016 'Dominic Tarr'"],
    ['zod', 'the card number check of Valibot', '(c) Fabian Hiller'],
  ],
  ISC: [
    ['d3-array', 'quickselect', '2018 Vladimir Agafonkin'],
    ['vega-time', 'time-grain-detector', 'Paul Rosenzweig'],
  ],
  'BSD-3-Clause': [
    ['source-map-js', 'the Base64 numbers of the Closure Compiler', '2011 The Closure Compiler Authors'],
    ['vega-statistics', 'd3-regression', '(c) 2019-2026 Harry Stevens'],
    ['vega-statistics', 'science.js', '(c) 2026 Jason Davies'],
  ],
  'Apache-2.0': [
    ['@img/sharp-*', 'sharp', '2013 Lovell Fuller and others'],
    ['@mathjax/src', 'MathJax', '(c) 2009-2026 The MathJax Consortium, (c) 2018-2026 Omar Al-Ithawi, 2025 Volker Sorge'],
    ['dompurify', 'DOMPurify', '(c) Cure53 and other contributors'],
    ['katex', 'the escaping of React', 'Facebook, Inc.'],
    ['mhchemparser', 'mhchem', '(c) 2015-2023 Martin Hensel'],
    ['sharp', 'its type definitions', '2017 François Nguyen and others'],
    ['vega-statistics', 'the inverse error function of Apache Commons Math', 'The Apache Software Foundation'],
    ['zod', 'the traversal of a schema, https://gist.github.com/jaens/7e15ae1984bb338c86eb5e452dee3010', 'Jaen'],
  ],
};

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
  return readEmbedded('../templates/MIT').replace('{copyright}', holder);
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
const described = [
  ...EMBEDDED,
  ...Object.values(TAKEN_OVER).flatMap((entries) => entries.map(([name]) => ({ package: name }))),
];
const absent = described.filter((entry) => !packages.some((shipped) => matches(entry.package, shipped.name)));
if (absent.length > 0) {
  throw new Error(`No longer shipped: ${absent.map((entry) => entry.package).join(', ')}. Update EMBEDDED and TAKEN_OVER.`);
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

const section = (title, body) => ({ title, text: `${RULE}\n${title}\n${RULE}\n\n${body}` });

/** The introduction, a list of what is in the file with the line where each part is, and the parts. */
function withContents(introduction, sections) {
  const entries = sections.flatMap(({ title }, index) => title.split('\n').map((name) => ({ name, index })));
  const heading = `${introduction}\n\nWhat is in this file, by line:\n\n`;
  let line = heading.split('\n').length + entries.length + 1;
  const starts = sections.map(({ text }) => {
    const start = line;
    line += text.split('\n').length + 1;
    return start;
  });
  const contents = entries
    .toSorted((a, b) => comparable(a.name).localeCompare(comparable(b.name), 'en'))
    .map(({ name, index }) => `${String(starts[index]).padStart(7)}  ${name}`);
  return `${heading}${contents.join('\n')}\n\n${sections.map(({ text }) => text).join('\n\n')}\n`;
}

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

/** The text of a license that we have as a template, naming whose copyright it is. */
const textFor = (license, holder) =>
  license === 'Apache-2.0'
    ? `Copyright ${holder}\n\n${readFileSync(resolve(here, '../../../LICENSE'), 'utf8').trim()}`
    : readEmbedded(`../templates/${license}`).replace('{copyright}', holder);

/** What packages took over from other projects under one license, and the text of that license. */
function takenOver(license, entries) {
  const list = entries.map(([name, title, holder]) => `  ${name.replace(/-\*$/, '')}: ${title}\n    Copyright ${holder}`);
  return `${list.join('\n')}\n\n${textFor(license, 'the holders named above')}`;
}

/** The packages compiled into Next.js that have no license file, or no complete package.json. */
const COMPILED_WITHOUT_TERMS = {
  '@edge-runtime/cookies': textFor('MIT', '(c) 2024 Vercel, Inc.'),
  '@edge-runtime/ponyfill': textFor('MIT', '(c) 2024 Vercel, Inc.'),
  // Its files hold undici, and what undici took over.
  '@edge-runtime/primitives': textFor(
    'MIT',
    [
      '(c) 2024 Vercel, Inc.',
      '(c) Matteo Collina and Undici contributors',
      '(c) 2016 Jimmy Karl Roland Wärting, for formdata-polyfill',
      '(c) 2011 Einar Otto Stangvik <einaros@gmail.com>, for ws',
      '(c) 2013 Arnout Kazemier and contributors, for ws',
      '(c) 2016 Luigi Pinca and contributors, for ws',
    ].join('\nCopyright '),
  ),
  '@modelcontextprotocol/sdk': textFor('MIT', '(c) 2024 Anthropic, PBC'),
  '@next/font': 'Part of Next.js.',
  '@next/react-refresh-utils': 'Part of Next.js.',
  'babel-packages': 'Used only while the app is built.',
  'client-only': textFor('MIT', '(c) Meta Platforms, Inc. and affiliates.'),
  'constants-browserify': textFor('MIT', '(c) 2013 Julian Gruber <julian@juliangruber.com>'),
  'cssnano-simple': 'Used only while the app is built.',
  'image-detector': `image-size\n\n${textFor('MIT', '© 2013-Present Aditya Yadav, http://netroy.in')}`,
  'next-devtools': 'Part of Next.js. Used only while developing.',
  'next-server': 'Part of Next.js.',
  'postcss-plugin-stub-for-cssnano-simple': 'Part of Next.js. Used only while the app is built.',
  'server-only': textFor('MIT', '(c) Meta Platforms, Inc. and affiliates.'),
  'string-hash': 'CC0 1.0, in the public domain. Source: https://github.com/darkskyapp/string-hash',
};

/** The JavaScript files below a folder, with their text. A folder can have a name like that of a file: `hash.js`. */
function codeIn(directory, exclude) {
  return globSync('**/*.{js,cjs,mjs}', { cwd: directory, exclude })
    .toSorted()
    .filter((file) => statSync(resolve(directory, file)).isFile())
    .map((file) => ({ file, source: readFileSync(resolve(directory, file), 'utf8') }));
}

/** The packages compiled into Next.js: each folder there, most with their license file, some a level deeper. */
function compiledIntoNext() {
  const root = resolve(directoryOf({ package: 'next' }), 'dist/compiled');
  const groups = new Map();
  const folders = globSync(['*/', '@*/*/'], { cwd: root }).filter((folder) => !/^@[^/]*\/?$/.test(folder));
  for (const folder of folders.map((path) => path.replace(/\/$/, '')).toSorted()) {
    const manifests = globSync('**/package.json', { cwd: resolve(root, folder) });
    const texts = [...new Set(manifests.flatMap((path) => licenseTexts(resolve(root, folder, dirname(path)))))];
    const manifest = manifests.includes('package.json')
      ? JSON.parse(readFileSync(resolve(root, folder, 'package.json'), 'utf8'))
      : {};
    const person = typeof manifest.author === 'string' ? manifest.author : manifest.author?.name;
    const text =
      texts.join('\n\n') ||
      COMPILED_WITHOUT_TERMS[folder] ||
      (manifest.license === 'MIT' && person ? textFor('MIT', `(c) ${person}`) : undefined);
    if (text === undefined) {
      throw new Error(`${folder}, compiled into Next.js, has no license text. Add it to COMPILED_WITHOUT_TERMS.`);
    }
    groups.set(text, [...(groups.get(text) ?? []), folder]);
  }
  if (groups.size === 0) throw new Error('Next.js no longer has dist/compiled. Find where its packages are.');
  return [...groups].map(([text, names]) => `--- ${names.join(', ')}\n\n${text}`).join('\n\n');
}

/** The copyright lines in the code of Next.js: a compiled package can hold others, which have no folder. */
function statedInNext() {
  const root = resolve(directoryOf({ package: 'next' }), 'dist');
  const lines = new Set();
  for (const { source } of codeIn(root, ['esm/**'])) {
    for (const [line] of source.matchAll(/(?:Copyright )?(?:\([cC]\)|©|Copyright) ?\d{4}[^\n\\"'`*]{3,90}/g)) lines.add(line.trim());
  }
  return [...lines].toSorted().join('\n');
}

/** The licenses in the folders of a package, for software it holds a copy of. Next.js has a section of its own. */
function textsInFolders({ name, directory }) {
  if (name === 'next') return [];
  const folders = globSync('**/*/', { cwd: directory, exclude: ['**/node_modules/**', '**/test/**', '**/.*/**'] }).toSorted();
  const own = new Set(licenseTexts(directory));
  return [...new Set(folders.flatMap((folder) => licenseTexts(resolve(directory, folder))))].filter((text) => !own.has(text));
}

/** A name without case, accents and spacing, to compare two spellings of it. */
const comparable = (text) => text.normalize('NFD').replaceAll(/[^\p{L}\d]/gu, '').toLowerCase();

/** Whose copyright the comments in the code of the packages state, each once. */
function copyrightHolders(shipped) {
  const holders = new Map();
  for (const { name, directory } of shipped) {
    if (name === 'next') continue; // its compiled packages are listed by folder
    for (const { file, source } of codeIn(directory, ['**/node_modules/**', '**/test/**', '**/.*/**'])) {
      for (const [, person] of source.matchAll(STATED_COPYRIGHT)) {
        const holder = person.split(/ and | All rights |[,;<|(]|\.(?: |$)/i)[0].trim();
        if (!holders.has(holder)) holders.set(holder, { holder, name, file });
      }
    }
  }
  return [...holders.values()];
}

// Many packages share a text word for word (one author, one license), so each is printed once, under
// all the packages it covers.
const groups = new Map();
for (const shipped of packages) {
  const review = reviewOf(shipped.name);
  const texts = [...licenseTexts(shipped.directory), ...textsInFolders(shipped)];
  // A dictionary's texts are beside it, in dictionaries/.
  const body = shipped.name.startsWith('dictionary-') ? '' : texts.join('\n\n');
  const terms = review?.terms ?? '';
  const text = [terms, body || (terms === '' ? standardText(shipped) : '')].filter(Boolean).join('\n\n');
  groups.set(text, [...(groups.get(text) ?? []), `${shipped.name} ${shipped.version} (${shipped.license})`]);
}

const introduction = `Third-party notices for AsciiDoCollab

AsciiDoCollab is licensed under the Apache License 2.0: https://github.com/asciidocollab/asciidocollab
It includes the software below, which keeps its own licenses. These parts have a file of their own:

  PDF engine             /vendor/asciidoctor-pdf/NOTICE.txt
  Spelling dictionaries  /dictionaries/NOTICE.txt
  PDF fonts and icons    the license files in /vendor/catalogue-fonts, /vendor/base14-fonts and
                         /vendor/admonition-icons`;
const notices = withContents(introduction, [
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
  ...Object.entries(TAKEN_OVER).map(([license, entries]) =>
    section(`Code that packages took over from other projects, ${license}`, takenOver(license, entries)),
  ),
  section('The packages compiled into Next.js', compiledIntoNext()),
  section(
    'Copyright lines in the code of Next.js',
    'For the smaller packages inside those above. They are under the MIT license, except the code of the Mozilla ' +
      `Foundation and of the Closure Compiler (BSD 3-Clause) and of SWC (Apache 2.0). Those texts are in this file.\n\n${statedInNext()}`,
  ),
  ...[...groups].map(([text, names]) => section(names.join('\n'), text)),
]);

const named = comparable(notices);
const unnamed = copyrightHolders(packages).filter(({ holder }) => !named.includes(comparable(holder)));
if (unnamed.length > 0) {
  const list = unnamed.map(({ holder, name, file }) => `${holder}, in ${name}/${file}`);
  throw new Error(`Copyright holders that no notice names. Add them to TAKEN_OVER:\n${list.join('\n')}`);
}

mkdirSync(resolve(outputDir, 'vendor/asciidoctor-pdf'), { recursive: true });
writeFileSync(resolve(outputDir, 'THIRD-PARTY-NOTICES.txt'), notices);
copyFileSync(
  resolve(here, '../../../packages/asciidoc-pdf/assets/engine-notices/NOTICE.txt'),
  resolve(outputDir, 'vendor/asciidoctor-pdf/NOTICE.txt'),
);
console.log(`Wrote the notices of ${packages.length} packages → THIRD-PARTY-NOTICES.txt`);
