#!/usr/bin/env node
// Fails when an app ships a package under a license that nobody has reviewed, or a server image ships one
// without the text of its license.
// The rules and the reviews are in scripts/lib/third-party-licenses.mjs. Part of gate Job 1.

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { productionPackages, statesItsLicense, unreviewed } from '../lib/third-party-licenses.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

// One entry for each production image. The migrate image is packages/db with its dev dependencies.
const SHIPPED = [
  ['apps/api'],
  ['apps/collab'],
  ['apps/git-worker'],
  ['apps/mcp'],
  ['apps/web'],
  ['packages/db', { includeDev: true }],
];

// The words of docker/THIRD-PARTY-NOTICES.txt, which every image has: the packages without a text of their own.
const noticed = new Set(readFileSync(resolve(root, 'docker/THIRD-PARTY-NOTICES.txt'), 'utf8').split(/[\s,]+/));

/** The packages that ship without the text of their license. The web app's build collects its own. */
const withoutText = (directory, packages) =>
  directory === 'apps/web'
    ? []
    : packages
        .filter((shipped) => !noticed.has(shipped.name) && !statesItsLicense(shipped.directory))
        .map(({ name, version }) => `${name}@${version} has no license text. Add it to docker/THIRD-PARTY-NOTICES.txt.`);

const problems = new Map();
let checked = 0;
for (const [directory, options] of SHIPPED) {
  const packages = productionPackages(resolve(root, directory), options);
  checked += packages.length;
  for (const problem of [...unreviewed(packages), ...withoutText(directory, packages)]) problems.set(problem, [...(problems.get(problem) ?? []), directory]);
}

if (problems.size > 0) {
  for (const [problem, directories] of problems) console.error(`[licenses] ${problem} Shipped by ${directories.join(', ')}.`);
  console.error('[licenses] For a license nobody has reviewed: read it. If we can ship it, say on what terms in');
  console.error('[licenses] REVIEWED, scripts/lib/third-party-licenses.mjs. If not, remove the package.');
  process.exit(1);
}
console.log(`[licenses] ${SHIPPED.length} images, ${checked} packages: every license is approved or reviewed, and comes with its text.`);
