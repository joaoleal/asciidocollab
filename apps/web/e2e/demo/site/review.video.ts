import { expect, test } from '@playwright/test';
import { commentOnPassage, ensureCommentsPanelOpen } from '../../helpers/review';
import { CAST, backstage, prepareCast, sessionOf, stageProject } from './cast';
import { Clip, type Layout } from './recorder';
import { caretAfter, comment, commentsArea, dressPreview, lineWith, openFile, select } from './stage';

const SENTENCE = 'Because formulas are stored';
const REMARK = 'This is a long sentence. Can we split it?';
const TASK = 'Please link a list of the symbols here.';

test('review', async ({ browser }) => {
  test.setTimeout(400_000);
  await prepareCast(browser);
  const owner = await backstage(browser, CAST.anaRita);
  const projectId = await stageProject(owner, [{ person: CAST.peter, role: 'editor' }, { person: CAST.wendy, role: 'editor' }]);
  await owner.context().close();
  const url = `/dashboard/projects/${projectId}`;

  // Comments already in the guide when the clip starts: one more here, and one in another chapter.
  const wendyBefore = await backstage(browser, CAST.wendy);
  await wendyBefore.goto(url);
  await openFile(wendyBefore, '05-formulas.adoc', 'Writing formulas');
  await ensureCommentsPanelOpen(wendyBefore);
  await wendyBefore.locator('.cm-scroller').first().evaluate((element) => { element.scrollTop = 1100; });
  await commentOnPassage(wendyBefore, 'LaTeX has commands for hundreds', TASK);
  await expect(wendyBefore.getByTestId('review-thread-card').filter({ hasText: TASK })).toBeVisible();
  const peterBefore = await backstage(browser, CAST.peter);
  await peterBefore.goto(url);
  await openFile(peterBefore, '03-from-source-to-page.adoc', 'From source to page');
  await ensureCommentsPanelOpen(peterBefore);
  await commentOnPassage(peterBefore, 'A converter turns the model', 'Should we name the formats here?');
  await expect(peterBefore.getByTestId('review-thread-card').filter({ hasText: 'name the formats' })).toBeVisible();
  await wendyBefore.context().close();
  await peterBefore.context().close();

  const clip = new Clip('review');
  const wendy = await clip.addActor(browser, 'Wendy', sessionOf(CAST.wendy), url);
  const ana = await clip.addActor(browser, 'Ana Rita', sessionOf(CAST.anaRita), url);
  for (const { page } of [wendy, ana]) {
    await openFile(page, '05-formulas.adoc', 'Writing formulas');
    await ensureCommentsPanelOpen(page);
    await page.getByRole('button', { name: 'collapse sidebar' }).click();
    await dressPreview(page);
    await page.locator('.cm-scroller').first().evaluate((element) => { element.scrollTop = 1150; });
  }
  await wendy.page.waitForTimeout(3000);

  const asWendy: Layout = { kind: 'single', actor: 'Wendy' };
  const asAna: Layout = { kind: 'single', actor: 'Ana Rita' };
  const cardIn = (page: typeof wendy.page, text: string) => page.getByTestId('review-thread-card').filter({ hasText: text });
  await clip.start();

  await clip.step('s1', asWendy, async () => {
    await comment(wendy, SENTENCE, 'Because formulas are stored as text', REMARK);
    await wendy.page.waitForTimeout(600);
  });

  await clip.step('s2', asWendy, async () => {
    await wendy.click(cardIn(wendy.page, REMARK).getByText(REMARK));
    await caretAfter(wendy, 'A long formula is hard to read');
    await wendy.type('\nGive it a line of its own.');
    await wendy.page.waitForTimeout(900);
  });

  await clip.step('s3', asAna, async () => {
    const card = cardIn(ana.page, REMARK);
    await ana.click(card.getByText(REMARK));
    await ana.click(card.getByTestId('review-reply'));
    await ana.type('Good idea, it is two sentences now.');
    await ana.click(card.getByTestId('review-composer-submit'));
    await select(ana, SENTENCE, 'Because f');
    await ana.type('F');
    await select(ana, 'Formulas are stored', ', t');
    await ana.type('. T');
    await ana.page.waitForTimeout(500);
    await ana.click(card.getByTestId('review-resolve'));
    await ana.page.waitForTimeout(1200);
  });

  await clip.step('s4', asWendy, async () => {
    const card = cardIn(wendy.page, TASK);
    await wendy.moveTo(card.getByTestId('task-controls-convert'));
    await wendy.page.waitForTimeout(600);
    await wendy.focusOn(await commentsArea(wendy.page), async () => {
    await wendy.click(card.getByTestId('task-controls-convert'));
    await wendy.click(card.getByTestId('task-controls-assignee'));
    await wendy.click(wendy.page.getByRole('menuitem', { name: 'Peter' }));
    await wendy.page.waitForTimeout(200);
    const due = card.getByTestId('task-controls-due-date');
    await wendy.moveTo(due);
    const date = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString().slice(0, 10);
    await due.fill(date);
    await wendy.page.waitForTimeout(700);
    });
    await wendy.page.waitForTimeout(700);
  });

  await clip.step('s5', asWendy, async () => {
    const { page } = wendy;
    await wendy.click(page.getByRole('radio', { name: 'All comments & tasks' }).or(page.getByRole('tab', { name: 'All comments & tasks' })).or(page.getByRole('button', { name: 'All comments & tasks' })).first());
    await expect(page.getByTestId('task-panel')).toBeVisible({ timeout: 15_000 });
    await wendy.focusOn(await commentsArea(page), () => page.waitForTimeout(1200), 300);
    await wendy.click(page.getByTestId('task-panel-row').filter({ hasText: 'name the formats' }).getByTestId('task-panel-row-open'));
    await expect(lineWith(page, 'A converter turns the model')).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(1800);
  });
  await clip.finish();
});
