import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { CAST, backstage, prepareCast, sessionOf, stageProject } from './cast';
import { Clip, type Area, type Layout } from './recorder';
import { dressPreview, edgeOf, lineWith, openFile } from './stage';

const FILE = '03-from-source-to-page.adoc';

/** Two of these windows fill the frame side by side, at their real size. */
const WINDOW = { width: 924, height: 1000 };

/** What each window shows of its page: the text and the preview, without the app's header and side rails. */
const VIEW: Area = { x: 44, y: 118, width: 836, height: 882 };

/** Text in the chapter that Ana Rita writes after: the paragraph above the diagram of the model. */
const SENTENCE = 'a section holds blocks, and a block holds text.';
/** The line of that diagram Peter writes after. */
const NODE = 'path [label="Paragraph"];';

/**
 * Opens the chapter with the diagram of the model in the middle of the preview, the file tree put away
 * and the caret at the end of a line. The preview does not follow the caret: it would put the paragraph
 * or the diagram being edited at its top edge, where a change is easy to miss.
 */
async function openAtModel(page: Page, caretLine: string): Promise<void> {
  await openFile(page, FILE, 'From source to page');
  await dressPreview(page);
  await page.getByRole('button', { name: 'disable scroll sync' }).click();
  await page.getByRole('button', { name: 'collapse sidebar' }).click();
  await placeAt(page.locator('.cm-scroller').first(), lineWith(page, SENTENCE), 0.1);
  const end = await edgeOf(lineWith(page, caretLine), 'end');
  await page.mouse.click(end.x, end.y);
  await page.keyboard.press('End');
  // The click brings its line to the top of the preview, and the diagram is drawn when it comes near:
  // both move the page, so it is placed once they are over.
  await page.waitForTimeout(3000);
  const preview = page.getByTestId('preview-scroll-container');
  await placeAt(preview, preview.locator('p').filter({ hasText: SENTENCE }), 0.25);
  await page.waitForTimeout(500);
}

/** Scrolls a pane until `target` starts at `share` of its height. */
async function placeAt(pane: Locator, target: Locator, share: number): Promise<void> {
  // The editor only draws the lines near what it shows, so go down until the line exists.
  for (let turn = 0; turn < 40 && (await target.count()) === 0; turn++) {
    await pane.evaluate((element) => { element.scrollTop += 200; });
    await pane.page().waitForTimeout(50);
  }
  const [frame, box] = [await pane.boundingBox(), await target.boundingBox()];
  if (!frame || !box) throw new Error(`Nothing to scroll to: ${target.toString()}`);
  await pane.evaluate((element, by) => { element.scrollTop += by; }, box.y - frame.y - frame.height * share);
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
  await Promise.all([openAtModel(ana.page, SENTENCE), openAtModel(peter.page, NODE)]);
  await expect(lineWith(ana.page, NODE)).toBeVisible();

  const both: Layout = { kind: 'split', actors: ['Ana Rita', 'Peter'], view: VIEW };
  await clip.start();
  await clip.step('s1', both, async () => {
    await Promise.all([
      ana.type(' Here is a short one, drawn as a tree.'),
      peter.page.waitForTimeout(1800).then(async () => {
        await peter.type('\n');
        // A box where the diagram has room for it, then its own colour: a wider diagram would not fit the pane.
        // Each line is set whole: a half-typed one is a syntax error, which the preview would report.
        await peter.page.keyboard.insertText('path -> Text;');
        await peter.page.waitForTimeout(1500);
        await peter.type('\n');
        await peter.page.keyboard.insertText('Text [fillcolor=gold];');
      }),
    ]);
    const caret = await ana.page.locator('.cm-remoteCaret').first().boundingBox();
    if (!caret) throw new Error("Peter's caret is missing.");
    await ana.glide({ x: caret.x + caret.width / 2, y: caret.y + caret.height / 2 });
    await ana.page.waitForTimeout(3500);
  });
  await clip.finish();
});
