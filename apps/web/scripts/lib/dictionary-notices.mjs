// Where each bundled spelling dictionary comes from and which license it is under.
//
// The app only reads the dictionaries as data, but it hands copies of them to everyone who installs it
// or opens it in a browser. Each license asks for its notice to go with those copies, and the GPL also
// asks for the source. `renderNotice` writes both into the file that is served beside them.
//
// `version` and `license` are what was checked for this table. The build stops when the installed
// package differs, because a new version can come from another source or under another license: check
// the package's `license` file and the project's `script/crawl.sh`
// (https://github.com/wooorm/dictionaries), then update the entry.

/**
 * @typedef {object} DictionaryRecord
 * @property {string} code - ISO 639-1 code; also the asset name and the `dictionary-<code>` package.
 * @property {string} language - Language name for the notice.
 * @property {string} version - Package version this record was checked against.
 * @property {string} license - License expression the package declares.
 * @property {string} use - The license these copies are distributed under.
 * @property {readonly string[]} texts - License texts in `third-party/dictionaries` that it needs.
 * @property {string} source - Where the source can be downloaded.
 */

/** @type {readonly DictionaryRecord[]} */
export const DICTIONARIES = [
  {
    code: 'en',
    language: 'English (United States)',
    version: '4.0.0',
    license: '(MIT AND BSD)',
    use: 'MIT and BSD',
    texts: [],
    source: 'http://wordlist.aspell.net/dicts/ (SCOWL 2020.12.07)',
  },
  {
    code: 'es',
    language: 'Spanish',
    version: '4.0.0',
    license: '(GPL-3.0 OR LGPL-3.0 OR MPL-1.1)',
    use: 'Mozilla Public License 1.1, chosen from the three it offers',
    texts: ['MPL-1.1'],
    source: 'https://github.com/sbosio/rla-es/tree/v2.8',
  },
  {
    code: 'fr',
    language: 'French',
    version: '3.0.0',
    license: 'MPL-2.0',
    use: 'Mozilla Public License 2.0',
    texts: ['MPL-2.0'],
    source: 'https://grammalecte.net/',
  },
  {
    code: 'pt',
    language: 'Portuguese (Brazil)',
    version: '4.0.0',
    license: '(LGPL-3.0 OR MPL-2.0)',
    use: 'Mozilla Public License 2.0, chosen from the two it offers',
    texts: ['MPL-2.0'],
    source: 'https://github.com/LibreOffice/dictionaries/tree/master/pt_BR',
  },
  {
    code: 'de',
    language: 'German',
    version: '3.0.0',
    license: '(GPL-2.0 OR GPL-3.0)',
    use: 'GNU General Public License, version 2 or 3',
    texts: ['GPL-2.0', 'GPL-3.0'],
    // The word list is generated from this archive with `make hunspell-all`.
    source: 'https://www.j3e.de/ispell/igerman98/dict/igerman98-20161207.tar.bz2',
  },
  {
    code: 'it',
    language: 'Italian',
    version: '2.0.0',
    license: 'GPL-3.0',
    use: 'GNU General Public License, version 3',
    texts: ['GPL-3.0'],
    source: 'https://sourceforge.net/projects/aoo-extensions/files/1204/14/dict-it.oxt/download',
  },
  {
    code: 'uk',
    language: 'Ukrainian',
    version: '4.0.0',
    license: 'GPL-3.0',
    use: 'GNU General Public License, version 3',
    texts: ['GPL-3.0'],
    // The word list is generated from this version of the project.
    source: 'https://github.com/brown-uk/dict_uk/tree/v6.1.0',
  },
  {
    code: 'pl',
    language: 'Polish',
    version: '2.0.0',
    license: '(GPL-3.0 OR LGPL-3.0 OR MPL-2.0)',
    use: 'Mozilla Public License 2.0, chosen from the three it offers',
    texts: ['MPL-2.0'],
    source: 'https://sourceforge.net/projects/aoo-extensions/files/806/4/pl-dict.oxt/download',
  },
  {
    code: 'tr',
    language: 'Turkish',
    version: '2.0.0',
    license: 'MIT',
    use: 'MIT',
    texts: [],
    source: 'https://github.com/hrzafer/hunspell-tr',
  },
];

/**
 * Stops the build when the installed package is not the one its record was checked against.
 *
 * @param {DictionaryRecord} record - The checked record.
 * @param {{ version: string, license: string }} installed - The installed package's manifest.
 * @throws {Error} When the version or the license differs.
 */
export function assertChecked(record, installed) {
  if (installed.version === record.version && installed.license === record.license) return;
  throw new Error(
    `dictionary-${record.code} is ${installed.version} under ${installed.license}, but its notice was ` +
      `checked for ${record.version} under ${record.license}. Check its license and source, then ` +
      'update scripts/lib/dictionary-notices.mjs.',
  );
}

/**
 * Writes the notice that is served beside the dictionaries.
 *
 * @param {readonly DictionaryRecord[]} records - The dictionaries being shipped.
 * @returns {string} Plain text, one section per dictionary.
 */
export function renderNotice(records) {
  const sections = records.map((record) =>
    [
      `${record.language}: ${record.code}.aff, ${record.code}.dic`,
      `  License: ${record.use}`,
      `  Authors and notices: ${record.code}.license.txt`,
      ...(record.texts.length > 0 ? [`  License text: ${record.texts.map((text) => `${text}.txt`).join(', ')}`] : []),
      `  Source: ${record.source}`,
      `  Packaged as: https://www.npmjs.com/package/dictionary-${record.code}/v/${record.version}`,
    ].join('\n'),
  );
  return `${[
    'Spelling dictionaries',
    'AsciiDoCollab is licensed under the Apache License 2.0. The spelling dictionaries in this folder are\n' +
      'separate works by other authors, under the licenses below. AsciiDoCollab reads them as data and\n' +
      'ships them as published in the npm packages named here, which convert the originals to UTF-8.',
    ...sections,
  ].join('\n\n')}\n`;
}
