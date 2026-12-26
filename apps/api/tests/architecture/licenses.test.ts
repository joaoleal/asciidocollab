import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const REPO = path.resolve(__dirname, '../../../..');
const SHIPPED = ['apps/api', 'apps/collab', 'apps/git-worker', 'apps/mcp', 'apps/web', 'packages/db'];

interface Manifest {
  license?: string;
  licenses?: { type: string }[];
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

describe('the check of the licenses that ship', () => {
  let root: string;

  function write(directory: string, manifest: Manifest & { name: string }) {
    mkdirSync(path.join(root, directory), { recursive: true });
    writeFileSync(path.join(root, directory, 'package.json'), JSON.stringify({ version: '1.0.0', ...manifest }));
  }

  function install(name: string, manifest: Manifest) {
    write(`node_modules/${name}`, { name, ...manifest });
    writeFileSync(path.join(root, 'node_modules', name, 'LICENSE'), 'The terms.');
  }

  function run() {
    return spawnSync('node', [path.join(root, 'scripts/ci/licenses.mjs')], { encoding: 'utf8' });
  }

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'licenses-'));
    for (const file of ['scripts/ci/licenses.mjs', 'scripts/lib/third-party-licenses.mjs', 'docker/THIRD-PARTY-NOTICES.txt']) {
      mkdirSync(path.join(root, path.dirname(file)), { recursive: true });
      copyFileSync(path.join(REPO, file), path.join(root, file));
    }
    for (const directory of SHIPPED) write(directory, { name: `@asciidocollab/${path.basename(directory)}` });
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function apiDependsOn(manifest: Manifest) {
    write('apps/api', { name: '@asciidocollab/api', ...manifest });
  }

  test('passes permissive licenses, however the manifest writes them', () => {
    apiDependsOn({ dependencies: { modern: '1', older: '1' } });
    install('modern', { license: 'MIT' });
    install('older', { licenses: [{ type: 'ISC' }] });
    expect(run().status).toBe(0);
  });

  test('names a copyleft package that only a dependency of a dependency brings, and the app that ships it', () => {
    apiDependsOn({ dependencies: { direct: '1' } });
    install('direct', { license: 'MIT', dependencies: { hidden: '1' } });
    install('hidden', { license: 'AGPL-3.0' });
    const result = run();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('hidden@1.0.0 is under AGPL-3.0');
    expect(result.stderr).toContain('apps/api');
  });

  test('refuses a package that declares no license', () => {
    apiDependsOn({ dependencies: { silent: '1' } });
    install('silent', {});
    expect(run().stderr).toContain('silent@1.0.0 is under UNDECLARED');
  });

  test('ignores what is only installed for development, except in the migrate image', () => {
    install('tool', { license: 'GPL-3.0' });
    apiDependsOn({ devDependencies: { tool: '1' } });
    expect(run().status).toBe(0);
    write('packages/db', { name: '@asciidocollab/db', devDependencies: { tool: '1' } });
    expect(run().stderr).toContain('tool@1.0.0 is under GPL-3.0');
  });

  test('checks the peer dependencies that are installed, and passes the ones that are not', () => {
    apiDependsOn({ dependencies: { client: '1' } });
    install('client', { license: 'MIT', peerDependencies: { cli: '1' } });
    expect(run().status).toBe(0);
    install('cli', { license: 'AGPL-3.0' });
    expect(run().stderr).toContain('cli@1.0.0 is under AGPL-3.0');
  });

  test('does not take a package for a dependency because pnpm keeps it for another one', () => {
    apiDependsOn({ dependencies: { client: '1' } });
    const store = 'node_modules/.pnpm';
    write(`${store}/client@1.0.0/node_modules/client`, { name: 'client', license: 'MIT', peerDependencies: { cli: '1' } });
    writeFileSync(path.join(root, store, 'client@1.0.0/node_modules/client/LICENSE'), 'The terms.');
    write(`${store}/node_modules/cli`, { name: 'cli', license: 'AGPL-3.0' });
    symlinkSync(path.join(root, store, 'client@1.0.0/node_modules/client'), path.join(root, 'node_modules/client'));
    expect(run().status).toBe(0);
  });

  test('asks for a new review when a reviewed package changes its license', () => {
    apiDependsOn({ dependencies: { citeproc: '1' } });
    install('citeproc', { license: 'CPAL-1.0 OR AGPL-1.0' });
    expect(run().status).toBe(0);
    install('citeproc', { license: 'AGPL-3.0' });
    expect(run().stderr).toContain('it was reviewed under CPAL-1.0 OR AGPL-1.0');
  });

  test('refuses a package that comes without the text of its license, unless our notices have it', () => {
    apiDependsOn({ dependencies: { bare: '1' } });
    write('node_modules/bare', { name: 'bare', license: 'MIT' });
    expect(run().stderr).toContain('bare@1.0.0 has no license text');
    writeFileSync(path.join(root, 'node_modules/bare/README.md'), 'Permission is hereby granted, free of charge');
    expect(run().status).toBe(0);
    rmSync(path.join(root, 'node_modules/bare/README.md'));
    writeFileSync(path.join(root, 'docker/THIRD-PARTY-NOTICES.txt'), '  bare   Copyright (c) Somebody');
    expect(run().status).toBe(0);
  });

  test('fails when a dependency is not installed, unless it is optional', () => {
    apiDependsOn({ optionalDependencies: { 'other-platform': '1' } });
    expect(run().status).toBe(0);
    apiDependsOn({ dependencies: { missing: '1' } });
    expect(run().stderr).toContain('needs missing, which is not installed');
  });

  test('every license this repository ships is approved or reviewed', () => {
    expect(execFileSync('node', [path.join(REPO, 'scripts/ci/licenses.mjs')], { encoding: 'utf8' })).toContain(
      `${SHIPPED.length} images`,
    );
    const images = readFileSync(path.join(REPO, 'scripts/ci/docker.sh'), 'utf8').match(/^TARGETS=\((.*)\)$/m)?.[1];
    expect(images?.split(' ')).toHaveLength(SHIPPED.length);
  });
});
