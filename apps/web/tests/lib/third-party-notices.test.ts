import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import packageJson from '../../package.json';

const webRoot = path.resolve(__dirname, '../..');

describe('the notices of the software in the web app', () => {
  let output: string;
  let notices: string;

  beforeAll(() => {
    output = mkdtempSync(path.join(tmpdir(), 'notices-'));
    execFileSync('node', ['scripts/build-third-party-notices.mjs', '--out', output], { cwd: webRoot });
    notices = readFileSync(path.join(output, 'THIRD-PARTY-NOTICES.txt'), 'utf8');
  });

  afterAll(() => rmSync(output, { recursive: true, force: true }));

  test('are written before every development and production build', () => {
    expect(packageJson.scripts.predev).toContain('build:third-party-notices');
    expect(packageJson.scripts.prebuild).toContain('build:third-party-notices');
  });

  test('name every package the app depends on', () => {
    const names = Object.keys(packageJson.dependencies).filter(
      (name) => !name.startsWith('@asciidocollab/') && !name.startsWith('@types/'),
    );
    expect(names.filter((name) => !notices.includes(`\n${name} `))).toEqual([]);
  });

  test('give the terms and the source of the packages that are not under a permissive license', () => {
    expect(notices).toContain('Common Public Attribution License Version 1.0 (CPAL)');
    expect(notices).toContain('https://github.com/juris-m/citeproc-js');
    expect(notices).toContain('Eclipse Public License - v 2.0');
    expect(notices).toContain('https://github.com/lovell/sharp-libvips');
  });

  test('name every font the app loads', () => {
    const layout = readFileSync(path.join(webRoot, 'src/app/layout.tsx'), 'utf8');
    const fonts = /import \{([^}]*)\} from "next\/font\/google"/.exec(layout)?.[1].split(',').map((name) => name.trim().replaceAll('_', ' '));
    expect(fonts?.length).toBeGreaterThan(0);
    expect(fonts?.filter((font) => !notices.includes(font))).toEqual([]);
  });

  test('come with the notices of the PDF engine, and point to every other list', () => {
    const engine = readFileSync(path.join(output, 'vendor/asciidoctor-pdf/NOTICE.txt'), 'utf8');
    expect(engine).toContain('Notices for the AsciiDoCollab PDF engine');
    expect(notices).toContain('/vendor/asciidoctor-pdf/NOTICE.txt');
    expect(notices).toContain('/dictionaries/NOTICE.txt');
    for (const folder of ['fonts', 'base14-fonts', 'admonition-icons']) {
      expect(existsSync(path.join(webRoot, '../../packages/asciidoc-pdf/assets', folder, 'manifest.json'))).toBe(true);
    }
  });
});
