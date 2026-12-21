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
  await openFile(page, '02-installation.adoc', 'Installation');
  await dressPreview(page);
  await page.waitForTimeout(4000);

  const only: Layout = { kind: 'single', actor: 'Ana Rita' };
  const outline = page.getByRole('navigation', { name: 'Section outline' });
  await clip.start();

  await clip.step('s1', only, async () => {
    await ana.click(page.getByRole('tab', { name: 'Outline' }));
    await ana.moveTo(outline.getByRole('button', { name: 'How an event moves through the cluster' }));
    await ana.click(outline.getByRole('button', { name: 'Bursts and queue depth' }));
    await expect(lineWith(page, 'Bursts and queue depth')).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(1200);
  });

  await clip.step('s2', only, async () => {
    await caretAfter(ana, 'What the burst costs is delay');
    await ana.type('\n\nimage::back');
    const option = page.locator('.cm-tooltip-autocomplete li').filter({ hasText: 'backpressure.svg' }).first();
    await expect(option).toBeVisible({ timeout: 10_000 });
    await page.waitForTimeout(500);
    await ana.click(option);
    await page.waitForTimeout(2000);
  });

  await clip.step('s3', only, async () => {
    await ana.click(outline.getByRole('button', { name: 'How an event moves through the cluster' }));
    await expect(lineWith(page, 'How an event moves')).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(900);
    await caretAfter(ana, 'W --> S[Sinks]');
    // Pasted whole: a half-typed edge is a syntax error, which the preview would report.
    await ana.type('\n  ');
    await page.keyboard.insertText('S --> D[Database]');
    await page.waitForTimeout(1200);
    await nudgePreview(ana, 150);
    await ana.focusOn(await previewArea(page), () => page.waitForTimeout(1500));
  });

  await clip.step('s4', only, async () => {
    await ana.click(outline.getByRole('button', { name: 'Worker capacity' }));
    await expect(lineWith(page, '=== Worker capacity')).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(900);
    await caretAfter(ana, String.raw`\rho = \frac{\lambda}{C}`);
    await ana.type(String.raw` \le 0.7`);
    await page.waitForTimeout(900);
    await nudgePreview(ana, 150);
    await ana.focusOn(await previewArea(page), () => page.waitForTimeout(1500));
  });

  await clip.step('s5', only, async () => {
    await scrollToLine(ana, 'The default is');
    const line = lineWith(page, 'The default is');
    const start = await edgeOf(line, 'end', 'The default is ');
    await ana.clickAt({ x: start.x + 12, y: start.y }, { modifiers: ['Control'] });
    await expect(lineWith(page, ':retention-days:')).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(700);
    await scrollToLine(ana, ':retention-days:');
    await ana.focusOn(lineWith(page, ':retention-days:'), () => page.waitForTimeout(1400));
  });
  await clip.finish();
});
