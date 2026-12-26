import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { CAST, backstage, prepareCast, sessionOf, stageProject } from './cast';
import { Clip, type Layout } from './recorder';
import { dressPreview, edgeOf, lineWith, nudgePreview, openFile } from './stage';

const FILE = '03-from-source-to-page.adoc';

/** Two of these windows fill the frame side by side, at their real size. */
const WINDOW = { width: 924, height: 1000 };

/** The sentence Ana Rita writes after. */
const SENTENCE = 'Every chapter starts as a draft.';
/** The line of the diagram Peter writes after. */
const FLOW = 'Draft --> Review';

/**
 * The page of the clip, in place of the chapter's own text: plain text around a diagram anyone can read
 * at a glance, in the middle of the preview, and enough below it to scroll a little.
 */
const PAGE = `== Writing together

Several people write this guide, each from their own desk.

=== From draft to page

${SENTENCE}

[mermaid]
....
graph TD
  ${FLOW}
....

=== After that

Readers see the new page the same day.
They can read it on the web, or print it as a book.

=== When something changes

Nobody has to wait for a turn.
Open the page, fix the sentence, and carry on.

* Small fixes go out at once.
* New chapters are read by two people.
* Pictures and tables are checked on paper too.

=== Who to ask

Every chapter has an owner, and their name is on its first page.
`;

/** What Peter types in the diagram, one after the other: a third box, then a colour for two of them. */
const CHANGES = [' --> Publish', '\n  style Review fill:gold', '\n  style Publish fill:lightgreen'];

/** Opens the chapter with the file tree put away. */
async function open(page: Page): Promise<void> {
  await openFile(page, FILE, 'From source to page');
  await dressPreview(page);
  // Each person scrolls their preview by themselves: following the caret would undo that, and put the
  // paragraph or diagram being edited at the top edge, where a change is easy to miss.
  await page.getByRole('button', { name: 'disable scroll sync' }).click();
  await page.getByRole('button', { name: 'collapse sidebar' }).click();
}

/** Puts the caret at the end of a line, off camera. */
async function placeCaret(page: Page, text: string): Promise<void> {
  const end = await edgeOf(lineWith(page, text), 'end');
  await page.mouse.click(end.x, end.y);
  await page.keyboard.press('End');
}

/** Puts the preview at a height, off camera. */
async function scrollPreviewTo(page: Page, top: number): Promise<void> {
  await page.getByTestId('preview-scroll-container').evaluate((element, height) => { element.scrollTop = height; }, top);
}

/** Counts the preview's refreshes, and the diagrams it could not draw, from now on. */
async function watchPreview(page: Page): Promise<void> {
  await page.getByTestId('preview-scroll-container').evaluate((element) => {
    element.dataset.refreshes = '0';
    new MutationObserver(() => {
      element.dataset.refreshes = String(Number(element.dataset.refreshes) + 1);
      if (element.querySelector('[data-diagram-failed]')) element.dataset.broken = 'true';
    }).observe(element, { subtree: true, childList: true, characterData: true, attributeFilter: ['data-diagram-failed'] });
  });
}

/** Waits until the preview refreshes, or for a moment when nothing is left to refresh. */
async function nextRefresh(page: Page): Promise<void> {
  const preview = page.getByTestId('preview-scroll-container');
  const before = await preview.getAttribute('data-refreshes');
  for (let turn = 0; turn < 15; turn++) {
    if ((await preview.getAttribute('data-refreshes')) !== before) return;
    await page.waitForTimeout(20);
  }
}

/**
 * Types a change in the diagram. A half-typed one is a syntax error, and the preview would show the
 * diagram's source instead of the drawing. It refreshes in a pause, or some time after the last
 * refresh, so the change is typed in one go right after one.
 */
async function changeDiagram(page: Page, change: string): Promise<void> {
  await nextRefresh(page);
  for (const character of change) {
    await (character === '\n' ? page.keyboard.press('Enter') : page.keyboard.type(character));
    await page.waitForTimeout(45);
  }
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
  await Promise.all([open(ana.page), open(peter.page)]);
  await ana.page.locator('.cm-content').first().click();
  await ana.page.keyboard.press('Control+a');
  await ana.page.keyboard.insertText(PAGE);
  await expect(lineWith(peter.page, FLOW)).toBeVisible();
  await Promise.all([placeCaret(ana.page, SENTENCE), placeCaret(peter.page, FLOW)]);
  // The preview draws the new page, and the grammar checker reads it.
  await ana.page.waitForTimeout(4000);
  await Promise.all([scrollPreviewTo(ana.page, 0), scrollPreviewTo(peter.page, 130)]);
  await ana.page.waitForTimeout(500);

  await Promise.all([watchPreview(ana.page), watchPreview(peter.page)]);

  const both: Layout = { kind: 'split', actors: ['Ana Rita', 'Peter'] };
  await clip.start();
  await clip.step('s1', both, async () => {
    // Both keep working until the end: the clip loops, and a still stretch looks like a stopped video.
    // Each scrolls their own preview, at another moment than the other: these are two people, not a mirror.
    await Promise.all([
      (async () => {
        await ana.type(' Someone else reads it before it goes out.');
        await nudgePreview(ana, -150);
        await ana.type(' Mistakes are found early, and fixed on the spot.');
      })(),
      (async () => {
        const [box, first, second] = CHANGES;
        await changeDiagram(peter.page, box);
        await peter.page.waitForTimeout(300);
        await nudgePreview(peter, 110);
        await changeDiagram(peter.page, first);
        await peter.page.waitForTimeout(350);
        await changeDiagram(peter.page, second);
        await peter.page.waitForTimeout(200);
        await nudgePreview(peter, -70);
      })(),
    ]);
  });
  for (const { page } of [ana, peter]) {
    await expect(page.getByTestId('preview-scroll-container'), 'the preview caught a half-typed diagram: record again').not.toHaveAttribute('data-broken');
  }
  await clip.finish();
});
