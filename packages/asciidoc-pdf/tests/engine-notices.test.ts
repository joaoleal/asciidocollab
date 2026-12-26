import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const PACKAGE = path.join(__dirname, '..');

/** Read from committed files only; `check:engine-notices` compares the notices with the gems themselves. */
describe('the notices of what is compiled into the engine', () => {
  const notices = readFileSync(path.join(PACKAGE, 'assets/engine-notices/NOTICE.txt'), 'utf8');

  test('cover every gem in the lockfile at its locked version', () => {
    const lockfile = readFileSync(path.join(PACKAGE, 'ruby/Gemfile.lock'), 'utf8');
    const [, remote = ''] = lockfile.split('\nGEM\n');
    const gems = [...remote.split('\n\n')[0].matchAll(/^ {4}(\S+) \(([\d.]+)\)$/gm)].map(([, name, version]) => `${name}-${version}`);
    expect(gems.length).toBeGreaterThan(20);
    expect(gems.filter((gem) => !notices.includes(`\n${gem}\n`))).toEqual([]);
  });

  test('come from the ruby.wasm release the build pins', () => {
    const script = readFileSync(path.join(PACKAGE, 'ruby/build-wasm.sh'), 'utf8');
    // A bump needs a fresh copy of vendor/ruby.wasm: https://github.com/ruby/ruby.wasm, NOTICE.
    expect(script).toContain('RUBY_WASM_VERSION:=2.8.1');
    expect(notices).toContain('# Notices for ruby.wasm');
    // Its Ruby comes with RDoc, which has fonts, and with these gems.
    for (const part of ['Lato', 'Source Code Pro', 'power_assert-2.0.3', 'test-unit-3.6.1', 'minitest-5.20.0', 'Python Software Foundation']) {
      expect(notices).toContain(part);
    }
  });

  test('come from texts that the README beside them explains', () => {
    const vendor = path.join(PACKAGE, 'vendor');
    const readme = readFileSync(path.join(vendor, 'README.md'), 'utf8');
    const texts = readdirSync(vendor, { recursive: true, encoding: 'utf8' }).filter((file) => /\.txt$|LICENSE/.test(file));
    expect(texts.length).toBeGreaterThan(0);
    expect(texts.filter((file) => !readme.includes(`\`${path.basename(file)}\``))).toEqual([]);
  });

  test('state the terms of the Public Suffix List, which the license of its gem leaves out', () => {
    expect(notices).toContain('The Public Suffix List, under the Mozilla Public License 2.0');
    expect(notices).toContain('Mozilla Public License Version 2.0');
  });

  test('need not name what is only in the tests and examples of the gems, because the build removes those', () => {
    const script = readFileSync(path.join(PACKAGE, 'ruby/build-wasm.sh'), 'utf8');
    expect(script).toContain('/gems/*/{spec,test,examples}');
  });

  test('have no hyphenation patterns without a permission to distribute them', () => {
    expect(notices).not.toMatch(/\nHyphenation patterns, no\d?\.rb\n/);
  });

  test.each([
    ['cs', 'name: GPL'],
    ['hr', 'Permission is hereby granted, free of charge'],
    ['ia', 'name: LPPL'],
    ['lt', 'name: MIT'],
    ['mn', 'name: MIT'],
    ['en_us', 'are permitted in any medium without royalty'],
    ['es', 'name: MIT/X11'],
    ['hsb', 'name: LPPL'],
    ['pt', 'name: BSD 3-clause licence'],
  ])('hold the openly licensed hyphenation patterns for %s, not the ones of the gem', (language, terms) => {
    const patterns = readFileSync(path.join(PACKAGE, `ruby/shims/text-hyphen/${language}.rb`), 'utf8');
    expect(patterns).toContain(terms);
    const [, section = ''] = notices.split(`\nHyphenation patterns, ${language}.rb\n`);
    expect(section.split('\n====')[0]).toContain(terms);
  });
});
