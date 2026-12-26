#!/usr/bin/env node
// Makes the archive that people install a release from: the files of docker/ that an installation needs,
// with a compose file that names the published images of that version instead of building them.
//
//   node scripts/release/build-bundle.mjs --out <folder> [--version 0.9.0] [--images ghcr.io/asciidocollab]
//                                         [--digests <file>]
//
// The archive unpacks into asciidocollab/, whatever the version, so that an upgrade is unpacking the next one
// over it. It holds none of the files an installation makes for itself: docker/.env, docker/pki, the backups.
//
// `--digests` is a JSON object of image name and digest, {"api": "sha256:…"}. The compose file then names both the
// version and the digest, so that an installation runs the images that were tested even if a tag moves.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const IMAGES = ['migrate', 'api', 'collab', 'git-worker', 'web', 'mcp'];
const FILES = [
  'LICENSE',
  'CHANGELOG.md',
  'CONFIGURATION.md',
  'docker/README.md',
  'docker/THIRD-PARTY-NOTICES.txt',
  'docker/Caddyfile',
  'docker/generate-secrets.sh',
  'docker/backup.sh',
  'docker/restore.sh',
  'docker/lib',
  'docker/git-ca/README.md',
  'docker/pdf-extensions/README.md',
  'docker/git-worker-egress-policy.md',
];

const { values } = parseArgs({
  options: {
    out: { type: 'string' },
    version: { type: 'string', default: JSON.parse(readFileSync(join(ROOT, 'apps/web/package.json'), 'utf8')).version },
    images: { type: 'string', default: 'ghcr.io/asciidocollab' },
    digests: { type: 'string' },
  },
});
if (values.out === undefined) throw new Error('Usage: build-bundle.mjs --out <folder> [--version …] [--images …] [--digests <file>]');
if (!/^\d+\.\d+\.\d+(?:-[\w.]+)?$/.test(values.version)) throw new Error(`${values.version} is not a version such as 0.9.0.`);
const digests = values.digests === undefined ? undefined : JSON.parse(readFileSync(values.digests, 'utf8'));

/** The reference of a published image. */
function reference(name) {
  const tagged = `${values.images}/${name}:${values.version}`;
  if (digests === undefined) return tagged;
  if (!/^sha256:[\da-f]{64}$/.test(digests[name])) throw new Error(`No digest for the image ${name}.`);
  return `${tagged}@${digests[name]}`;
}

/** The compose file without what only a checkout can do: every `build` goes, and every image of ours gets its version. */
function releasedCompose(source) {
  const compose = source
    .replace(/^x-build: &build\n(?:[ #].*\n)+\n/m, '')
    .replaceAll(/^ {4}build: \{.*\}\n/gm, '')
    .replaceAll(/^ {4}build:\n(?: {6}.*\n)+/gm, '')
    .replaceAll(' up -d --build', ' up -d');
  const named = new Set();
  const released = compose.replaceAll(/^( {4}image: )asciidocollab\/([\w-]+):latest$/gm, (_line, key, name) => {
    named.add(name);
    return `${key}${reference(name)}`;
  });
  const missing = IMAGES.filter((name) => !named.delete(name));
  if (missing.length > 0 || named.size > 0) {
    throw new Error(`The images in docker-compose.prod.yml changed: missing ${missing.join(', ')}; new ${[...named].join(', ')}.`);
  }
  if (/^\s*[^#\s].*\bbuild\b|^\s*build:/m.test(released)) throw new Error('docker-compose.prod.yml still builds something.');
  return released;
}

const name = `asciidocollab-${values.version}.tar.gz`;
const out = resolve(values.out);
const work = mkdtempSync(join(tmpdir(), 'release-bundle-'));
try {
  const folder = join(work, 'asciidocollab');
  for (const file of FILES) cpSync(join(ROOT, file), join(folder, file), { recursive: true });
  writeFileSync(
    join(folder, 'docker/docker-compose.prod.yml'),
    releasedCompose(readFileSync(join(ROOT, 'docker/docker-compose.prod.yml'), 'utf8')),
  );
  // Pages of the repository that are not in the archive.
  const configuration = join(folder, 'CONFIGURATION.md');
  writeFileSync(
    configuration,
    readFileSync(configuration, 'utf8').replaceAll(
      '](apps/',
      `](https://github.com/asciidocollab/asciidocollab/blob/v${values.version}/apps/`,
    ),
  );
  mkdirSync(out, { recursive: true });
  // The same input gives the same archive: no names, times or order of this machine.
  const normalized = ['--sort=name', '--owner=0', '--group=0', '--numeric-owner', '--mtime=@0', '--mode=u=rwX,go=rX'];
  const tar = execFileSync('tar', [...normalized, '-C', work, '-cf', '-', 'asciidocollab'], { maxBuffer: 2 ** 26 });
  const archive = execFileSync('gzip', ['-n', '-9'], { input: tar, maxBuffer: 2 ** 26 });
  writeFileSync(join(out, name), archive);
  writeFileSync(join(out, `${name}.sha256`), `${createHash('sha256').update(archive).digest('hex')}  ${name}\n`);
  console.log(join(out, name));
} finally {
  rmSync(work, { recursive: true, force: true });
}
