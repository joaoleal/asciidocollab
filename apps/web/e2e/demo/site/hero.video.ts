import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { CAST, backstage, prepareCast, sessionOf, stageProject } from './cast';
import { Clip, type Layout } from './recorder';
import { caretAfter, dressPreview, lineWith, openFile } from './stage';

const FILE = '03-from-source-to-page.adoc';

/** Two of these windows fill the frame side by side, at their real size. */
const WINDOW = { width: 924, height: 1000 };

/** Opens the chapter with its diagram in view, the file tree put away and the preview beside the text. */
async function openAtDiagram(page: Page): Promise<void> {
  await openFile(page, FILE, 'From source to page');
  await dressPreview(page);
  await page.getByRole('button', { name: 'collapse sidebar' }).click();
  await page.locator('.cm-scroller').first().evaluate((element) => { element.scrollTop = 150; });
  await page.waitForTimeout(2500);
}

test('hero', async ({ browser }) => {
  test.setTimeout(400_000);
  await prepareCast(browser);
  const owner = await backstage(browser, CAST.anaRita);
  const projectId = await stageProject(owner, [{ person: CAST.peter, role: 'editor' }]);
  await owner.context().close();
  const url = `/dashboard/projects/${projectId}`;

  const clip = new Clip('hero', WINDOW);
  const ana = await clip.addActor(browser, 'Ana Rita', sessionOf(CAST.anaRita), url);
  const peter = await clip.addActor(browser, 'Peter', sessionOf(CAST.peter), url);
  await Promise.all([openAtDiagram(ana.page), openAtDiagram(peter.page)]);
  await expect(lineWith(ana.page, 'C --> H[Web page]')).toBeVisible();

  const both: Layout = { kind: 'split', actors: ['Ana Rita', 'Peter'] };
  await clip.start();
  await clip.step('s1', both, async () => {
    // Peter's caret is in the diagram before the text above it moves.
    await Promise.all([caretAfter(peter, 'C --> H[Web page]'), ana.page.waitForTimeout(700).then(() => caretAfter(ana, 'and a converter writes the result'))]);
    await Promise.all([
      ana.type(' The diagram shows each stop on the way.'),
      peter.page.waitForTimeout(900).then(async () => {
        await peter.type('\n  ');
        // Set whole: a half-typed edge is a syntax error, which the preview would report.
        await peter.page.keyboard.insertText('C --> B[PDF]');
      }),
    ]);
    const caret = await ana.page.locator('.cm-remoteCaret').first().boundingBox();
    if (!caret) throw new Error("Peter's caret is missing.");
    await ana.glide({ x: caret.x + caret.width / 2, y: caret.y + caret.height / 2 });
    await ana.page.waitForTimeout(3500);
  });
  await clip.finish();
});
