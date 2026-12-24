import { expect, test } from '@playwright/test';
import { ensureCommentsPanelOpen } from '../../helpers/review';
import { ASSISTANT, REWORDINGS, allowAssistantsOnServer, allowSuggestions, assistantAsking, showPublicAddress, type Assistant } from './assistant';
import { CAST, PROJECT_NAME, backstage, fileIdOf, prepareCast, sessionOf, stageProject } from './cast';
import { Clip, type Layout } from './recorder';
import { commentsArea, dressPreview, openFile } from './stage';

const CHAPTER = '02-first-document.adoc';

test('assistants', async ({ browser }) => {
  test.setTimeout(400_000);
  await allowAssistantsOnServer(browser);
  await prepareCast(browser);
  const owner = await backstage(browser, CAST.anaRita);
  const projectId = await stageProject(owner, []);
  await allowSuggestions(owner, projectId);
  const fileId = await fileIdOf(owner, projectId, CHAPTER);
  await owner.context().close();
  const asking = await assistantAsking();

  const clip = new Clip('assistants');
  const ana = await clip.addActor(browser, 'Ana Rita', sessionOf(CAST.anaRita), '/dashboard');
  const { page } = ana;
  await ana.context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await showPublicAddress(page);
  await page.goto('/dashboard/account/agents/connect');
  const programs = page.getByRole('list', { name: 'Programs' });
  await expect(programs).toBeVisible();
  await page.waitForTimeout(1500);

  const only: Layout = { kind: 'single', actor: 'Ana Rita' };
  await clip.start();

  await clip.step('s1', only, async () => {
    await page.waitForTimeout(500);
    await ana.click(programs.getByRole('button', { name: ASSISTANT.name }));
    await page.waitForTimeout(500);
    await ana.click(page.getByRole('button', { name: 'Copy command' }).first());
    await page.waitForTimeout(900);
  });
  await clip.cut(async () => {
    await page.goto(asking.consentUrl);
    await expect(page.getByLabel(PROJECT_NAME, { exact: true })).toBeVisible();
    await page.waitForTimeout(800);
  });

  await clip.step('s2', only, async () => {
    await page.waitForTimeout(900);
    await ana.click(page.getByLabel(PROJECT_NAME, { exact: true }));
    await ana.click(page.getByLabel('See git history'));
    await page.waitForTimeout(700);
    // The click itself leads to the program's own page, so it is made in the cut.
    await ana.showClick(page.getByRole('button', { name: 'Allow', exact: true }));
  });
  let connected: Assistant | undefined;
  await clip.cut(async () => {
    await page.getByRole('button', { name: 'Allow', exact: true }).click();
    connected = await asking.connect(page);
    await asking.close();
    await page.goto(`/dashboard/projects/${projectId}`);
    await openFile(page, CHAPTER, 'Your first document');
    await ensureCommentsPanelOpen(page);
    await page.getByRole('button', { name: 'collapse sidebar' }).click();
    await dressPreview(page);
    await page.locator('.cm-scroller').first().evaluate((element) => { element.scrollTop = 1220; });
    await page.waitForTimeout(3000);
  });
  if (!connected) throw new Error('The assistant did not connect.');
  const assistant = connected;

  await clip.step('s3', only, async () => {
    await page.waitForTimeout(1200);
    await assistant.suggest(projectId, fileId, REWORDINGS);
    const cards = page.getByTestId('comment-rail').getByTestId('suggestion-card');
    await expect(cards).toHaveCount(REWORDINGS.length);
    // Time to read them in the text before the zoom on the cards takes it off screen.
    await page.waitForTimeout(3200);
    await ana.focusOn(await commentsArea(page), () => page.waitForTimeout(1800));
  });

  await clip.step('s4', only, async () => {
    const cards = page.getByTestId('comment-rail').getByTestId('suggestion-card');
    await ana.click(cards.first().getByTestId('suggestion-accept'));
    await expect(cards).toHaveCount(1);
    await page.waitForTimeout(900);
    await ana.click(cards.first().getByTestId('suggestion-reject-why'));
    await ana.click(page.getByLabel('Reason for the agent'));
    await ana.type('I want to keep this one.');
    await ana.click(cards.first().locator('form').getByRole('button').first());
    await expect(cards).toHaveCount(0);
    await page.waitForTimeout(1200);
  });
  const agent = page.getByRole('listitem', { name: ASSISTANT.name }).first();
  await clip.cut(async () => {
    await page.goto('/dashboard/account?section=agents');
    await expect(agent).toBeVisible();
    await page.waitForTimeout(800);
  });

  await clip.step('s5', only, async () => {
    await page.waitForTimeout(500);
    await ana.click(agent.getByRole('button', { expanded: false }).first());
    await page.waitForTimeout(1400);
    await ana.click(agent.getByRole('button', { name: 'Pause' }));
    await expect(agent.getByRole('button', { name: 'Resume' })).toBeVisible();
    await page.waitForTimeout(1500);
    const revoke = agent.getByRole('button', { name: 'Revoke' });
    const box = await revoke.boundingBox();
    if (!box) throw new Error('The assistant has no Revoke button on screen.');
    // Zoomed in, the row of buttons is above the caption. On the button, the pointer would open a tooltip behind it.
    await ana.focusOn({ x: box.x - 250, y: box.y - 150, width: 500, height: 300 }, async () => {
      await ana.glide({ x: box.x + box.width + 10, y: box.y + box.height / 2 });
      await page.waitForTimeout(1200);
    });
  });
  await clip.finish();
});
