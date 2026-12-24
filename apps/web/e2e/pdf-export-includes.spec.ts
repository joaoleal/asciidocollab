import { existsSync, mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { ensureTestUser } from './helpers/test-user';
import { signIn, createProject, cleanupProject } from './helpers/test-project';
import { createAdocFile, openProject, setMainFile } from './helpers/editor';
import { requirePrerequisite } from './helpers/prerequisites';

// An export taken while the document's included files are still on their way must wait for them: a
// render without one prints "Unresolved directive" where it should be, and the export still succeeds,
// so nothing tells the author their PDF has a hole in it. And an included file that cannot be read at
// all must stop the export with a notice that names it.

const ENGINE_WASM_PATH = path.join(process.cwd(), 'public', 'vendor', 'asciidoctor-pdf', 'asciidoctor-pdf.wasm');
const enginePresent = existsSync(ENGINE_WASM_PATH);
const ENGINE_MISSING =
  'Asciidoctor-PDF wasm engine is not vendored; build it (pnpm --filter @asciidocollab/asciidoc-pdf build:wasm) to run the export checks.';

const MAIN = ['= Included Export', '', 'Opening words.', '', 'include::chapter.adoc[]', ''].join('\n');
const CHAPTER = ['== The Chapter', '', 'Words only the chapter holds.', ''].join('\n');

/**
 * Creates a project whose main file includes one chapter.
 *
 * @param page - A signed-in page.
 * @returns The project id and the chapter's file id.
 */
async function projectWithChapter(page: Page): Promise<{ projectId: string; chapterId: string }> {
  const projectId = await createProject(page, `Include Export ${Date.now()}`);
  const mainId = await createAdocFile(page, projectId, 'main.adoc', MAIN);
  const chapterId = await createAdocFile(page, projectId, 'chapter.adoc', CHAPTER);
  await setMainFile(page, projectId, mainId);
  return { projectId, chapterId };
}

test.describe('PDF export of a document with includes', () => {
  // A cold wasm export is the binding constraint; see pdf-image-embed.spec.ts for the budget.
  test.describe.configure({ timeout: 300_000 });
  test.beforeAll(async () => {
    await ensureTestUser();
  });

  test('waits for an included file still loading, so the chapter is in the PDF', async ({ page }) => {
    requirePrerequisite(enginePresent, ENGINE_MISSING);
    await signIn(page);
    const { projectId, chapterId } = await projectWithChapter(page);
    try {
      // The chapter takes its time to arrive, as on a slow connection; the main file does not.
      await page.route(`**/files/${chapterId}/content*`, async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 4000));
        await route.continue();
      });
      await openProject(page, projectId);
      const exportButton = page.getByRole('button', { name: /export to pdf/i });
      await expect(exportButton).toBeEnabled({ timeout: 30_000 });

      const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: 240_000 }),
        exportButton.click(),
      ]);
      const pdfPath = path.join(mkdtempSync(path.join(tmpdir(), 'pdf-export-includes-')), 'export.pdf');
      await download.saveAs(pdfPath);
      const pdfText = execFileSync('pdftotext', [pdfPath, '-'], { encoding: 'utf8' });

      expect(pdfText).toContain('Words only the chapter holds.');
      expect(pdfText).not.toContain('Unresolved directive');
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await cleanupProject(page, projectId);
    }
  });

  test('exports nothing and names an included file that cannot be read', async ({ page }) => {
    await signIn(page);
    const { projectId, chapterId } = await projectWithChapter(page);
    try {
      await page.route(`**/files/${chapterId}/content*`, (route) =>
        route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"code":"INTERNAL_ERROR"}}' }),
      );
      let downloads = 0;
      page.on('download', () => {
        downloads += 1;
      });
      await openProject(page, projectId);
      const exportButton = page.getByRole('button', { name: /export to pdf/i });
      await expect(exportButton).toBeEnabled({ timeout: 30_000 });
      await exportButton.click();

      const notice = page.getByRole('alert').filter({ hasText: 'Export to PDF failed' });
      await expect(notice).toContainText('chapter.adoc', { timeout: 30_000 });
      expect(downloads).toBe(0);
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await cleanupProject(page, projectId);
    }
  });
});
