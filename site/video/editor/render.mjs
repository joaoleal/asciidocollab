#!/usr/bin/env node
// Builds each clip's HyperFrames project (build.mjs) and renders it.
//
//   pnpm --filter @asciidocollab/site-video render            every clip that has a timeline
//   pnpm --filter @asciidocollab/site-video render writing    one clip
//
// Each clip comes out as ../build/out/<clip>.mp4 plus a poster, <clip>.jpg, taken from the middle of
// its second step. HyperFrames telemetry and update checks are off for every command run from here.
// HyperFrames refuses a cache directory that another account could write to, so it gets its own
// (HYPERFRAMES_CACHE_DIR, default ~/.hyperframes-cache), created private.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BUILD = path.resolve(HERE, '../build');
const OUT = path.join(BUILD, 'out');
const CACHE = process.env.HYPERFRAMES_CACHE_DIR ?? path.join(os.homedir(), '.hyperframes-cache');
mkdirSync(CACHE, { recursive: true, mode: 0o700 });
// A clip's extracted frames take several gigabytes, which a /tmp held in memory cannot spare.
const TMP = path.join(BUILD, 'tmp');
mkdirSync(TMP, { recursive: true });
const env = { ...process.env, TMPDIR: TMP, HYPERFRAMES_CACHE_DIR: CACHE, HYPERFRAMES_NO_TELEMETRY: '1', DO_NOT_TRACK: '1', HYPERFRAMES_NO_UPDATE_CHECK: '1', HYPERFRAMES_SKIP_SKILLS: '1' };

execFileSync('node', [path.join(HERE, 'build.mjs'), ...process.argv.slice(2)], { stdio: 'inherit', env });
mkdirSync(OUT, { recursive: true });

const wanted = process.argv.slice(2);
const clips = (wanted.length > 0 ? wanted : ['hero', 'writing', 'collaboration', 'review', 'pdf', 'git']).filter((clip) =>
  existsSync(path.join(BUILD, 'hf', clip, 'index.html')),
);
for (const clip of clips) {
  const project = path.join(BUILD, 'hf', clip);
  const video = path.join(OUT, `${clip}.mp4`);
  execFileSync('pnpm', ['exec', 'hyperframes', 'render', project, '--output', video, '--fps', '30', '--quality', 'delivery', '--video-frame-format', 'png', '--strict'], {
    cwd: HERE,
    stdio: 'inherit',
    env,
  });
  const timeline = JSON.parse(readFileSync(path.join(BUILD, 'public', clip, 'timeline.json'), 'utf8'));
  const posterStep = timeline.steps[1] ?? timeline.steps[0];
  const at = posterStep ? (posterStep.startMs + posterStep.endMs) / 2000 : 1;
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-ss', String(at), '-i', video, '-frames:v', '1', '-q:v', '3', path.join(OUT, `${clip}.jpg`)], { stdio: 'inherit' });
  console.log(`${clip}: ${video}`);
}
