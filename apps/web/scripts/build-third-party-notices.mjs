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

import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
  { package: 'citeproc', title: 'License text for citeproc', terms: 'See citeproc below.', texts: ['CPAL-1.0'] },
];

// Types are gone after the build, and Playwright is there only because Next.js can use it in tests.
const packages = productionPackages(resolve(here, '..')).filter(
  (entry) => !entry.name.startsWith('@types/') && !/^(?:@playwright\/test|playwright(?:-core)?)$/.test(entry.name),
);
const problems = unreviewed(packages);
if (problems.length > 0) {
  throw new Error(`${problems.join('\n')}\nReview them in scripts/lib/third-party-licenses.mjs.`);
}
const absent = EMBEDDED.filter((entry) => !packages.some((shipped) => matches(entry.package, shipped.name)));
if (absent.length > 0) {
  throw new Error(`No longer shipped: ${absent.map((entry) => entry.package).join(', ')}. Update EMBEDDED.`);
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

/** The licensing part of the README of the package an entry is about. */
function licensingInReadme(entry) {
  const { directory } = packages.find((shipped) => matches(entry.package, shipped.name));
  const licensing = /^## Licensing\n[\s\S]*/m.exec(readFileSync(resolve(directory, 'README.md'), 'utf8'))?.[0];
  if (licensing === undefined) throw new Error(`The README of ${entry.package} no longer lists its licenses.`);
  return licensing.replace(/^## Licensing\n+/, '').trim();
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
  const author = shipped.author === '' ? '' : ` Author: ${shipped.author}.`;
  const missing = body === '' && terms === '' ? `The package has no license text. It declares ${shipped.license}.${author}` : '';
  const text = [terms, body, missing].filter(Boolean).join('\n\n');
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
      [entry.terms, ...(entry.readme ? [licensingInReadme(entry)] : []), ...entry.texts.map(readEmbedded)].join('\n\n'),
    ),
  ),
  ...[...groups].map(([text, names]) => section(names.join('\n'), text)),
];

mkdirSync(resolve(outputDir, 'vendor/asciidoctor-pdf'), { recursive: true });
writeFileSync(resolve(outputDir, 'THIRD-PARTY-NOTICES.txt'), `${notices.join('\n\n')}\n`);
copyFileSync(
  resolve(here, '../../../packages/asciidoc-pdf/assets/engine-notices/NOTICE.txt'),
  resolve(outputDir, 'vendor/asciidoctor-pdf/NOTICE.txt'),
);
console.log(`Wrote the notices of ${packages.length} packages → THIRD-PARTY-NOTICES.txt`);
