#!/usr/bin/env node
// Turns each recorded clip into a HyperFrames project, ready to preview or render.
//
//   node build.mjs            every clip that has a timeline
//   node build.mjs writing    one clip
//
// Input, per clip: ../build/public/<clip>/timeline.json and the recordings it names, written by the
// recorder (apps/web/e2e/demo/site/recorder.ts); the narration in ../build/audio/<clip>/; the music
// in ../build/music.mp3 (or MUSIC_FILE).
// Output: ../build/hf/<clip>/, an index.html plus its assets.
//
// The composition is plain HTML. Everything timed (the recordings, each caption, each line of
// narration, the music) is an element with data-start and data-duration. Everything that moves
// (the camera, the pointer, the click ripples, the layout changes, the fades) is drawn by one
// function of time, renderAt(t), which HyperFrames calls on every seek. No animation library.

import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BUILD = path.resolve(HERE, '../build');
const PUBLIC = path.join(BUILD, 'public');
const HF = path.join(BUILD, 'hf');
const FONTS = path.resolve(HERE, '../../ui/font');
export const CLIPS = ['hero', 'writing', 'collaboration', 'review', 'export', 'themes', 'git', 'assistants'];

/** The recorded browser window in CSS pixels, unless the timeline names another size; every coordinate in a timeline is in this space. */
const DEFAULT_PAGE = { width: 1280, height: 800 };
/** The video frame. 1.5× the page, so a 1.7× zoom still reads sharp from a 2× recording. */
const CANVAS = { width: 1920, height: 1200 };
const MUSIC_LEVEL = 0.12;
const MUSIC_UNDER_VOICE = 0.5;

const escapeHtml = (text) =>
  String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const slug = (name) => name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-');
const seconds = (ms) => Number((ms / 1000).toFixed(3));

/**
 * The music's volume envelope: full between lines, lowered while someone speaks.
 *
 * @param steps - The clip's steps; those with narration lower the music.
 * @param durations - Seconds of narration per step id.
 * @param total - The clip's length in seconds.
 * @returns A HyperFrames automation document for the music's volume lane.
 */
function musicEnvelope(steps, durations, total) {
  const points = [{ t: 0, v: 1 }];
  for (const step of steps) {
    if (!step.audio) continue;
    const from = Math.max(0, seconds(step.startMs) - 0.25);
    const until = Math.min(total, seconds(step.startMs) + (durations[step.id] ?? 0) + 0.15);
    points.push({ t: from, v: 1 }, { t: from + 0.3, v: MUSIC_UNDER_VOICE }, { t: until, v: MUSIC_UNDER_VOICE }, { t: Math.min(total, until + 0.5), v: 1 });
  }
  points.sort((a, b) => a.t - b.t);
  return { version: 1, lanes: [{ target: 'volume', points }] };
}

/**
 * Writes one clip's HyperFrames project.
 *
 * @param clip - The clip's name.
 * @returns The project directory.
 */
function buildClip(clip) {
  const source = path.join(PUBLIC, clip);
  const timeline = JSON.parse(readFileSync(path.join(source, 'timeline.json'), 'utf8'));
  const PAGE = timeline.page ?? DEFAULT_PAGE;
  const audioDurations = JSON.parse(readFileSync(path.join(BUILD, 'audio', 'durations.json'), 'utf8'))[clip] ?? {};
  const total = seconds(timeline.durationMs);
  const out = path.join(HF, clip);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(path.join(out, 'assets', 'fonts'), { recursive: true });

  for (const actor of timeline.actors) cpSync(path.join(source, actor.video), path.join(out, 'assets', actor.video));
  for (const font of ['literata-latin-wght-normal.woff2']) cpSync(path.join(FONTS, font), path.join(out, 'assets', 'fonts', font));
  const music = process.env.MUSIC_FILE ?? path.join(BUILD, 'music.mp3');
  cpSync(music, path.join(out, 'assets', 'music.mp3'));
  for (const step of timeline.steps) {
    if (step.audio) cpSync(path.join(BUILD, step.audio), path.join(out, 'assets', step.audio));
  }

  const windows = timeline.actors.map((actor) => {
    const id = slug(actor.name);
    const clicks = timeline.pointers.find((track) => track.actor === actor.name)?.clicks ?? [];
    return `
      <div class="win" id="win-${id}">
        <div class="glass" id="glass-${id}">
          <div class="stage" id="stage-${id}">
            <video id="video-${id}" class="clip" muted playsinline data-start="0" data-duration="${total}"
              data-media-start="${seconds(actor.trimMs)}" data-track-index="0" src="assets/${escapeHtml(actor.video)}"></video>
            ${clicks.map((_, index) => `<div class="ripple" id="ripple-${id}-${index}"></div>`).join('')}
            <svg class="pointer" id="pointer-${id}" width="26" height="26" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 2 L4 19 L8.5 14.8 L11.6 21.5 L14.3 20.3 L11.3 13.8 L17.5 13.8 Z" />
            </svg>
          </div>
        </div>
        <p class="name" id="name-${id}">${escapeHtml(actor.name)}</p>
      </div>`;
  });

  const captions = timeline.steps
    .filter((step) => step.caption)
    .map(
      (step) => `
      <p class="caption clip" id="caption-${step.id}" data-start="${seconds(step.startMs)}"
        data-duration="${seconds(step.endMs - step.startMs)}" data-track-index="1">${escapeHtml(step.caption)}</p>`,
    );

  const voices = timeline.steps
    .filter((step) => step.audio)
    .map(
      (step) => `
      <audio id="voice-${step.id}" class="clip" data-start="${seconds(step.startMs)}"
        data-duration="${audioDurations[step.id] ?? seconds(step.endMs - step.startMs)}" data-track-index="2" data-volume="1" src="assets/${escapeHtml(step.audio)}"></audio>`,
    );

  const envelope = JSON.stringify(musicEnvelope(timeline.steps, audioDurations, total));
  const data = JSON.stringify({ page: PAGE, canvas: CANVAS, timeline }).replaceAll('<', '\\u003c');

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=${CANVAS.width}, height=${CANVAS.height}">
<title>${escapeHtml(timeline.title)}</title>
<style>
@font-face { font-family: 'Literata'; src: url('assets/fonts/literata-latin-wght-normal.woff2') format('woff2'); font-weight: 200 900; }
:root { --paper: #e9eff0; --ink: #18262b; --muted: #5b6b71; --teal: #136f7b; --glow: #6cc6d1; }
* { margin: 0; padding: 0; box-sizing: border-box; }
html, body { width: ${CANVAS.width}px; height: ${CANVAS.height}px; overflow: hidden; background: var(--paper); }
#root { position: absolute; inset: 0; font-family: 'Literata', serif; }
#frame { position: absolute; inset: 0; }
.win { position: absolute; left: 0; top: 0; }
.glass { position: absolute; inset: 0; overflow: hidden; background: #fff; }
.stage { position: absolute; left: 0; top: 0; width: ${PAGE.width}px; height: ${PAGE.height}px; transform-origin: 0 0; }
.stage video { position: absolute; left: 0; top: 0; width: ${PAGE.width}px; height: ${PAGE.height}px; }
.pointer { position: absolute; left: 0; top: 0; overflow: visible; filter: drop-shadow(0 2px 3px rgb(0 0 0 / 40%)); }
.pointer path { fill: #fff; stroke: #111; stroke-width: 1.4; stroke-linejoin: round; }
.ripple { position: absolute; left: 0; top: 0; width: 44px; height: 44px; border-radius: 50%; border: 3px solid var(--teal); opacity: 0; }
.name { position: absolute; left: 0; right: 0; bottom: -54px; text-align: center; font-size: 30px; font-weight: 600; color: var(--ink); opacity: 0; }
.caption { position: absolute; left: 50%; bottom: 40px; transform: translateX(-50%); white-space: nowrap; background: rgb(24 38 43 / 92%); color: #fff; font-size: 38px; font-weight: 600; line-height: 1.3;
  padding: 14px 30px 16px; border-radius: 8px; border-left: 7px solid var(--glow); opacity: 0; }
</style>
</head>
<body>
<div id="root" data-composition-id="main" data-no-timeline data-start="0" data-duration="${total}" data-width="${CANVAS.width}" data-height="${CANVAS.height}">
  <div id="frame">${windows.join('')}
  </div>${captions.join('')}${voices.join('')}
  <audio id="music" class="clip" data-start="0" data-duration="${total}" data-track-index="3" data-volume="${MUSIC_LEVEL}"
    data-fade-in="1" data-fade-out="1.5" data-automation='${envelope}' src="assets/music.mp3"></audio>
</div>
<script type="application/json" id="clip-data">${data}</script>
<script>
${readFileSync(path.join(HERE, 'scene.js'), 'utf8')}
</script>
</body>
</html>
`;
  writeFileSync(path.join(out, 'index.html'), html);
  return out;
}

const wanted = process.argv.slice(2);
const clips = (wanted.length > 0 ? wanted : CLIPS).filter((clip) => existsSync(path.join(PUBLIC, clip, 'timeline.json')));
if (clips.length === 0) throw new Error('Nothing to build: no timeline.json under build/public/<clip>/.');
for (const clip of clips) console.log(`${clip}: ${buildClip(clip)}`);
