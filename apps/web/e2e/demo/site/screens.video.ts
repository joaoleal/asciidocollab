import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from '@playwright/test';
import type { Browser, Locator, Page } from '@playwright/test';
import { clickGitAction, openConflictPanel } from '../../helpers/git';
import { commentOnPassage, ensureCommentsPanelOpen } from '../../helpers/review';
import { pushChangesTo } from '../teammate';
import { CAST, PROJECT_NAME, addMember, backstage, clearProjects, prepareCast, publishSampleProject, remoteFor, settleProject, stageProject, type Person } from './cast';
import { VIDEO_ROOT } from './recorder';
import { around, publish, shot, windowOf } from './screens';
import { dressPreview, edgeOf, lineWith, openFile } from './stage';

const CAPACITY = '05-capacity-planning.adoc';
const ARCHITECTURE = '03-architecture.adoc';

/** The repository address on screen. */
const SHOWN_URL = 'https://git.example.org/tidewater/guide.git';

/** A small table with a row on each line, for the Table tab. */
const TABLE = `|===
|What to watch |Where |How often

|Intake rate |Console, Flows tab |Every day
|Disk used |Console, Hosts tab |Every week
|Worker lag |Metrics dashboard |After a release
|===`;

/** Imports the sample project as Ana Rita, with everyone else in it. */
async function staged(browser: Browser): Promise<string> {
  await prepareCast(browser);
  const owner = await backstage(browser, CAST.anaRita);
  const projectId = await stageProject(owner, [
    { person: CAST.peter, role: 'editor' },
    { person: CAST.wendy, role: 'owner' },
    { person: CAST.joao, role: 'viewer' },
  ]);
  await owner.context().close();
  return `/dashboard/projects/${projectId}`;
}

/** Opens a file in a person's own window, with the preview dressed as in the videos. */
async function open(browser: Browser, person: Person, url: string, file: string, text: string): Promise<Page> {
  const page = await windowOf(browser, person);
  await page.goto(url);
  await openFile(page, file, text);
  await dressPreview(page);
  return page;
}

/** Scrolls the editor until a line sits `below` pixels under the editor's top. */
async function bring(page: Page, text: string, below = 120): Promise<Locator> {
  const line = lineWith(page, text);
  const scroller = page.locator('.cm-editor .cm-scroller').first();
  await scroller.evaluate((element) => { element.scrollTop = 0; });
  await page.waitForTimeout(150);
  for (let turn = 0; turn < 80 && (await line.count()) === 0; turn++) {
    await scroller.evaluate((element) => { element.scrollTop += 200; });
    // The editor draws the lines it scrolled to a moment later, and drops the ones it left.
    await page.waitForTimeout(150);
  }
  await line.evaluate((element, offset) => {
    const box = element.closest('.cm-scroller');
    if (box) box.scrollTop += element.getBoundingClientRect().top - box.getBoundingClientRect().top - offset;
  }, below);
  await page.waitForTimeout(1200);
  return line;
}

/** Clicks after a line's text. */
async function caretAtEnd(page: Page, text: string, below?: number): Promise<void> {
  const point = await edgeOf(await bring(page, text, below), 'end');
  await page.mouse.click(point.x, point.y);
}

/** The open dialog whose heading is `title`. */
function dialogTitled(page: Page, title: string): Locator {
  return page.getByRole('dialog').filter({ has: page.getByText(title, { exact: true }) });
}

/** The comment thread that holds `text`. */
function card(page: Page, text: string): Locator {
  return page.getByTestId('review-thread-card').filter({ hasText: text });
}

test.describe.configure({ mode: 'default' });
test.setTimeout(400_000);

test('writing', async ({ browser }) => {
  const url = await staged(browser);
  const page = await open(browser, CAST.anaRita, url, CAPACITY, 'Capacity planning');
  await caretAtEnd(page, 'The method uses a few simple formulas', 90);
  await page.waitForTimeout(3000);
  await shot(page, 'writing-overview');

  // The Insert tab, with a choice open below it. The editor alone is wide enough for the tools' names.
  await page.getByRole('button', { name: 'collapse preview' }).click();
  await page.getByRole('tab', { name: 'Insert' }).click();
  // Measured before the menu opens, which hides the rest of the page from role queries.
  const tools = await around([page.getByRole('tab', { name: 'Write' }), page.locator('.cm-editor').first()], 0);
  await page.getByRole('button', { name: 'Admonition' }).click();
  await expect(page.getByRole('menuitem', { name: /NOTE/ })).toBeVisible();
  await shot(page, 'writing-toolbar', { ...tools, y: tools.y - 6, height: 330 });
  await page.keyboard.press('Escape');
  await page.getByRole('tab', { name: 'Write' }).click();

  await caretAtEnd(page, 'They give a starting point', 150);
  await page.keyboard.type('\n\nimage::', { delay: 60 });
  await expect(page.locator('.cm-tooltip-autocomplete')).toBeVisible();
  const editor = await around([page.locator('.cm-editor').first()], 0);
  await shot(page, 'writing-completion', { ...editor, height: 400 });
  await page.keyboard.press('Escape');
  for (let key = 0; key < 9; key++) await page.keyboard.press('Backspace');
  await page.keyboard.insertText(`\n\n${TABLE}`);
  const cell = await edgeOf(lineWith(page, '|Disk used'), 'end', 'Hosts tab');
  await page.mouse.click(cell.x, cell.y);
  await page.getByRole('tab', { name: 'Table' }).click();
  await page.mouse.move(5, 5);
  await shot(page, 'writing-table', { ...tools, y: tools.y - 6, height: 480 });
  await page.getByRole('tab', { name: 'Write' }).click();
  await page.getByRole('button', { name: 'expand preview' }).click();

  await openFile(page, ARCHITECTURE, 'Architecture');
  await caretAtEnd(page, '.The path of one event', 60);
  await expect(page.locator('svg').filter({ hasText: /intake/i }).first()).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(2500);
  const style = await page.getByRole('combobox', { name: 'Preview style' }).boundingBox();
  if (!style) throw new Error('No preview is open.');
  await page.mouse.move(style.x, style.y + 260);
  await page.mouse.wheel(0, -110);
  const panes = await around([page.locator('.cm-editor').first(), page.getByRole('combobox', { name: 'Preview style' })], 0);
  await shot(page, 'writing-diagram', { ...panes, width: 1226 - panes.x, height: 470 });

  await page.getByRole('button', { name: /refactor/i }).click();
  const dialog = page.getByRole('dialog', { name: /refactor symbol/i });
  await dialog.getByLabel('Symbol name').fill('capacity-planning');
  await dialog.getByRole('button', { name: /find usages/i }).click();
  await expect(dialog.getByRole('list', { name: /usages/i })).toBeVisible({ timeout: 15_000 });
  await dialog.getByLabel('New name').fill('sizing');
  // The dialog grows with the list and moves back to the middle.
  await page.waitForTimeout(800);
  await shot(page, 'writing-rename', await around([dialog], 0));
});

test('collaboration', async ({ browser }) => {
  const url = await staged(browser);
  const peter = await open(browser, CAST.peter, url, '01-introduction.adoc', 'Introduction');
  const wendy = await open(browser, CAST.wendy, url, '01-introduction.adoc', 'Introduction');
  await open(browser, CAST.joao, url, CAPACITY, 'Capacity planning');
  const ana = await open(browser, CAST.anaRita, url, '01-introduction.adoc', 'Introduction');
  await caretAtEnd(peter, 'There is no external database', 200);
  const start = await edgeOf(await bring(wendy, 'This chapter explains who', 200), 'start');
  const end = await edgeOf(lineWith(wendy, 'This chapter explains who'), 'end');
  await wendy.mouse.move(start.x, start.y);
  await wendy.mouse.down();
  await wendy.mouse.move(end.x, end.y, { steps: 8 });
  await wendy.mouse.up();
  await bring(ana, 'There is no external database', 230);
  await expect(ana.locator('.cm-remoteCaret')).toHaveCount(2, { timeout: 15_000 });
  await ana.locator('.cm-remoteCaret').first().hover();
  await ana.waitForTimeout(1500);
  const text = await around([ana.locator('.cm-editor').first()], 0);
  await shot(ana, 'collaboration-together', { x: 0, y: 120, width: text.x + text.width, height: 560 });

  await ana.goto(`${url}/members`);
  await expect(ana.getByText('João').first()).toBeVisible();
  const members = await around([ana.getByRole('heading', { name: 'Current Members' }), ana.getByRole('heading', { name: 'Manage Members' }), ana.getByRole('button', { name: /Remove/ }).last(), ana.getByRole('heading', { name: 'Invite Member' }), ana.getByPlaceholder('Search by name or email…')], 32);
  await shot(ana, 'collaboration-members', members);
});

test('review', async ({ browser }) => {
  const url = await staged(browser);
  const wendy = await open(browser, CAST.wendy, url, CAPACITY, 'Capacity planning');
  await ensureCommentsPanelOpen(wendy);
  await bring(wendy, 'Our own load tests', 200);
  await commentOnPassage(wendy, 'Our own load tests', 'Can we say which version was tested?');
  await bring(wendy, 'Workers only read from the journal', 200).catch(() => undefined);
  await bring(wendy, 'Lag grows at the first burst', 200);
  await commentOnPassage(wendy, 'Lag grows at the first burst', 'How long is a normal burst?');
  await expect(card(wendy, 'normal burst')).toBeVisible();

  const peter = await open(browser, CAST.peter, url, ARCHITECTURE, 'Architecture');
  await ensureCommentsPanelOpen(peter);
  await commentOnPassage(peter, 'Intake answers a producer', 'Should we say how many hosts?');
  await expect(card(peter, 'how many hosts')).toBeVisible();
  await peter.context().close();

  const ana = await open(browser, CAST.anaRita, url, CAPACITY, 'Capacity planning');
  await ensureCommentsPanelOpen(ana);
  await bring(ana, 'Lag grows at the first burst', 200);
  const thread = card(ana, 'normal burst');
  await thread.getByText('How long is a normal burst?').click();
  await thread.getByTestId('review-reply').click();
  await ana.keyboard.type('About ten minutes. I will add it here.');
  await thread.getByTestId('review-composer-submit').click();
  await expect(thread.getByText('About ten minutes')).toBeVisible();
  await ana.getByRole('button', { name: 'collapse sidebar' }).click();
  await ana.getByRole('button', { name: 'collapse preview' }).click();
  await bring(ana, 'Lag grows at the first burst', 200);
  await shot(ana, 'review-thread', { x: 0, y: 118, width: 1280, height: 480 });

  const task = card(ana, 'which version');
  await task.getByText('Can we say which version').click();
  await task.getByTestId('task-controls-convert').click();
  await task.getByTestId('task-controls-assignee').click();
  await ana.getByRole('menuitem', { name: 'Peter' }).click();
  await task.getByTestId('task-controls-due-date').fill('2027-01-15');
  await expect(task.getByTestId('task-controls-assignee')).toContainText('Peter');
  await expect(task.getByText('Jan 15, 2027')).toBeVisible();
  await shot(ana, 'review-task', await around([task], 5));

  await ana.getByText('All comments & tasks').first().click();
  const list = ana.getByTestId('task-panel');
  await expect(list.getByTestId('task-panel-row')).toHaveCount(3, { timeout: 15_000 });
  const panel = await around([list], 0);
  await shot(ana, 'review-list', { ...panel, height: 450 });
});

test('export', async ({ browser }) => {
  const url = await staged(browser);
  const page = await open(browser, CAST.anaRita, url, CAPACITY, 'Capacity planning');
  await page.waitForTimeout(2500);

  const html = path.join(VIDEO_ROOT, 'build/guide.html');
  const htmlDownload = page.waitForEvent('download', { timeout: 120_000 });
  await page.getByRole('button', { name: /export to html/i }).click();
  const htmlFile = await htmlDownload;
  await htmlFile.saveAs(html);
  const pdf = path.join(VIDEO_ROOT, 'build/guide.pdf');
  const pdfDownload = page.waitForEvent('download', { timeout: 180_000 });
  await page.getByRole('button', { name: /export to pdf/i }).click();
  const pdfFile = await pdfDownload;
  await pdfFile.saveAs(pdf);

  const reader = await windowOf(browser, CAST.anaRita, { width: 1000, height: 620 });
  await reader.goto(pathToFileURL(html).href);
  await reader.getByRole('link', { name: /How an event moves/ }).first().click();
  await reader.waitForTimeout(500);
  await reader.mouse.move(500, 300);
  await reader.mouse.wheel(0, -90);
  await shot(reader, 'export-html');
  await reader.context().close();

  // Three pages of the exported file, side by side.
  const pages = path.join(VIDEO_ROOT, 'build/pages');
  rmSync(pages, { recursive: true, force: true });
  mkdirSync(pages, { recursive: true });
  execFileSync('pdftoppm', ['-r', '110', '-png', pdf, path.join(pages, 'page')]);
  const files = readdirSync(pages).toSorted();
  const sheets = [1, 17, 30].flatMap((number) => ['-i', path.join(pages, files[number - 1] ?? '')]);
  const frame = 'scale=700:-1,pad=iw+2:ih+2:1:1:color=0xc9d3d6,pad=iw+40:ih+40:20:20:color=0xeef4f5';
  const spread = path.join(VIDEO_ROOT, 'build/screens/export-pdf.png');
  mkdirSync(path.dirname(spread), { recursive: true });
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...sheets, '-filter_complex', `[0]${frame}[a];[1]${frame}[b];[2]${frame}[c];[a][b][c]hstack=3`, spread]);
  publish(spread, 'export-pdf');

  await page.getByTestId('preview-mode-pdf').click();
  const turnTo = async (number: number): Promise<void> => {
    await page.getByTestId('pdf-page-jump').fill(String(number));
    await page.getByTestId('pdf-page-jump').press('Enter');
    await page.getByTestId('pdf-page-jump').blur();
    await page.waitForTimeout(1500);
  };
  const preview = page.getByRole('region', { name: 'PDF preview' });
  await expect(preview.locator('canvas').first()).toBeVisible({ timeout: 90_000 });
  await page.waitForTimeout(6000);
  await turnTo(29);
  await shot(page, 'export-preview');

  await page.getByTestId('tree-node-tidewater-theme.yml').click();
  await expect(lineWith(page, 'PDF theme for')).toBeVisible();
  await page.waitForTimeout(8000);
  await caretAtEnd(page, 'font-family: IBM Plex Sans', 200);
  await page.waitForTimeout(3000);
  await turnTo(4);
  await shot(page, 'export-theme');

  await page.goto(`${url}/settings?section=html`);
  await expect(page.getByLabel('Export format')).toBeVisible();
  await page.getByLabel('Export format').click();
  await shot(page, 'export-html-settings', { x: 170, y: 72, width: 940, height: 728 });
  await page.goto(`${url}/settings?section=extensions`);
  await expect(page.getByRole('checkbox', { name: /Paragraph numbering/ })).toBeVisible();
  await shot(page, 'export-extensions', { x: 170, y: 72, width: 940, height: 700 });
});

test('git', async ({ browser }) => {
  await prepareCast(browser);
  const page = await windowOf(browser, CAST.anaRita);
  await clearProjects(page);
  const remote = remoteFor(publishSampleProject());
  const authed = new URL(remote.remoteUrl);
  authed.username = 'x-token-auth';
  authed.password = remote.token;
  // The request goes to the repository on this machine, not to the address on screen.
  await page.route('**/api/git/**', async (route) => {
    const body = route.request().postData();
    await (body?.includes(SHOWN_URL) ? route.continue({ postData: body.replace(SHOWN_URL, remote.remoteUrl).replace('"provider":"gitlab"', `"provider":"${remote.provider}"`) }) : route.continue());
  });
  await page.goto('/dashboard');

  await page.getByRole('button', { name: 'Import from Git' }).click();
  const importing = dialogTitled(page, 'Import a repository');
  await importing.getByRole('combobox', { name: 'Provider', exact: true }).click();
  await page.getByRole('option', { name: 'GitLab', exact: true }).click();
  await importing.getByLabel('Remote URL').fill(SHOWN_URL);
  await importing.getByLabel('Access token').fill(remote.token);
  await expect(importing.getByText('Checking the token')).toBeHidden({ timeout: 30_000 });
  await shot(page, 'git-import', await around([importing], 0));
  await importing.getByRole('button', { name: 'Start import' }).click();
  await page.waitForURL(/\/dashboard\/projects\/[^/?#]+/, { timeout: 60_000 });
  await expect(page.getByTestId('tree-node-guide.adoc')).toBeVisible({ timeout: 30_000 });
  const projectId = /projects\/([^/?#]+)/.exec(page.url())?.[1] ?? '';
  await settleProject(page, projectId);
  await addMember(page, projectId, CAST.peter, 'editor');
  await page.reload();
  await openFile(page, CAPACITY, 'Capacity planning');
  await dressPreview(page);

  await caretAtEnd(page, 'They give a starting point', 150);
  await page.keyboard.type(' The checklist at the end sums it up.');
  await page.waitForTimeout(4000);
  await page.getByRole('button', { name: 'Commit', exact: true }).click();
  const committing = dialogTitled(page, 'Commit changes');
  await expect(committing.getByText(CAPACITY)).toBeVisible({ timeout: 15_000 });
  await committing.getByLabel('Commit message').fill('Point readers to the checklist');
  await page.waitForTimeout(1500);
  await shot(page, 'git-commit', await around([committing], 0));
  await committing.getByRole('button', { name: 'Commit', exact: true }).click();
  await expect(committing).toBeHidden({ timeout: 15_000 });

  pushChangesTo(authed.href, 'main', 'Say when to plan again', (files) => {
    const file = `chapters/${CAPACITY}`;
    files.write(file, files.read(file).replace(/^They give a starting point.*$/m, 'They give a starting point. Plan again whenever the workload changes.'));
  }, CAST.peter);
  pushChangesTo(authed.href, 'main', 'Start a chapter on monitoring', (files) => {
    files.write('chapters/07-monitoring.adoc', '[[monitoring]]\n== Monitoring\n\nThis chapter shows which figures to watch.\n');
  }, CAST.peter);
  await clickGitAction(page, 'Check for updates');
  const pull = page.getByRole('button', { name: /pull available/i });
  await expect(pull).toBeVisible({ timeout: 90_000 });
  await pull.click();
  const pulling = dialogTitled(page, 'Pull from remote');
  await expect(pulling.getByText('Start a chapter on monitoring')).toBeVisible({ timeout: 15_000 });
  await shot(page, 'git-pull', await around([pulling], 0));
  await pulling.getByRole('button', { name: 'Pull', exact: true }).click();

  // Tall enough for the whole of the conflicting lines.
  await page.setViewportSize({ width: 1280, height: 960 });
  const conflicts = await openConflictPanel(page);
  await conflicts.getByRole('button', { name: 'Open merge editor' }).click();
  await expect(conflicts.getByRole('textbox', { name: /^Result/ })).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(2000);
  await shot(page, 'git-conflict', await around([page.getByRole('dialog').first()], 0));
});

test('git history', async ({ browser }) => {
  const url = await staged(browser);
  const page = await open(browser, CAST.anaRita, url, 'guide.adoc', "= Tidewater Operator's Guide");
  await clickGitAction(page, 'History');
  const history = dialogTitled(page, 'Commit history');
  await expect(history).toBeVisible();
  await page.waitForTimeout(2500);
  await shot(page, 'git-history', await around([history], 0));
  await history.getByRole('button', { name: 'Close' }).last().click();
  await page.getByRole('button', { name: 'collapse preview' }).click();
  await page.getByRole('tab', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Blame' }).click();
  await expect(page.locator('.cm-blame-gutter .cm-blame-avatar').first()).toBeVisible({ timeout: 30_000 });
  await bring(page, 'include::chapters/04-configuration.adoc', 260);
  const editor = await around([page.locator('.cm-editor').first()], 0);
  await shot(page, 'git-blame', { ...editor, height: 420 });
});

test('start', async ({ browser }) => {
  await prepareCast(browser);
  const page = await windowOf(browser, CAST.anaRita);
  await page.goto('/dashboard');
  await expect(page.getByText(PROJECT_NAME).first()).toBeVisible();
  await shot(page, 'start-dashboard', { x: 0, y: 0, width: 1280, height: 330 });
});
