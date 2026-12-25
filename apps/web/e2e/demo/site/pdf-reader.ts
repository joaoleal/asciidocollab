import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { VIDEO_ROOT } from './recorder';

/**
 * The recording browser has no PDF viewer, so an exported PDF is shown in this plain one: its pages in
 * a column, with thumbnails on the left. The pages are the exported file's own, drawn by poppler.
 *
 * @param pdf - Path of the exported PDF.
 * @param title - What the window's bar says.
 * @returns The address of the page that shows it.
 */
export function readerFor(pdf: string, title: string): string {
  const directory = path.join(VIDEO_ROOT, 'build/reader');
  rmSync(directory, { recursive: true, force: true });
  mkdirSync(directory, { recursive: true });
  execFileSync('pdftoppm', ['-r', '170', '-jpeg', '-jpegopt', 'quality=92', pdf, path.join(directory, 'page')]);
  const pages = readdirSync(directory).filter((file) => file.endsWith('.jpg')).toSorted();
  const thumbnails = pages.map((file, index) => `<a href="#p${index + 1}" aria-label="Page ${index + 1}"><img src="${file}" alt=""><span>${index + 1}</span></a>`);
  const sheets = pages.map((file, index) => `<img class="sheet" id="p${index + 1}" src="${file}" alt="Page ${index + 1}">`);
  const page = path.join(directory, 'index.html');
  writeFileSync(page, `<!doctype html><html lang="en"><meta charset="utf-8"><title>${title}</title><style>
*{margin:0;box-sizing:border-box}
body{font:14px/1.4 system-ui,sans-serif;background:#4a5458;color:#eef3f4;height:100vh;display:grid;grid-template:48px 1fr/190px 1fr;overflow:hidden}
header{grid-column:1/3;background:#2b3539;display:flex;align-items:center;justify-content:center;font-weight:600}
nav{overflow:auto;background:#374246;padding:16px 0;display:flex;flex-direction:column;gap:14px;align-items:center;scrollbar-width:none}
nav a{color:inherit;text-decoration:none;text-align:center;display:block}
nav img{width:104px;display:block;margin-bottom:4px}
main{overflow:auto;scroll-behavior:smooth;padding:20px 0}
.sheet{display:block;width:760px;margin:0 auto 20px;scroll-margin-top:20px;box-shadow:0 3px 14px #0006}
</style><header>${title}</header><nav>${thumbnails.join('')}</nav><main>${sheets.join('')}</main></html>`);
  return pathToFileURL(page).href;
}
