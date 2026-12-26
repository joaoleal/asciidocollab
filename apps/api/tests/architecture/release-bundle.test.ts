import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const REPO = path.resolve(__dirname, '../../../..');
const SCRIPT = path.join(REPO, 'scripts/release/build-bundle.mjs');
const IMAGES = ['migrate', 'api', 'collab', 'git-worker', 'web', 'mcp'];
const DIGEST = `sha256:${'a'.repeat(64)}`;

function read(...segments: string[]) {
  return readFileSync(path.join(...segments), 'utf8');
}

describe('the archive of a release', () => {
  let work: string;

  function build(folder: string, ...options: string[]) {
    return spawnSync('node', [SCRIPT, '--out', path.join(work, folder), ...options], { encoding: 'utf8' });
  }

  function unpack(folder: string, version: string) {
    execFileSync('tar', ['-xzf', path.join(work, folder, `asciidocollab-${version}.tar.gz`), '-C', path.join(work, folder)]);
    return path.join(work, folder, 'asciidocollab');
  }

  beforeEach(() => {
    work = mkdtempSync(path.join(tmpdir(), 'release-bundle-test-'));
  });

  afterEach(() => {
    rmSync(work, { recursive: true, force: true });
  });

  it('names the published images of its version and builds none', () => {
    expect(build('out', '--version', '1.2.3').status).toBe(0);
    const compose = read(unpack('out', '1.2.3'), 'docker/docker-compose.prod.yml');
    for (const image of IMAGES) expect(compose).toContain(`    image: ghcr.io/asciidocollab/${image}:1.2.3\n`);
    expect(compose).not.toMatch(/build:|--build|asciidocollab\/[\w-]+:latest/);
  });

  it('is the version of the web app unless told otherwise', () => {
    const manifest: { version: string } = JSON.parse(read(REPO, 'apps/web/package.json'));
    expect(build('out').status).toBe(0);
    expect(existsSync(path.join(work, 'out', `asciidocollab-${manifest.version}.tar.gz`))).toBe(true);
  });

  it('names the digests of the images when it is given them', () => {
    const digests = path.join(work, 'digests.json');
    writeFileSync(digests, JSON.stringify(Object.fromEntries(IMAGES.map((image) => [image, DIGEST]))));
    expect(build('out', '--version', '1.2.3', '--digests', digests).status).toBe(0);
    expect(read(unpack('out', '1.2.3'), 'docker/docker-compose.prod.yml')).toContain(
      `image: ghcr.io/asciidocollab/git-worker:1.2.3@${DIGEST}\n`,
    );
  });

  it('refuses digests that miss an image, and a version that is none', () => {
    const digests = path.join(work, 'digests.json');
    writeFileSync(digests, JSON.stringify({ migrate: DIGEST }));
    const incomplete = build('out', '--version', '1.2.3', '--digests', digests);
    expect(incomplete.status).not.toBe(0);
    expect(incomplete.stderr).toContain('No digest for the image api');
    expect(build('out', '--version', 'latest').stderr).toContain('latest is not a version');
    expect(existsSync(path.join(work, 'out'))).toBe(false);
  });

  it('has scripts that can run, and nothing an installation makes for itself', () => {
    build('out', '--version', '1.2.3');
    const folder = unpack('out', '1.2.3');
    for (const script of ['generate-secrets.sh', 'backup.sh', 'restore.sh']) {
      expect(statSync(path.join(folder, 'docker', script)).mode & 0o111).not.toBe(0);
    }
    for (const own of ['.env', 'pki', 'backups']) expect(existsSync(path.join(folder, 'docker', own))).toBe(false);
  });

  it('keeps the settings of the installation it is unpacked over', () => {
    build('out', '--version', '1.2.3');
    const folder = unpack('out', '1.2.3');
    writeFileSync(path.join(folder, 'docker/.env'), 'SECRET=kept');
    writeFileSync(path.join(folder, 'docker/git-ca/mine.crt'), 'kept');
    writeFileSync(path.join(folder, 'docker/Caddyfile'), 'of the old version');
    execFileSync('tar', ['-xzf', '../asciidocollab-1.2.3.tar.gz', '--strip-components=1'], { cwd: folder });
    expect(read(folder, 'docker/.env')).toBe('SECRET=kept');
    expect(read(folder, 'docker/git-ca/mine.crt')).toBe('kept');
    expect(read(folder, 'docker/Caddyfile')).toBe(read(REPO, 'docker/Caddyfile'));
  });

  it('has every page that its own pages link to', () => {
    build('out', '--version', '1.2.3');
    const folder = unpack('out', '1.2.3');
    const pages = ['CHANGELOG.md', 'CONFIGURATION.md', 'docker/README.md', 'docker/git-worker-egress-policy.md',
      'docker/git-ca/README.md', 'docker/pdf-extensions/README.md'];
    const missing = pages.flatMap((page) =>
      [...read(folder, page).matchAll(/\]\((?!https?:|mailto:|#)([^)#\s]+)/g)]
        .filter(([, target]) => !existsSync(path.join(folder, path.dirname(page), target)))
        .map(([, target]) => `${page} → ${target}`),
    );
    expect(missing).toEqual([]);
  });

  it('is readable for the containers when it is unpacked as the guide says, whatever the umask', () => {
    build('out', '--version', '1.2.3');
    const command = /^tar (-\w+) "asciidocollab-\$version/m.exec(read(REPO, 'docker/README.md'));
    execFileSync('sh', ['-c', `umask 077 && tar ${command?.[1]} asciidocollab-1.2.3.tar.gz`], { cwd: path.join(work, 'out') });
    expect(statSync(path.join(work, 'out/asciidocollab/docker/Caddyfile')).mode & 0o777).toBe(0o644);
  });

  it('has the same bytes each time, and a checksum that holds', () => {
    build('one', '--version', '1.2.3');
    build('two', '--version', '1.2.3');
    const name = 'asciidocollab-1.2.3.tar.gz';
    expect(readFileSync(path.join(work, 'one', name)).equals(readFileSync(path.join(work, 'two', name)))).toBe(true);
    expect(() => execFileSync('sha256sum', ['--check', `${name}.sha256`], { cwd: path.join(work, 'one') })).not.toThrow();
  });
});
