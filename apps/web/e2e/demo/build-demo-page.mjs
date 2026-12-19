#!/usr/bin/env node
// Turns the raw demo recordings (`.local/demo/git-sync/raw/<id>.webm` + `<id>.json`, written by the
// `record` fixture in narration.ts) into the review page:
//
//  1. cuts every span the narrator fast-forwarded (long waits on the system), keeping ~1 s of the
//     "⏩ Waiting for …" caption so each cut stays visible, and encodes H.264 MP4;
//  2. writes `.local/demo/git-sync/index.html`: one card per feature with its video, what to look for,
//     what was cut, findings noticed while recording (`findings.json`, optional), and a comment box.
//
//   node apps/web/e2e/demo/build-demo-page.mjs

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const DEMO = path.join(ROOT, '.local/demo/git-sync');
const RAW = path.join(DEMO, 'raw');
const OUT = path.join(DEMO, 'videos');
const MIN_CUT_MS = 2500;
const KEEP_AFTER_START_MS = 1100;
const KEEP_BEFORE_END_MS = 200;

// What each finding kind is called on the page: `review` answers a comment from the last round; `fixed` records a reported problem the video now
// shows resolved; `bug` and `ux` are open.
const FINDING_LABELS = { review: 'Your comment', fixed: 'Fixed', bug: 'Bug', ux: 'UX' };

const escapeHtml = (text) =>
  String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

function keepIntervals(durationMs, skipped) {
  const cuts = skipped
    .filter((span) => span.endMs - span.startMs >= MIN_CUT_MS)
    .map((span) => [span.startMs + KEEP_AFTER_START_MS, span.endMs - KEEP_BEFORE_END_MS])
    .sort((a, b) => a[0] - b[0]);
  const keep = [];
  let cursor = 0;
  for (const [from, to] of cuts) {
    if (from > cursor) keep.push([cursor, from]);
    cursor = Math.max(cursor, to);
  }
  if (cursor < durationMs) keep.push([cursor, durationMs]);
  return { keep, cutMs: cuts.reduce((total, [from, to]) => total + (to - from), 0) };
}

function encode(id, skipped) {
  const input = path.join(RAW, `${id}.webm`);
  const output = path.join(OUT, `${id}.mp4`);
  const durationMs =
    1000 *
    Number(
      execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', input])
        .toString()
        .trim(),
    );
  const { keep, cutMs } = keepIntervals(durationMs, skipped);
  const parts = keep.map(
    ([from, to], index) => `[0:v]trim=start=${from / 1000}:end=${to / 1000},setpts=PTS-STARTPTS[v${index}]`,
  );
  const filter = `${parts.join(';')};${keep.map((_, index) => `[v${index}]`).join('')}concat=n=${keep.length}:v=1:a=0[out]`;
  execFileSync('ffmpeg', [
    '-loglevel', 'error', '-y', '-i', input,
    '-filter_complex', filter, '-map', '[out]',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
    output,
  ]);
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-ss', '2', '-i', output, '-frames:v', '1', '-q:v', '4', path.join(OUT, `${id}.jpg`)]);
  return { finalSeconds: Math.round((durationMs - cutMs) / 1000), cutSeconds: Math.round(cutMs / 1000) };
}

mkdirSync(OUT, { recursive: true });
const findings = existsSync(path.join(DEMO, 'findings.json'))
  ? JSON.parse(readFileSync(path.join(DEMO, 'findings.json'), 'utf8'))
  : [];
const cards = readdirSync(RAW)
  .filter((file) => file.endsWith('.json'))
  .map((file) => JSON.parse(readFileSync(path.join(RAW, file), 'utf8')))
  .filter((card) => existsSync(path.join(RAW, `${card.id}.webm`)))
  .sort((a, b) => a.id.localeCompare(b.id));

const sections = cards.map((card) => {
  const { finalSeconds, cutSeconds } = encode(card.id, card.skipped);
  process.stdout.write(`${card.id}: ${finalSeconds}s (cut ${cutSeconds}s)\n`);
  const cut = card.skipped.filter((span) => span.endMs - span.startMs >= MIN_CUT_MS);
  const mine = findings.filter((finding) => finding.features.includes(card.id));
  return `
  <section class="card" id="${card.id}">
    <header><span class="id">${card.id}</span><h2>${escapeHtml(card.title)}</h2>
      <span class="len">${Math.floor(finalSeconds / 60)}:${String(finalSeconds % 60).padStart(2, '0')}</span></header>
    <p class="summary">${escapeHtml(card.summary)}</p>
    <div class="grid">
      <div class="player">
        <video src="videos/${card.id}.mp4" poster="videos/${card.id}.jpg" controls preload="metadata"></video>
        <div class="speeds">Speed: ${[0.75, 1, 1.25, 1.5].map((rate) => `<button type="button" data-rate="${rate}">${rate}×</button>`).join('')}</div>
        ${cut.length > 0 ? `<p class="cuts">⏩ Cut from the video: ${cut.map((span) => `${escapeHtml(span.label)} (${Math.round((span.endMs - span.startMs) / 1000)} s real time)`).join('; ')}.</p>` : ''}
      </div>
      <div class="notes">
        <h3>Look for</h3><ul>${card.lookFor.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>
        ${mine.length > 0 ? `<h3>Changed since the last round</h3><ul class="findings">${mine.map((finding) => `<li class="${finding.kind}"><b>${FINDING_LABELS[finding.kind] ?? 'UX'}:</b> ${escapeHtml(finding.text)}</li>`).join('')}</ul>` : ''}
        <h3>Your comments</h3>
        <textarea data-feature="${card.id}" placeholder="What should change in ${card.id}?"></textarea>
      </div>
    </div>
  </section>`;
});

const recordedAt = Math.max(...cards.map((card) => Math.round(statSync(path.join(RAW, `${card.id}.webm`)).mtimeMs)));

const allFindings = findings
  .map((finding) => `<li class="${finding.kind}"><b>${finding.features.join(', ')} · ${FINDING_LABELS[finding.kind] ?? 'UX'}</b> — ${escapeHtml(finding.text)}</li>`)
  .join('');

writeFileSync(
  path.join(DEMO, 'index.html'),
  `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Git sync — feature demo</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root { --bg:#f6f7f9; --card:#fff; --ink:#1b1f27; --muted:#5b6474; --line:#e3e6ec; --accent:#0f6f86; --bug:#b42318; --ux:#9a6700; --fixed:#1a7f37; }
  @media (prefers-color-scheme: dark) { :root { --bg:#12151b; --card:#1a1e26; --ink:#e7eaf0; --muted:#9aa3b2; --line:#2a303b; --accent:#5cc3d8; --bug:#ff8a80; --ux:#f2c063; --fixed:#7ee2a8; } }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--ink); font:15px/1.5 system-ui, sans-serif; }
  main { max-width:1280px; margin:0 auto; padding:28px 20px 80px; }
  h1 { margin:0 0 4px; font-size:26px; } .lead { color:var(--muted); margin:0 0 18px; max-width:900px; }
  nav { display:flex; flex-wrap:wrap; gap:6px; margin:0 0 20px; }
  nav a { padding:4px 10px; border:1px solid var(--line); border-radius:999px; color:var(--ink); text-decoration:none; background:var(--card); font-size:13px; }
  .card, .box { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:18px 20px; margin:0 0 22px; }
  .card header { display:flex; align-items:baseline; gap:12px; }
  .card h2 { margin:0; font-size:20px; flex:1; } .id { font:700 14px ui-monospace, monospace; color:var(--accent); }
  .len { color:var(--muted); font-size:13px; } .summary { margin:6px 0 14px; color:var(--muted); }
  .grid { display:grid; grid-template-columns:minmax(0, 1.9fr) minmax(280px, 1fr); gap:18px; }
  @media (max-width: 960px) { .grid { grid-template-columns:1fr; } }
  video { width:100%; border-radius:8px; border:1px solid var(--line); background:#000; }
  .speeds { margin-top:6px; font-size:13px; color:var(--muted); } .speeds button { margin-left:4px; padding:2px 8px; border:1px solid var(--line); background:transparent; color:var(--ink); border-radius:6px; cursor:pointer; }
  .cuts { font-size:13px; color:var(--muted); margin:6px 0 0; }
  h3 { margin:4px 0 6px; font-size:14px; text-transform:uppercase; letter-spacing:.04em; color:var(--muted); }
  ul { margin:0 0 14px; padding-left:20px; } li { margin:2px 0; }
  li.bug b { color:var(--bug); } li.ux b { color:var(--ux); } li.fixed b { color:var(--fixed); } li.review b { color:var(--accent); }
  textarea { width:100%; min-height:110px; padding:8px; border:1px solid var(--line); border-radius:8px; background:transparent; color:var(--ink); font:inherit; }
  #export { min-height:160px; font:13px ui-monospace, monospace; } .row { display:flex; gap:8px; align-items:center; margin:8px 0; }
  .row button { padding:6px 14px; border-radius:8px; border:1px solid var(--accent); background:var(--accent); color:#fff; cursor:pointer; }
</style></head><body><main>
<h1>Git repository sync — feature demo</h1>
<p class="lead">One narrated video per feature, recorded against the running dev stack with the local git remote standing in for GitHub. The yellow ring is the pointer, the bottom bar narrates, and the badge at bottom right names the feature. Long waits are cut and marked. Each card answers your last comments (<b>Your comment</b>), lists other problems fixed since (<b>Fixed</b>) and anything still open (<b>Bug</b>, <b>UX</b>). Write comments in the boxes, then use <b>Collect comments</b> at the bottom and paste the result into the chat, or reply in chat by id, e.g. <code>G05: …</code>.</p>
<nav>${cards.map((card) => `<a href="#${card.id}">${card.id} · ${escapeHtml(card.title)}</a>`).join('')}<a href="#all-findings">Findings</a><a href="#feedback">Collect comments</a></nav>
${sections.join('\n')}
<section class="box" id="all-findings"><h2>Everything changed since the last round</h2><ul class="findings">${allFindings || '<li>None.</li>'}</ul></section>
<section class="box" id="feedback"><h2>Collect comments</h2>
<p class="lead">Gathers every non-empty comment box into one block, ready to paste into the chat.</p>
<div class="row"><button type="button" id="collect">Collect comments</button><span id="status"></span></div>
<textarea id="export" readonly></textarea></section>
</main>
<script>
  // Comments belong to one round of recordings, so a new page does not open with the answered ones.
  const KEY = 'git-sync-demo-comments-${recordedAt}';
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (error) { saved = {}; }
  for (const box of document.querySelectorAll('textarea[data-feature]')) {
    box.value = saved[box.dataset.feature] || '';
    box.addEventListener('input', () => {
      saved[box.dataset.feature] = box.value;
      try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch (error) { /* storage unavailable */ }
    });
  }
  for (const button of document.querySelectorAll('.speeds button')) {
    button.addEventListener('click', () => { button.closest('.player').querySelector('video').playbackRate = Number(button.dataset.rate); });
  }
  document.getElementById('collect').addEventListener('click', async () => {
    const text = [...document.querySelectorAll('textarea[data-feature]')]
      .filter((box) => box.value.trim())
      .map((box) => box.dataset.feature + ': ' + box.value.trim())
      .join('\\n\\n');
    const out = document.getElementById('export');
    out.value = text || '(no comments yet)';
    out.select();
    const status = document.getElementById('status');
    try { await navigator.clipboard.writeText(out.value); status.textContent = 'Copied to the clipboard.'; }
    catch (error) { status.textContent = 'Selected — press Ctrl+C to copy.'; }
  });
</script>
</body></html>
`,
);
process.stdout.write(`wrote ${path.join(DEMO, 'index.html')}\n`);
