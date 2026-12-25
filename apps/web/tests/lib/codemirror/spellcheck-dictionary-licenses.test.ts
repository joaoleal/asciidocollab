import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { SPELLCHECK_LANGUAGE_OPTIONS } from '@/lib/codemirror/spellcheck-languages';

const webRoot = path.resolve(__dirname, '../../..');
const notices = path.join(webRoot, 'scripts/lib/dictionary-notices.mjs');

describe('the licenses that ship with the spelling dictionaries', () => {
  let output: string;
  let notice: string;

  beforeAll(() => {
    output = mkdtempSync(path.join(tmpdir(), 'dictionaries-'));
    execFileSync('node', ['scripts/build-spellcheck-dictionary.mjs', '--out', output], { cwd: webRoot });
    notice = readFileSync(path.join(output, 'NOTICE.txt'), 'utf8');
  });

  afterAll(() => rmSync(output, { recursive: true, force: true }));

  test.each(SPELLCHECK_LANGUAGE_OPTIONS.map((option) => option.code))(
    'the %s dictionary comes with its own notice and an entry in NOTICE.txt',
    (code) => {
      expect(existsSync(path.join(output, `${code}.aff`))).toBe(true);
      expect(existsSync(path.join(output, `${code}.dic`))).toBe(true);
      const shipped = readFileSync(path.join(output, `${code}.license.txt`), 'utf8');
      expect(shipped).toBe(readFileSync(path.join(webRoot, `node_modules/dictionary-${code}/license`), 'utf8'));
      const section = notice.split('\n\n').find((part) => part.includes(`${code}.aff, ${code}.dic`));
      expect(section).toMatch(/License: \S/);
      expect(section).toMatch(/Source: https?:\/\//);
    },
  );

  test('every file NOTICE.txt names is in the folder', () => {
    const named = [...notice.matchAll(/[\w.-]+\.(?:txt|aff|dic)\b/g)].map((match) => match[0]);
    expect(named).toEqual(expect.arrayContaining(['GPL-2.0.txt', 'GPL-3.0.txt', 'MPL-1.1.txt', 'MPL-2.0.txt']));
    expect(named.filter((name) => !existsSync(path.join(output, name)))).toEqual([]);
  });

  test.each([
    ['version', { version: '9.9.9', license: 'GPL-3.0' }],
    ['license', { version: '2.0.0', license: 'MIT' }],
  ])('the build stops when a dictionary has a %s that nobody checked', (_what, installed) => {
    const code = `
      const { DICTIONARIES, assertChecked } = await import(${JSON.stringify(notices)});
      assertChecked(DICTIONARIES.find((record) => record.code === 'it'), ${JSON.stringify(installed)});
    `;
    const run = spawnSync('node', ['--input-type=module', '-e', code], { encoding: 'utf8' });
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain('dictionary-it');
  });
});
