#!/usr/bin/env node
// Fails when an app ships a package under a license that nobody has reviewed.
// The rules and the reviews are in scripts/lib/third-party-licenses.mjs. Part of gate Job 1.

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { productionPackages, unreviewed } from '../lib/third-party-licenses.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

// One entry for each production image. The migrate image runs the Prisma CLI, a dev dependency.
const SHIPPED = [
  ['apps/api'],
  ['apps/collab'],
  ['apps/git-worker'],
  ['apps/mcp'],
  ['apps/web'],
  ['packages/db', { alsoInclude: ['prisma'] }],
];

const problems = new Map();
let checked = 0;
for (const [directory, options] of SHIPPED) {
  const packages = productionPackages(resolve(root, directory), options);
  checked += packages.length;
  for (const problem of unreviewed(packages)) problems.set(problem, [...(problems.get(problem) ?? []), directory]);
}

if (problems.size > 0) {
  for (const [problem, directories] of problems) console.error(`[licenses] ${problem} Shipped by ${directories.join(', ')}.`);
  console.error('[licenses] Read its license. If we can ship it, say on what terms in REVIEWED,');
  console.error('[licenses] scripts/lib/third-party-licenses.mjs. If not, remove the package.');
  process.exit(1);
}
console.log(`[licenses] ${SHIPPED.length} images, ${checked} packages: every license is approved or reviewed.`);
