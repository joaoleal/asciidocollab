import { test, expect, type Page } from '@playwright/test';
import { ensureTestUser } from './helpers/test-user';
import { signIn, createProject, cleanupProject, createTestFile } from './helpers/test-project';
import { resetEditorPreferences, setEditorPreferences } from './helpers/editor-preferences';
import { showPreview } from './helpers/editor';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

// Headless Chromium draws no scrollbars unless told to, and here they have to take layout space. The
// option starts another browser, so it can only be set for a whole file: this one.
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } });

/**
 * Write a file's content through the API, so the document exists before the editor opens it.
 *
 * @param page - The signed-in page, for its cookie jar.
 * @param projectId - The project holding the file.
 * @param fileNodeId - The file to write.
 * @param content - The AsciiDoc source.
 */
async function writeFileContent(
  page: Page,
  projectId: string,
  fileNodeId: string,
  content: string,
): Promise<void> {
  const response = await page.request.put(
    `${API_URL}/projects/${projectId}/files/${fileNodeId}/content`,
    { headers: { 'Content-Type': 'text/plain' }, data: content },
  );
  if (!response.ok()) {
    throw new Error(`writeFileContent failed: ${response.status()} ${await response.text()}`);
  }
}

/**
 * Open the project, select the file, wait for the synced document, and expand the preview.
 *
 * @param page - The signed-in page.
 * @param projectId - The project to open.
 * @param fileName - The file to select.
 */
async function openPreview(page: Page, projectId: string, fileName: string): Promise<void> {
  await page.goto(`/dashboard/projects/${projectId}`);
  await expect(page.getByText(/loading\.\.\./i)).not.toBeVisible({ timeout: 10_000 });
  await page.getByTestId(`tree-node-${fileName}`).click();
  // The preview renders the collaboratively-synced document, so wait for the sync before expanding.
  await expect(page.locator('.cm-editor .cm-content')).toContainText('Body text', { timeout: 30_000 });
  await showPreview(page);
  await expect(page.getByTestId('asciidoc-output')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('asciidoc-output')).toContainText('Body text', { timeout: 15_000 });
}

test.describe('the Print preview style beside a scrollbar that takes space', () => {
  test.describe.configure({ timeout: 90_000 });

  let projectId: string;

  test.beforeEach(async ({ page }) => {
    await ensureTestUser();
    await signIn(page);
    await setEditorPreferences(page, { previewStyle: 'print', scrollSyncEnabled: false });
    projectId = await createProject(page, `Print Scrollbar ${Date.now()}`);
  });

  test.afterEach(async ({ page }) => {
    if (projectId) await cleanupProject(page, projectId);
    await resetEditorPreferences(page);
  });

  test('settles at a pane height where the scrollbar decides its own scale', async ({ page }) => {
    // The loop this guards against, in the panel's own terms: the fit scale is measured from the
    // pane's `clientWidth`, and the box that scale produces is `columnHeight × scale` — so where a
    // scrollbar takes layout space, its appearance narrows the pane, which shrinks the scale, which
    // shortens the box, which can take the content back under the pane's height and remove the
    // scrollbar again. Simulated against that arithmetic there is no fixed point over a band of pane
    // heights ≈ `columnHeight × scrollbarWidth / pageWidth` wide — 855..873px for a 1000px column in
    // a 700px pane, one flip per animation frame. `scrollbar-gutter: stable` on the pane is what
    // takes `clientWidth` out of the loop, and only a browser can say whether it worked: jsdom lays
    // nothing out and has no scrollbars at all, so the jest suite can assert no more than that the
    // pane asks for the gutter.
    //
    // A SHORT document, because the band sits where the whole scaled document is about as tall as the
    // pane. A long one is several pane-heights tall at any fit scale, so its scrollbar is
    // never in question and the test would pass without exercising anything.
    const shortFileId = await createTestFile(page, projectId, null, 'short.adoc');
    await writeFileContent(
      page,
      projectId,
      shortFileId,
      '= Short\n\nBody text, and not much of it.\n',
    );
    await page.setViewportSize({ width: 1200, height: 900 });
    await openPreview(page, projectId, 'short.adoc');
    await expect(page.getByTestId('print-page-viewport')).toBeVisible();

    const pane = page.getByTestId('preview-scroll-container');
    const geometry = await pane.evaluate((element: HTMLElement) => {
      const box = document.querySelector<HTMLElement>('[data-testid="print-page-viewport"]');
      if (box === null) throw new Error('the page frame is not on screen');
      const inset = Number.parseFloat(getComputedStyle(element).paddingTop) * 2;
      return {
        // What the gutter reserves. Zero would mean scrollbars drawn OVER the content, and then
        // `clientWidth` never depends on one and there is no loop to break.
        gutter: element.offsetWidth - element.clientWidth,
        chrome: window.innerHeight - element.clientHeight,
        boxHeight: box.getBoundingClientRect().height,
        inset,
      };
    });
    expect(geometry.gutter, 'the scrollbar takes layout space').toBeGreaterThan(0);

    // The window height that puts the scaled page exactly at the pane's own height — the boundary the
    // scrollbar's appearance turns on — and a sweep across the band around it, because the band is a
    // few pixels wide and landing in it by arithmetic alone would be optimistic.
    const boundary = Math.round(geometry.chrome + geometry.boxHeight + geometry.inset);
    for (const offset of [-8, -4, 0, 4, 8]) {
      await page.setViewportSize({ width: 1200, height: boundary + offset });
      // Sampled once per animation frame: an oscillation is one flip per frame, so a state read once
      // would report whichever half of it happened to be current. The first samples are allowed to
      // move — a resize really does change the layout — and it is the tail that must stand still.
      const samples = await pane.evaluate(async (element: HTMLElement) => {
        const box = document.querySelector<HTMLElement>('[data-testid="print-page-viewport"]');
        if (box === null) throw new Error('the page frame is not on screen');
        const readings: string[] = [];
        for (let frame = 0; frame < 40; frame += 1) {
          await new Promise<number>((resolve) => requestAnimationFrame(resolve));
          readings.push(
            `${element.clientWidth}x${Math.round(box.getBoundingClientRect().height)}`,
          );
        }
        return readings;
      });
      const settled = new Set(samples.slice(-20));
      expect(
        [...settled],
        `the pane never settled at a window height of ${boundary + offset}`,
      ).toHaveLength(1);
    }
  });
});
