import { readFileSync } from 'node:fs';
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
  });

  test.each([
    ['en_us', 'are permitted in any medium without royalty'],
    ['es', 'name: MIT/X11'],
    ['hsb', 'name: LPPL'],
    ['pt', 'name: BSD 3-clause licence'],
  ])('hold the openly licensed hyphenation patterns for %s, not the restricted ones of the gem', (language, terms) => {
    const patterns = readFileSync(path.join(PACKAGE, `ruby/shims/text-hyphen/${language}.rb`), 'utf8');
    expect(patterns).toContain(terms);
    const [, section = ''] = notices.split(`\nHyphenation patterns, ${language}.rb\n`);
    expect(section.split('\n====')[0]).toContain(terms);
  });
});
