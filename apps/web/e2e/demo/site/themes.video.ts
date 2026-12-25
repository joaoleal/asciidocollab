import { expect, test } from '@playwright/test';
import { CAST, backstage, prepareCast, sessionOf, stageProject } from './cast';
import { Clip, type Layout } from './recorder';
import { caretAfter, dressPreview, lineWith, openFile, pdfArea, previewSettled, scrollToLine, selectOn, turnTo } from './stage';

const CHAPTER = '05-formulas.adoc';
const HEADING = 'Writing formulas';
const THEME = 'guide-theme.yml';

test('themes', async ({ browser }) => {
  test.setTimeout(400_000);
  await prepareCast(browser);
  const owner = await backstage(browser, CAST.anaRita);
  const projectId = await stageProject(owner, []);
  await owner.context().close();

  const clip = new Clip('themes');
  const ana = await clip.addActor(browser, 'Ana Rita', sessionOf(CAST.anaRita), `/dashboard/projects/${projectId}`);
  const { page } = ana;
  await openFile(page, CHAPTER, HEADING);
  await dressPreview(page);
  await page.waitForTimeout(3000);

  const only: Layout = { kind: 'single', actor: 'Ana Rita' };
  await clip.start();

  await clip.step('s1', only, async () => {
    await page.waitForTimeout(700);
    // Until the theme's fonts are there, the preview says they are missing.
    await ana.showClick(page.getByTestId(`tree-node-${THEME}`));
    await clip.cut(async () => {
      await page.getByTestId(`tree-node-${THEME}`).click();
      await expect(lineWith(page, 'PDF theme for')).toBeVisible();
      await previewSettled(page);
      await turnTo(page, 4);
    });
    await page.waitForTimeout(1500);
  });

  await clip.step('s2', only, async () => {
    await scrollToLine(ana, 'font-family: IBM Plex Sans');
    const colour = lineWith(page, 'font-family: IBM Plex Sans').locator('xpath=following-sibling::*[1]');
    await selectOn(ana, colour, '0E5A6B');
    // Set whole, as if pasted: the theme is not valid while a value is half typed.
    await page.keyboard.insertText('8A2F4E');
    // Off the text, where a resting pointer opens a description of the setting.
    await ana.glide({ x: 900, y: 420 });
    await page.waitForTimeout(400);
    await clip.cut(() => previewSettled(page));
    await ana.focusOn(await pdfArea(page), () => page.waitForTimeout(1500));
  });

  await clip.step('s3', only, async () => {
    // High enough for the list to open above the caption.
    await scrollToLine(ana, 'margin-bottom: 7', 0.4);
    await caretAfter(ana, 'margin-bottom: 7');
    await page.keyboard.press('Enter');
    await ana.glide({ x: 900, y: 300 });
    await page.keyboard.press('Control+Space');
    const options = page.getByRole('option');
    await expect(options.first()).toBeVisible();
    await page.waitForTimeout(900);
    const names = await options.allTextContents();
    const wanted = names.findIndex((name) => name.startsWith('text-align'));
    if (wanted === -1) throw new Error(`The list offers no text-align: ${names.join(', ')}`);
    for (let turn = 0; turn < wanted; turn++) {
      await page.keyboard.press('ArrowDown');
      await page.waitForTimeout(170);
    }
    await page.waitForTimeout(2200);
    await page.keyboard.press('Enter');
    await page.keyboard.insertText(': center');
    await expect(lineWith(page, 'text-align: center')).toBeVisible();
    await page.waitForTimeout(500);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    await clip.cut(() => previewSettled(page));
    await ana.focusOn(await pdfArea(page), () => page.waitForTimeout(1500));
  });

  await clip.step('s4', only, async () => {
    await ana.click(page.getByTestId(`tree-node-${CHAPTER}`));
    await clip.cut(async () => {
      await expect(lineWith(page, HEADING)).toBeVisible();
      await page.getByTestId('preview-mode-pdf').click();
      await previewSettled(page);
      await turnTo(page, 21);
    });
    await page.waitForTimeout(900);
    await ana.focusOn(await pdfArea(page), () => page.waitForTimeout(2600));
  });
  await clip.finish();
});
