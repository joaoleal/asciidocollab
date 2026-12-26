// The production dependencies of an app, and whether somebody has agreed to each one's license.
//
// Every image and the browser bundle hand copies of these packages to other people, so a license is a
// condition of the release and not only a fact about a dependency. Permissive licenses are approved as
// a group. Anything else needs an entry in REVIEWED that says on what terms we ship it.
//
// Used by scripts/ci/licenses.mjs (the check) and apps/web/scripts/build-third-party-notices.mjs.

import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

/** Licenses that ask for no more than keeping their notice. */
export const APPROVED = new Set([
  '0BSD',
  'Apache-2.0',
  'BlueOak-1.0.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  'MIT',
  'MIT OR Apache-2.0',
  'MIT-0',
  'Unlicense',
]);

/**
 * Packages under any other license. `license` is what the package declared when it was reviewed: a
 * version that declares something else needs a new review. `terms` goes into the notices.
 */
export const REVIEWED = {
  '@dicebear/styles': {
    license: 'SEE LICENSE IN LICENSE.md',
    terms: 'MIT for the code; every avatar style names its artist and license below. Unchanged.',
  },
  '@img/sharp-libvips-*': {
    license: 'LGPL-3.0-or-later',
    terms:
      'A shared library that the web server loads, unchanged. It can be replaced in node_modules. ' +
      'Source: https://github.com/lovell/sharp-libvips',
  },
  '@visx/vendor': { license: 'MIT and ISC', terms: 'MIT for the package, ISC for the D3 modules in it.' },
  'caniuse-lite': {
    license: 'CC-BY-4.0',
    terms: 'Browser support data from https://caniuse.com, unchanged.',
  },
  citeproc: {
    license: 'CPAL-1.0 OR AGPL-1.0',
    terms:
      'Used under the Common Public Attribution License 1.0, unchanged apart from minification. ' +
      'Source: https://github.com/juris-m/citeproc-js',
  },
  'dictionary-*': {
    license: null, // each one is checked against apps/web/scripts/lib/dictionary-notices.mjs
    terms: 'A spelling dictionary. Its license and source are in /dictionaries/NOTICE.txt.',
  },
  dompurify: { license: '(MPL-2.0 OR Apache-2.0)', terms: 'Used under the Apache License 2.0.' },
  elkjs: {
    license: 'EPL-2.0',
    terms: 'Comes with the Prisma CLI, unchanged. Source: https://github.com/kieler/elkjs',
  },
  khroma: { license: 'UNDECLARED', terms: 'MIT, by its license file.' },
};

/**
 * Whether an entry is about a package: its exact name, or its beginning when the entry ends in `*`.
 *
 * @param {string} entry - Name in a list, such as `@img/sharp-libvips-*`.
 * @param {string} name - Package name.
 * @returns {boolean} True when they match.
 */
export function matches(entry, name) {
  return entry.endsWith('*') ? name.startsWith(entry.slice(0, -1)) : name === entry;
}

/**
 * The review that covers a package, by exact name or by a `*` at the end of an entry.
 *
 * @param {string} name - Package name.
 * @returns {{ license: string | null, terms: string } | undefined} The review, when there is one.
 */
export function reviewOf(name) {
  if (Object.hasOwn(REVIEWED, name)) return REVIEWED[name];
  const pattern = Object.keys(REVIEWED).find((key) => matches(key, name));
  return pattern === undefined ? undefined : REVIEWED[pattern];
}

/** The license a manifest declares, including the two older ways to write it. */
function declaredLicense(manifest) {
  const declared = manifest.license ?? manifest.licenses;
  const entries = (Array.isArray(declared) ? declared : [declared]).map((entry) =>
    typeof entry === 'object' && entry !== null ? entry.type : entry,
  );
  return entries.filter(Boolean).join(' OR ') || 'UNDECLARED';
}

/** The author's name, from either way a manifest can write it; empty when it names nobody. */
function authorOf({ author }) {
  const name = typeof author === 'string' ? author : author?.name;
  return (name ?? '').replace(/\s*[<(].*$/, '');
}

/**
 * Finds a dependency the way Node does: in the nearest node_modules above the package. Except in
 * .pnpm/node_modules, where pnpm links every package of the workspace, whoever needs it.
 */
function locate(name, from) {
  for (let directory = from; ; directory = dirname(directory)) {
    if (basename(directory) === '.pnpm') continue;
    const candidate = join(directory, 'node_modules', name);
    if (existsSync(join(candidate, 'package.json'))) return realpathSync(candidate);
    if (dirname(directory) === directory) return null;
  }
}

/**
 * Walks an app's installed production dependencies, workspace packages included but not listed.
 * Peer dependencies count when they are installed: pnpm installs them by itself, so they ship.
 *
 * @param {string} appDirectory - Directory of the app's package.json.
 * @param {{ includeDev?: boolean }} [options] - `includeDev` adds the app's own dev dependencies.
 * @returns {{ name: string, version: string, license: string, author: string, directory: string }[]} Sorted by name.
 * @throws {Error} When a dependency that is not optional is not installed.
 */
export function productionPackages(appDirectory, { includeDev = false } = {}) {
  const found = new Map();
  const visit = (directory, withDev) => {
    const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
    const key = `${manifest.name}@${manifest.version}`;
    if (found.has(key)) return;
    found.set(key, { name: manifest.name, version: manifest.version, license: declaredLicense(manifest), author: authorOf(manifest), directory });
    const required = { ...manifest.dependencies, ...(withDev ? manifest.devDependencies : {}) };
    const optional = { ...manifest.peerDependencies, ...manifest.optionalDependencies };
    for (const name of Object.keys({ ...required, ...optional })) {
      const dependency = locate(name, directory);
      if (dependency !== null) visit(dependency, false);
      else if (!Object.hasOwn(optional, name)) throw new Error(`${key} needs ${name}, which is not installed.`);
    }
  };
  visit(realpathSync(appDirectory), includeDev);
  return [...found.values()]
    .filter((entry) => !entry.name.startsWith('@asciidocollab/'))
    .toSorted((a, b) => (`${a.name}@${a.version}` < `${b.name}@${b.version}` ? -1 : 1));
}

/**
 * The packages nobody has agreed to ship.
 *
 * @param {readonly { name: string, version: string, license: string }[]} packages - What an app ships.
 * @returns {string[]} One line for each problem.
 */
export function unreviewed(packages) {
  return packages.flatMap(({ name, version, license }) => {
    if (APPROVED.has(license)) return [];
    const review = reviewOf(name);
    if (review === undefined) return [`${name}@${version} is under ${license}, which nobody has reviewed.`];
    if (review.license !== null && review.license !== license) {
      return [`${name}@${version} is under ${license}, but it was reviewed under ${review.license}.`];
    }
    return [];
  });
}

/**
 * The license and notice files a package ships.
 *
 * @param {string} directory - The installed package.
 * @returns {string[]} Their texts, with line endings and outer blank lines normalized.
 */
export function licenseTexts(directory) {
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /^(?:(?:un)?licen[cs]e|copying|notice)/i.test(entry.name))
    .map((entry) => entry.name)
    .toSorted()
    .map((name) => readFileSync(join(directory, name), 'utf8').replaceAll('\r\n', '\n').replace(/^\s*\n|\s+$/g, ''));
}

/**
 * Whether a package brings the text of its license: in a file of its own, or in its README.
 *
 * @param {string} directory - The installed package.
 * @returns {boolean} False when somebody has to add the text.
 */
export function statesItsLicense(directory) {
  if (licenseTexts(directory).length > 0) return true;
  return readdirSync(directory)
    .filter((name) => /^readme/i.test(name))
    .some((name) => /permission is hereby granted|permission to use, copy, modify/i.test(readFileSync(join(directory, name), 'utf8')));
}
