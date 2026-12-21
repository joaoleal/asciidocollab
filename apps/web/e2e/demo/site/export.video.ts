import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { CAST, PROJECT_NAME, backstage, prepareCast, sessionOf, stageProject } from './cast';
import { readerFor } from './pdf-reader';
import { Clip, VIDEO_ROOT, type Area, type Layout } from './recorder';
import { dressPreview, lineWith, openFile, scrollToLine, select, selectOn } from './stage';

const CHAPTER = '05-formulas.adoc';
const HEADING = 'Writing formulas';
const NEW_HEADING = 'Formulas in your text';
const THEME = 'guide-theme.yml';

/** Waits until the PDF preview has drawn the current text. */
async function previewSettled(page: Page): Promise<void> {
  const preview = page.getByRole('region', { name: 'PDF preview' });
  await expect(preview.locator('canvas').first()).toBeVisible({ timeout: 90_000 });
  // The render starts a moment after the last keystroke.
  await page.waitForTimeout(2500);
  await expect(preview).not.toHaveAttribute('aria-busy', 'true', { timeout: 90_000 });
  await page.waitForTimeout(800);
}

/** Turns the PDF preview to a page. */
async function turnTo(page: Page, number: number): Promise<void> {
  await page.getByTestId('pdf-page-jump').fill(String(number));
  await page.getByTestId('pdf-page-jump').press('Enter');
  await page.getByTestId('pdf-page-jump').blur();
  await expect(page.getByTestId('pdf-page-current')).toHaveText(String(number));
  await page.waitForTimeout(1200);
}

/** The part of the PDF preview an edit shows up in. */
async function pdfArea(page: Page): Promise<Area> {
  const box = await page.getByRole('region', { name: 'PDF preview' }).boundingBox();
  if (!box) throw new Error('No PDF preview is open.');
  return { x: box.x, y: box.y, width: box.width, height: 330 };
}

test('export', async ({ browser }) => {
  test.setTimeout(400_000);
  await prepareCast(browser);
  const owner = await backstage(browser, CAST.anaRita);
  const projectId = await stageProject(owner, []);
  await owner.context().close();
  const url = `/dashboard/projects/${projectId}`;

  const clip = new Clip('export');
  const ana = await clip.addActor(browser, 'Ana Rita', sessionOf(CAST.anaRita), url);
  const { page } = ana;
  const openChapter = async (heading: string): Promise<void> => {
    await page.goto(url);
    await openFile(page, CHAPTER, heading);
  };
  await openChapter(HEADING);
  await dressPreview(page);
  await page.waitForTimeout(3000);

  const only: Layout = { kind: 'single', actor: 'Ana Rita' };
  await clip.start();

  await clip.step('s1', only, async () => {
    const download = page.waitForEvent('download', { timeout: 120_000 });
    await ana.click(page.getByRole('button', { name: /export to pdf/i }));
    await page.waitForTimeout(700);
    await clip.cut(async () => {
      const pdf = path.join(VIDEO_ROOT, 'build/guide.pdf');
      const exported = await download;
      await exported.saveAs(pdf);
      await page.goto(readerFor(pdf, PROJECT_NAME));
      await page.waitForLoadState('load');
      await page.waitForTimeout(800);
    });
    await page.waitForTimeout(700);
    for (const number of [5, 12, 22]) {
      const thumbnail = page.getByRole('link', { name: `Page ${number}`, exact: true });
      await thumbnail.evaluate((element) => element.scrollIntoView({ block: 'center', behavior: 'smooth' }));
      await page.waitForTimeout(700);
      await ana.click(thumbnail);
      await page.waitForTimeout(900);
    }
    await ana.glide({ x: 760, y: 480 });
    for (let turn = 0; turn < 50; turn++) {
      await page.mouse.wheel(0, 14);
      await page.waitForTimeout(24);
    }
    await page.waitForTimeout(900);
  });
  await clip.cut(async () => {
    await openChapter(HEADING);
    await page.waitForTimeout(2500);
  });

  await clip.step('s2', only, async () => {
    const download = page.waitForEvent('download', { timeout: 120_000 });
    await ana.click(page.getByRole('button', { name: /export to html/i }));
    await page.waitForTimeout(700);
    await clip.cut(async () => {
      const html = path.join(VIDEO_ROOT, 'build/guide.html');
      const exported = await download;
      await exported.saveAs(html);
      await page.goto(pathToFileURL(html).href);
      await page.waitForLoadState('load');
      await page.waitForTimeout(800);
    });
    await page.waitForTimeout(1500);
    await ana.click(page.getByRole('link', { name: /How a document is converted/ }).first());
    await page.waitForTimeout(700);
    await ana.glide({ x: 760, y: 480 });
    for (let turn = 0; turn < 60; turn++) {
      await page.mouse.wheel(0, 14);
      await page.waitForTimeout(24);
    }
    await page.waitForTimeout(900);
  });
  await clip.cut(async () => {
    await openChapter(HEADING);
    await page.getByTestId('preview-mode-pdf').click();
    // The preview stays on the chapter's first page while its title is typed.
    await page.getByRole('button', { name: 'disable scroll sync' }).click();
    await previewSettled(page);
    await turnTo(page, 21);
  });

  await clip.step('s3', only, async () => {
    await select(ana, `== ${HEADING}`, HEADING);
    await page.waitForTimeout(300);
    await ana.type(NEW_HEADING);
    await clip.cut(() => previewSettled(page));
    await ana.focusOn(await pdfArea(page), () => page.waitForTimeout(1500));
  });

  await clip.step('s4', only, async () => {
    await ana.click(page.getByTestId(`tree-node-${THEME}`));
    await clip.cut(async () => {
      await expect(lineWith(page, 'PDF theme for')).toBeVisible({ timeout: 30_000 });
      await previewSettled(page);
      await turnTo(page, 4);
    });
    const family = lineWith(page, 'font-family: IBM Plex Sans');
    await scrollToLine(ana, 'font-family: IBM Plex Sans');
    await selectOn(ana, family, 'IBM Plex Sans');
    // Set whole, as if pasted: the theme is not valid while a value is half typed.
    await page.keyboard.insertText('Noto Serif');
    await page.waitForTimeout(600);
    const colour = page.locator('.cm-line').filter({ hasText: 'font-family: Noto Serif' }).first().locator('xpath=following-sibling::*[1]');
    await selectOn(ana, colour, '0E5A6B');
    await page.keyboard.insertText('8A2F4E');
    await clip.cut(() => previewSettled(page));
    await ana.focusOn(await pdfArea(page), () => page.waitForTimeout(1500));
  });
  await clip.cut(async () => {
    await page.goto(`${url}/settings?section=extensions`);
    const option = page.getByRole('checkbox', { name: /Paragraph numbering/ });
    await option.evaluate((element) => element.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(800);
  });

  await clip.step('s5', only, async () => {
    const option = page.getByRole('checkbox', { name: /Paragraph numbering/ });
    await ana.click(option);
    await expect(option).toBeChecked();
    await ana.click(page.getByRole('button', { name: 'Save extensions' }));
    await page.waitForTimeout(700);
    await clip.cut(async () => {
      await openChapter(NEW_HEADING);
      await page.getByTestId('preview-mode-pdf').click();
      await previewSettled(page);
      // The numbers take room, so the chapter starts one page later.
      await turnTo(page, 22);
    });
    await ana.focusOn(await pdfArea(page), () => page.waitForTimeout(2600));
  });
  await clip.finish();
});
