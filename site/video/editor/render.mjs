#!/usr/bin/env node
// Renders finished clips from the recordings in ../build/public/<clip>/.
//
//   pnpm --filter @asciidocollab/site-video render            every clip that has a timeline
//   pnpm --filter @asciidocollab/site-video render writing    one clip
//
// Before rendering it stages the narration (../build/audio) and the music (MUSIC_FILE, default
// ../build/music.mp3) into the public folder. Each clip comes out as ../build/out/<clip>.mp4 plus a
// poster, <clip>.jpg, taken from the middle of its second step.

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BUILD = path.resolve(HERE, "../build");
const PUBLIC = path.join(BUILD, "public");
const OUT = path.join(BUILD, "out");
const CLIPS = ["hero", "writing", "collaboration", "review", "pdf", "git"];

const music = process.env.MUSIC_FILE ?? path.join(BUILD, "music.mp3");
if (!existsSync(music)) throw new Error(`No music at ${music}; set MUSIC_FILE.`);
mkdirSync(PUBLIC, { recursive: true });
mkdirSync(OUT, { recursive: true });
cpSync(music, path.join(PUBLIC, "music.mp3"));
if (existsSync(path.join(BUILD, "audio"))) cpSync(path.join(BUILD, "audio"), path.join(PUBLIC, "audio"), { recursive: true });

const wanted = process.argv.slice(2);
const clips = (wanted.length > 0 ? wanted : CLIPS).filter((clip) => existsSync(path.join(PUBLIC, clip, "timeline.json")));
if (clips.length === 0) throw new Error("Nothing to render: no timeline.json under build/public/<clip>/.");

const remotion = (...args) => execFileSync("npx", ["remotion", ...args], { cwd: HERE, stdio: "inherit" });
for (const clip of clips) {
  const timeline = JSON.parse(readFileSync(path.join(PUBLIC, clip, "timeline.json"), "utf8"));
  remotion("render", clip, path.join(OUT, `${clip}.mp4`), "--codec=h264", "--crf=20");
  const posterStep = timeline.steps[1] ?? timeline.steps[0];
  const posterFrame = posterStep ? Math.round(((posterStep.startMs + posterStep.endMs) / 2 / 1000) * 30) : 30;
  remotion("still", clip, path.join(OUT, `${clip}.jpg`), `--frame=${posterFrame}`, "--image-format=jpeg");
  console.log(`${clip}: ${path.join(OUT, `${clip}.mp4`)}`);
}
