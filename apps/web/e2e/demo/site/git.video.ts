import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { pushChangesTo } from '../teammate';
import { CAST, addMember, backstage, clearProjects, prepareCast, publishSampleProject, remoteFor, sessionOf, settleProject } from './cast';
import { Clip, type Area, type Layout } from './recorder';
import { caretAfter, dressPreview, edgeOf, lineWith, openFile, scrollToLine } from './stage';

const FILE = '05-capacity-planning.adoc';
const MESSAGE = 'Point readers to the checklist';
/** The address typed on screen. The request goes to the repository on this machine instead. */
const SHOWN_URL = 'https://git.example.org/tidewater/guide.git';

/** What Peter adds to the chapter from another computer. */
const PETERS_LINE = { after: 'The method uses a few simple formulas.', text: 'Plan again whenever the workload changes.' };

/** The header's git controls, to zoom on. */
const GIT_BAR: Area = { x: 560, y: 60, width: 700, height: 130 };

/** The open dialog whose heading is `title`. */
function dialogTitled(page: Page, title: string): Locator {
  return page.getByRole('dialog').filter({ has: page.getByText(title, { exact: true }) });
}

test('git', async ({ browser }) => {
  test.setTimeout(400_000);
  await prepareCast(browser);
  const owner = await backstage(browser, CAST.anaRita);
  await clearProjects(owner);
  await owner.context().close();
  const remote = remoteFor(publishSampleProject());
  const authed = new URL(remote.remoteUrl);
  authed.username = 'x-token-auth';
  authed.password = remote.token;

  const clip = new Clip('git');
  const ana = await clip.addActor(browser, 'Ana Rita', sessionOf(CAST.anaRita), '/dashboard');
  const { page } = ana;
  await page.route('**/api/git/**', async (route) => {
    const body = route.request().postData();
    await (body?.includes(SHOWN_URL)
      ? route.continue({ postData: body.replace(SHOWN_URL, remote.remoteUrl).replace('"provider":"gitlab"', `"provider":"${remote.provider}"`) })
      : route.continue());
  });
  await expect(page.getByRole('button', { name: 'Import from Git' })).toBeVisible();

  const only: Layout = { kind: 'single', actor: 'Ana Rita' };
  await clip.start();

  await clip.step('s1', only, async () => {
    await ana.click(page.getByRole('button', { name: 'Import from Git' }));
    const dialog = dialogTitled(page, 'Import a repository');
    await ana.click(dialog.getByRole('combobox', { name: 'Provider', exact: true }));
    await ana.click(page.getByRole('option', { name: 'GitLab', exact: true }));
    await ana.click(dialog.getByLabel('Remote URL'));
    await page.keyboard.insertText(SHOWN_URL);
    await page.waitForTimeout(700);
    await ana.click(dialog.getByLabel('Access token'));
    await page.keyboard.insertText(remote.token);
    await page.waitForTimeout(500);
    await ana.click(dialog.getByRole('button', { name: 'Start import' }));
    await clip.cut(async () => {
      await page.waitForURL(/\/dashboard\/projects\/[^/?#]+/, { timeout: 60_000 });
      await expect(page.getByTestId('tree-node-guide.adoc')).toBeVisible({ timeout: 30_000 });
      const projectId = /projects\/([^/?#]+)/.exec(page.url())?.[1];
      if (!projectId) throw new Error(`No project in ${page.url()}`);
      await settleProject(page, projectId);
      await addMember(page, projectId, CAST.peter, 'editor');
      await page.reload();
      await openFile(page, FILE, 'Capacity planning');
      await dressPreview(page);
      await page.waitForTimeout(2500);
    });
    await page.waitForTimeout(1800);
  });

  await clip.step('s2', only, async () => {
    await caretAfter(ana, 'They give a starting point');
    await ana.type(' The checklist at the end sums it up.');
    const commit = page.getByRole('button', { name: 'Commit', exact: true });
    await clip.cut(async () => {
      await expect(commit).toBeEnabled({ timeout: 30_000 });
      await page.waitForTimeout(3500);
    });
    await ana.click(commit);
    const dialog = dialogTitled(page, 'Commit changes');
    await expect(dialog.getByText('Nothing to commit.')).toHaveCount(0);
    await ana.click(dialog.getByLabel('Commit message'));
    await ana.type(MESSAGE);
    await ana.click(dialog.getByRole('button', { name: 'Commit', exact: true }));
    await expect(dialog).toBeHidden({ timeout: 15_000 });
    const push = page.getByRole('button', { name: /push available/i });
    await expect(push).toBeVisible({ timeout: 30_000 });
    await ana.focusOn(GIT_BAR, async () => {
      await ana.click(push);
      await expect(push).toHaveCount(0, { timeout: 30_000 });
    });
  });

  const pull = page.getByRole('button', { name: /pull available/i });
  await clip.cut(async () => {
    pushChangesTo(authed.href, 'main', 'Say when to plan again', (files) => {
      const file = `chapters/${FILE}`;
      files.write(file, files.read(file).replace(PETERS_LINE.after, `${PETERS_LINE.after}\n${PETERS_LINE.text}`));
    }, CAST.peter);
    pushChangesTo(authed.href, 'main', 'Start a chapter on monitoring', (files) => {
      files.write('chapters/07-monitoring.adoc', '[[monitoring]]\n== Monitoring\n\nThis chapter shows which figures to watch.\n');
    }, CAST.peter);
    await expect(pull).toBeVisible({ timeout: 90_000 });
    await page.waitForTimeout(800);
  });

  await clip.step('s3', only, async () => {
    await ana.click(pull);
    const dialog = dialogTitled(page, 'Pull from remote');
    await expect(dialog.getByText('Start a chapter on monitoring')).toBeVisible({ timeout: 15_000 });
    await ana.focusOn({ x: 430, y: 280, width: 420, height: 340 }, async () => {
      await ana.moveTo(dialog.getByText('Start a chapter on monitoring'));
    }, 1300);
    await ana.click(dialog.getByRole('button', { name: 'Pull', exact: true }));
    await expect(lineWith(page, PETERS_LINE.text)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('tree-node-07-monitoring.adoc')).toBeVisible({ timeout: 30_000 });
    await ana.glide(await edgeOf(lineWith(page, PETERS_LINE.text), 'end'));
    await page.waitForTimeout(1200);
  });

  await clip.step('s4', only, async () => {
    const undo = page.getByRole('button', { name: 'Undo the last pull' });
    await ana.moveTo(undo);
    await page.waitForTimeout(500);
    await ana.click(undo);
    await expect(lineWith(page, PETERS_LINE.text)).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByTestId('tree-node-07-monitoring.adoc')).toHaveCount(0, { timeout: 30_000 });
    await page.waitForTimeout(1500);
  });

  await clip.step('s5', only, async () => {
    await ana.click(page.getByRole('button', { name: 'Git actions' }));
    await ana.click(page.getByRole('menuitem', { name: 'History', exact: true }));
    const history = dialogTitled(page, 'Commit history');
    await expect(history.getByText(MESSAGE)).toBeVisible({ timeout: 30_000 });
    await ana.focusOn({ x: 440, y: 90, width: 400, height: 340 }, async () => {
      await ana.moveTo(history.getByText(MESSAGE));
    }, 1300);
    await ana.click(history.getByRole('button', { name: 'Close' }).last());
    await expect(history).toBeHidden();
    // The main file has lines by both of them.
    await ana.click(page.getByTestId('tree-node-guide.adoc'));
    await expect(lineWith(page, "= Tidewater Operator's Guide")).toBeVisible();
    await ana.click(page.getByRole('tab', { name: 'Settings' }));
    await ana.click(page.getByRole('button', { name: 'Blame' }));
    await expect(page.locator('.cm-blame-gutter .cm-blame-avatar').first()).toBeVisible({ timeout: 30_000 });
    await scrollToLine(ana, 'include::chapters/04-configuration.adoc');
    await ana.focusOn({ x: 260, y: 230, width: 480, height: 330 }, async () => {
      await ana.moveTo(page.locator('.cm-blame-gutter [aria-label*="by Peter"]').first());
    }, 1800);
  });
  await clip.finish();
});
