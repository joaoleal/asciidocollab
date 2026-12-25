import { expect, test } from '@playwright/test';
import { CAST, backstage, prepareCast, sessionOf, stageProject } from './cast';
import { Clip, type Layout } from './recorder';
import { caretAfter, dressPreview, edgeOf, lineWith, nudgePreview, openFile, previewArea, scrollToLine } from './stage';

test('writing', async ({ browser }) => {
  test.setTimeout(400_000);
  await prepareCast(browser);
  const owner = await backstage(browser, CAST.anaRita);
  const projectId = await stageProject(owner, []);
  await owner.context().close();

  const clip = new Clip('writing');
  const ana = await clip.addActor(browser, 'Ana Rita', sessionOf(CAST.anaRita), `/dashboard/projects/${projectId}`);
  const { page } = ana;
  await openFile(page, '02-first-document.adoc', 'Your first document');
  await dressPreview(page);
  await page.waitForTimeout(4000);

  const only: Layout = { kind: 'single', actor: 'Ana Rita' };
  const outline = page.getByRole('navigation', { name: 'Section outline' });
  await clip.start();

  await clip.step('s1', only, async () => {
    await ana.click(page.getByRole('tab', { name: 'Outline' }));
    await ana.moveTo(outline.getByRole('button', { name: 'How a document is converted' }));
    await ana.click(outline.getByRole('button', { name: 'The parts of a formula' }));
    await expect(lineWith(page, 'The parts of a formula')).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(1200);
  });

  await clip.step('s2', only, async () => {
    await caretAfter(ana, 'Each part is typed in the order');
    await ana.type('\n\nimage::form');
    const option = page.locator('.cm-tooltip-autocomplete li').filter({ hasText: 'formula-parts.svg' }).first();
    await expect(option).toBeVisible({ timeout: 10_000 });
    await page.waitForTimeout(500);
    await ana.click(option);
    await page.waitForTimeout(2000);
  });

  await clip.step('s3', only, async () => {
    await ana.click(outline.getByRole('button', { name: 'How a document is converted' }));
    await expect(lineWith(page, 'How a document is converted')).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(900);
    await caretAfter(ana, 'C --> H[Web page]');
    // Pasted whole: a half-typed edge is a syntax error, which the preview would report.
    await ana.type('\n  ');
    await page.keyboard.insertText('C --> B[PDF]');
    await page.waitForTimeout(1200);
    await nudgePreview(ana, 150);
    await ana.focusOn(await previewArea(page), () => page.waitForTimeout(1500));
  });

  await clip.step('s4', only, async () => {
    await ana.click(outline.getByRole('button', { name: 'Inline and block formulas' }));
    await expect(lineWith(page, '=== Inline and block formulas')).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(900);
    await caretAfter(ana, String.raw`t = \frac{w}{v}`);
    await ana.type(' + 0.2 n');
    await page.waitForTimeout(900);
    await nudgePreview(ana, 150);
    await ana.focusOn(await previewArea(page), () => page.waitForTimeout(1500));
  });

  await clip.step('s5', only, async () => {
    await scrollToLine(ana, 'This guide assumes');
    const line = lineWith(page, 'This guide assumes');
    const start = await edgeOf(line, 'end', 'This guide assumes ');
    await ana.clickAt({ x: start.x + 12, y: start.y }, { modifiers: ['Control'] });
    await expect(lineWith(page, ':reading-speed:')).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(700);
    await scrollToLine(ana, ':reading-speed:');
    await ana.focusOn(lineWith(page, ':reading-speed:'), () => page.waitForTimeout(1400));
  });
  await clip.finish();
});
