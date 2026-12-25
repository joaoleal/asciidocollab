import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const REPO = path.resolve(__dirname, '../../../..');
const SHIPPED = ['apps/api', 'apps/collab', 'apps/git-worker', 'apps/mcp', 'apps/web', 'packages/db'];

interface Manifest {
  license?: string;
  licenses?: { type: string }[];
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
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
  }

  function run() {
    return spawnSync('node', [path.join(root, 'scripts/ci/licenses.mjs')], { encoding: 'utf8' });
  }

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'licenses-'));
    for (const file of ['scripts/ci/licenses.mjs', 'scripts/lib/third-party-licenses.mjs']) {
      mkdirSync(path.join(root, path.dirname(file)), { recursive: true });
      copyFileSync(path.join(REPO, file), path.join(root, file));
    }
    for (const directory of SHIPPED) write(directory, { name: `@asciidocollab/${path.basename(directory)}` });
    install('prisma', { license: 'Apache-2.0' });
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

  test('ignores what is only installed for development, except the Prisma CLI of the migrate image', () => {
    apiDependsOn({ devDependencies: { linter: '1' } });
    install('linter', { license: 'GPL-3.0' });
    expect(run().status).toBe(0);
    install('prisma', { license: 'GPL-3.0' });
    expect(run().stderr).toContain('prisma@1.0.0 is under GPL-3.0');
  });

  test('asks for a new review when a reviewed package changes its license', () => {
    apiDependsOn({ dependencies: { citeproc: '1' } });
    install('citeproc', { license: 'CPAL-1.0 OR AGPL-1.0' });
    expect(run().status).toBe(0);
    install('citeproc', { license: 'AGPL-3.0' });
    expect(run().stderr).toContain('it was reviewed under CPAL-1.0 OR AGPL-1.0');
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
