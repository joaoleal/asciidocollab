import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { preProcessFile } from 'typescript';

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

  test('name every package that the source, the stylesheets or a copied asset uses', () => {
    const files = execFileSync('git', ['ls-files', 'src', 'scripts/build-*.mjs'], { cwd: webRoot, encoding: 'utf8' })
      .split('\n')
      .filter((file) => /\.(?:tsx?|mjs|css)$/.test(file));
    const used = new Set<string>();
    for (const file of files) {
      const source = readFileSync(path.join(webRoot, file), 'utf8');
      // A build script imports its own tools; what it resolves is what it copies.
      const asset = file.endsWith('.css') ? /^@import ['"]([^'"]+)/gm : /require\.resolve\(['"]([^'"]+)/g;
      const specifiers = [
        ...[...source.matchAll(asset)].map((match) => match[1]),
        ...(file.startsWith('src/') ? preProcessFile(source).importedFiles.map((imported) => imported.fileName) : []),
      ];
      for (const specifier of specifiers) {
        const name = /^(?:@[\w-]+\/)?[\w][\w.-]*/.exec(specifier)?.[0];
        if (name !== undefined && !isBuiltin(specifier) && !name.startsWith('@asciidocollab/')) used.add(name);
      }
    }
    expect([...used]).toEqual(expect.arrayContaining(['react', 'pdfjs-dist', 'tailwindcss', 'mathjax']));
    expect([...used].filter((name) => !notices.includes(`\n${name} `))).toEqual([]);
  });

  test('give the terms and the source of the packages that are not under a permissive license', () => {
    expect(notices).toContain('Common Public Attribution License Version 1.0 (CPAL)');
    expect(notices).toContain('https://github.com/juris-m/citeproc-js');
    expect(notices).toContain('Eclipse Public License - v 2.0');
    expect(notices).toContain('https://github.com/lovell/sharp-libvips');
    expect(notices).toContain('GNU LESSER GENERAL PUBLIC LICENSE');
    expect(notices).toContain('| cairo ');
  });

  test('give a license text for every package, and name whose it is', () => {
    expect(notices).not.toContain('{copyright}');
    expect(notices).not.toContain('(c) the authors of');
    expect(notices).toContain('Copyright (C) 2014-present Dan Allen');
  });

  test('name the software inside other packages', () => {
    for (const name of ['path-to-regexp', '@edge-runtime/cookies', 'Ariya Hidayat', 'Jason Davies', 'ammonia 4', 'cssparser 0', 'hash.js', '@modelcontextprotocol/sdk', 'image-size', 'Koen Bok', 'Luc Thevenard', 'Harry Stevens', 'Expat maintainers', 'Universite catholique de Louvain', 'Undici contributors', 'Jeremiah Senkpiel']) {
      expect(notices).toContain(name);
    }
  });

  test('begin with a list that says on which line each part is', () => {
    const lines = notices.split('\n');
    const [beginning] = notices.split('='.repeat(80));
    const listed = [...beginning.matchAll(/^ *(\d+) {2}(\S.*)$/gm)];
    expect(listed.length).toBeGreaterThan(300);
    const wrong = listed.filter(([, line, name]) => {
      const start = Number(line) - 1;
      const end = lines.indexOf('='.repeat(80), start + 1);
      return lines[start] !== '='.repeat(80) || !lines.slice(start + 1, end).includes(name);
    });
    expect(wrong.map(([entry]) => entry)).toEqual([]);
  });

  test('come from texts that the README beside them explains', () => {
    const directory = path.join(webRoot, 'third-party');
    const readme = readFileSync(path.join(directory, 'README.md'), 'utf8');
    const files = ['embedded', 'dictionaries', 'templates'].flatMap((folder) => readdirSync(path.join(directory, folder)));
    expect(files.length).toBeGreaterThan(0);
    expect(files.filter((file) => !readme.includes(`\`${file}\``))).toEqual([]);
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
