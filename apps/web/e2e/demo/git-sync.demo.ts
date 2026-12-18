import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { createAdocFile, waitCollabSynced } from '../helpers/editor';
import { clickGitAction, fillRemoteCredentialsInDialog, initializeViaUi, type GitTestRemoteConfig, selectProviderInDialog } from '../helpers/git';
import { openFileInEditor } from '../helpers/review';
import { createProject, createTestFile, createTestFolder, deleteTestFileNode } from '../helpers/test-project';
import { expect, test, type Narrator } from './narration';
import {
  DEV_REMOTE_TOKEN,
  freshRepoName,
  localRemoteUrl,
  publishFiles,
  publishLongHistory,
  teammateCreatesBranches,
  teammatePushes,
} from './teammate';

/**
 * Narrated recordings of the git-repository-sync feature, one video per test, for review. Each
 * scene shows how the reviewer's comment on the previous recording was addressed. Run against a
 * live `scripts/dev.sh` stack (which also serves the local git remote); see
 * `playwright.demo.config.ts`.
 */

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

/** Where `scripts/dev.sh` keeps project working trees (`ASCIIDOCOLLAB_STORAGE_PATH`). */
const STORAGE_ROOT = process.env.ASCIIDOCOLLAB_STORAGE_PATH ?? path.resolve(__dirname, '../../../../.dev-storage');

/** The dev stack's PostgreSQL container (`docker/docker-compose.dev.yml`). */
const POSTGRES_CONTAINER = process.env.DEMO_POSTGRES_CONTAINER ?? 'asciidocollab-postgres-1';

/**
 * Runs one SQL statement against the dev database. Used only to stage a state no local server can
 * produce (a Bitbucket Data Center connection); every scene that does so says so on camera.
 */
function runDevelopmentSql(statement: string): string {
  return execFileSync('docker', [
    'exec', POSTGRES_CONTAINER, 'psql', '-U', 'asciidocollab', '-d', 'asciidocollab', '-v', 'ON_ERROR_STOP=1', '-tAc', statement,
  ]).toString().trim();
}

/** `git status --porcelain` of a project's working tree, read straight from disk (never recorded). */
function workingTreeStatus(projectId: string): string {
  // The platform's own `.collab/` files are never offered for commit; leave them out of the read-out.
  return execFileSync('git', ['-C', path.join(STORAGE_ROOT, projectId), 'status', '--porcelain'], {
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
  })
    .toString()
    .split('\n')
    .filter((line) => line.length > 0 && !line.endsWith(' .collab/'))
    .join('\n');
}

const GUIDE = `= Field Guide
:toc:

== Getting started

Install the tools and clone the repository.

== Daily workflow

Pull before you start, commit small changes, push often.
`;

function remoteFor(repo: string): GitTestRemoteConfig {
  return { remoteUrl: localRemoteUrl(repo), token: DEV_REMOTE_TOKEN, provider: 'github', accountUsername: '' };
}

/**
 * Imports `repo` in the unrecorded setup page. Start import is clicked straight after typing: a click
 * made while the token check runs waits for its answer rather than being lost.
 */
async function importRepo(setup: Page, remote: GitTestRemoteConfig): Promise<string> {
  await setup.goto('/dashboard');
  await setup.getByRole('button', { name: 'Import from Git' }).click();
  const dialog = setup.getByRole('dialog').filter({ has: setup.getByText('Import a repository') });
  await fillRemoteCredentialsInDialog(dialog, remote);
  await dialog.getByRole('button', { name: 'Start import' }).click();
  await setup.waitForURL(/\/dashboard\/projects\/[^/?#]+/, { timeout: 120_000 });
  const match = /\/dashboard\/projects\/([^/?#]+)/.exec(setup.url());
  if (!match) throw new Error(`import did not land on a project: ${setup.url()}`);
  return match[1];
}

/** Creates a project holding `guide.adoc`, published (unrecorded) to a fresh local remote. */
async function publishedProject(setup: Page, label: string): Promise<{ projectId: string; repo: string }> {
  const projectId = await createProject(setup, `${label} ${Date.now().toString(36)}`);
  await createAdocFile(setup, projectId, 'guide.adoc', GUIDE);
  const repo = freshRepoName(label.toLowerCase().replaceAll(/[^a-z0-9]+/g, '-'));
  await initializeViaUi(setup, projectId, remoteFor(repo), 'main');
  return { projectId, repo };
}

async function openFile(demo: Narrator, projectId: string, fileName: string): Promise<void> {
  await demo.page.goto(`/dashboard/projects/${projectId}`);
  const node = demo.page.getByTestId(`tree-node-${fileName}`);
  await expect(node).toBeVisible({ timeout: 20_000 });
  await demo.click(node);
  await expect(demo.page.locator('.cm-editor .cm-content')).toContainText('=', { timeout: 20_000 });
  await waitCollabSynced(demo.page);
}

function dialogTitled(page: Page, title: string): Locator {
  return page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: title }) });
}

/**
 * Reads the tooltip the pointer is resting on, so a scene can quote why a held button is disabled.
 *
 * @param page - The recorded page whose pointer is on the button.
 * @returns The tooltip's text.
 */
async function tooltipText(page: Page): Promise<string> {
  const tooltip = page.getByRole('tooltip');
  await expect(tooltip).toBeVisible({ timeout: 5000 });
  return (await tooltip.textContent()) ?? '';
}

/** Opens `fileName` in the unrecorded setup page and waits until the shared document has synced. */
async function setupOpen(setup: Page, projectId: string, fileName: string): Promise<void> {
  await openFileInEditor(setup, projectId, fileName);
  await waitCollabSynced(setup);
}

/** Appends `text` to the end of the line containing `lineText` in the page's open editor. */
async function appendToLine(page: Page, lineText: string, text: string): Promise<void> {
  await page.locator('.cm-line', { hasText: lineText }).click();
  await page.keyboard.press('End');
  await page.keyboard.type(text);
}

/**
 * Clicks a git action on camera wherever the header currently puts it: the one primary action is a
 * button, every other git action an item in the "Git actions" menu. Waits until it is offered and
 * enabled (Commit stays disabled until the live status shows a change).
 */
async function gitAction(demo: Narrator, name: string | RegExp): Promise<void> {
  const page = demo.page;
  const exact = typeof name === 'string';
  const button = page.getByRole('button', { name, exact });
  const item = page.getByRole('menuitem', { name, exact });
  await expect(async () => {
    if ((await button.isVisible()) && (await button.isEnabled())) return;
    if (!(await item.isVisible())) await page.getByRole('button', { name: 'Git actions' }).click();
    await expect(item).toBeEnabled({ timeout: 2000 });
  }).toPass({ timeout: 60_000 });
  await demo.click((await item.isVisible()) ? item : button);
}

/**
 * Commits in the unrecorded setup page once the edit has reached git: Commit is enabled only while
 * the live status shows a change, so this waits for that rather than reopening the dialog.
 */
async function setupCommit(setup: Page, message: string): Promise<void> {
  await clickGitAction(setup, 'Commit', { timeout: 60_000 });
  const dialog = setup.getByRole('dialog').filter({ has: setup.getByText('Commit changes') });
  await expect(dialog.getByTestId('file-list-row').first()).toBeVisible({ timeout: 30_000 });
  await dialog.getByLabel('Commit message').fill(message);
  await dialog.getByRole('button', { name: 'Commit', exact: true }).click();
  await expect(dialog).toBeHidden({ timeout: 30_000 });
}

/** Resolves a project file-tree path to its node id through the API. */
async function nodeIdOf(page: Page, projectId: string, nodePath: string): Promise<string> {
  const response = await page.request.get(`${API_URL}/projects/${projectId}/files`);
  if (!response.ok()) throw new Error(`file tree read failed: ${response.status()}`);
  interface TreeNode {
    id: string;
    path: string;
    children: TreeNode[];
  }
  const root: TreeNode = await response.json();
  const wanted = nodePath.replace(/^\//, '');
  const stack: TreeNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) break;
    if (node.path.replace(/^\//, '') === wanted) return node.id;
    stack.push(...node.children);
  }
  throw new Error(`no node at ${nodePath}`);
}

// ─── G01 ─────────────────────────────────────────────────────────────────────────────────────────

test('G01 import: branches load as soon as the credentials are in', async ({ record }) => {
  teammateCreatesBranches('handbook', 'main', ['release-2025', 'drafts/style-guide']);

  const demo = await record({
    id: 'G01',
    title: 'Import — branches pre-loaded',
    summary:
      'Typing the remote URL and token is enough: the dialog checks the token and loads the repository\'s branches into a searchable list, with the default branch already chosen.',
    lookFor: [
      'The provider select: four providers, every name on one line, each with its icon, and the chosen one\'s icon inside the box.',
      'The status line under the branch field while the token is checked, then "Token accepted. 3 branches found."',
      'The branch field turning into a searchable list with the default branch pre-selected; the open list is never cut off by the dialog.',
      'Filtering the list by typing, then importing.',
    ],
  });
  const page = demo.page;
  await page.goto('/dashboard');
  await demo.say('Import a repository the team already keeps on a git server.');
  await demo.click(page.getByRole('button', { name: 'Import from Git' }));
  const dialog = page.getByRole('dialog').filter({ has: page.getByText('Import a repository') });
  await expect(dialog).toBeVisible();
  const providers = dialog.getByRole('combobox', { name: 'Provider', exact: true });
  await demo.point(providers, 1200);
  await providers.click();
  const optionNames = await page.getByRole('option').allTextContents();
  await demo.say(`First the provider, one select: ${optionNames.join(', ')} — each with its icon, and the chosen one's icon inside the box. The local test server stands in for GitHub.`, 5000);
  await page.getByRole('option', { name: 'GitHub', exact: true }).click();
  await demo.point(dialog.getByText('Enter the remote URL and token to load its branches.'), 1500);
  await demo.say('Until the URL and token are in, the branch field just says what it is waiting for.');
  await demo.type(dialog.getByLabel('Remote URL'), localRemoteUrl('handbook'));
  await demo.type(dialog.getByLabel('Access token'), DEV_REMOTE_TOKEN, 20);
  const accepted = dialog.getByText('Token accepted. 3 branches found.');
  await expect(accepted).toBeVisible({ timeout: 20_000 });
  await demo.point(accepted, 1500);
  await demo.say('No extra click: the token is checked against the remote and its branches are loaded.', 4000);
  const branch = dialog.getByRole('combobox', { name: 'Branch' });
  await expect(branch).toHaveValue('main');
  await demo.point(branch, 1200);
  await demo.say('The repository\'s default branch, main, is already selected.', 3000);
  await demo.click(branch);
  await expect(dialog.getByRole('listbox')).toBeVisible();
  await demo.say('Open the list to pick another branch — the default is marked.', 3500);
  await branch.pressSequentially('rel', { delay: 120 });
  await expect(dialog.getByRole('listbox').getByRole('option')).toHaveCount(1);
  await demo.say('Type to filter: useful when a repository has hundreds of branches.', 3500);
  await branch.press('Escape');
  await demo.beat(600);
  await expect(branch).toHaveValue('main');
  await demo.say('Escape keeps the chosen branch. Import main.');
  await demo.click(dialog.getByRole('button', { name: 'Start import' }));
  await demo.fastForward('the import to finish', async () => {
    await page.waitForURL(/\/dashboard\/projects\/[^/?#]+$/, { timeout: 120_000 });
    await expect(page.getByTestId('tree-node-handbook.adoc')).toBeVisible({ timeout: 60_000 });
  });
  await demo.click(page.getByTestId('tree-node-handbook.adoc'));
  await expect(page.locator('.cm-editor .cm-content')).toContainText('Team Handbook', { timeout: 20_000 });
  await demo.point(page.getByRole('button', { name: 'Switch branch' }), 1500);
  await demo.say('Imported on main, ready to edit.', 3000);
});

// ─── G02 ─────────────────────────────────────────────────────────────────────────────────────────

test('G02 history of a repository with thousands of commits', async ({ setup, record }) => {
  const repo = freshRepoName('release-handbook');
  publishLongHistory(repo, 3000);
  const projectId = await importRepo(setup, remoteFor(repo));

  const demo = await record({
    id: 'G02',
    title: 'History at scale',
    summary:
      'The history of a 3,000-commit repository: only 50 commits are fetched at a time and only the visible rows are drawn; scrolling fetches the next page, and the filter searches the whole history on the server.',
    lookFor: [
      'How quickly the first page appears.',
      'Scrolling: the "Loading more commits…" row and the list continuing without a jump.',
      'Big scrollbar-style jumps: rows are on screen in the very first frame (the count of visible rows is read and shown).',
      'Filtering by message, then by author — across all 3,000 commits, not just the loaded ones.',
    ],
  });
  const page = demo.page;
  await openFile(demo, projectId, 'handbook.adoc');
  await demo.say('This repository has 3,000 commits by four people.');
  await gitAction(demo, 'History');
  const history = dialogTitled(page, 'Commit history');
  await expect(history.getByText('(change 3000)')).toBeVisible({ timeout: 30_000 });
  await demo.say('The newest commits appear at once: the first 50 are fetched, and only the rows on screen are drawn.', 4500);
  const viewport = history.getByTestId('commit-history-viewport');
  const list = history.getByRole('listbox', { name: 'Commits' });
  const loadedCommits = async (): Promise<number> =>
    list.evaluate((element) => Math.round(element.getBoundingClientRect().height / 60));
  await demo.point(viewport, 600);
  await demo.say(`${await loadedCommits()} commits loaded so far.`, 2500);
  for (let step = 0; step < 6; step += 1) {
    await page.mouse.wheel(0, 700);
    await demo.beat(350);
  }
  await expect.poll(loadedCommits, { timeout: 20_000 }).toBeGreaterThanOrEqual(100);
  await demo.say(`Scrolling near the end fetched the next page: ${await loadedCommits()} loaded now, still drawn a screenful at a time.`, 4500);
  for (let step = 0; step < 12; step += 1) {
    await page.mouse.wheel(0, 1200);
    await demo.beat(250);
  }
  await expect.poll(loadedCommits, { timeout: 20_000 }).toBeGreaterThanOrEqual(200);
  await demo.say(`…and it keeps going page by page — ${await loadedCommits()} of 3,000 loaded, never all of them at once.`, 4500);
  await demo.say('Now big jumps, like dragging the scrollbar: each one lands far outside the rows already drawn.', 4000);
  const jumps: string[] = [];
  for (const fraction of [0.15, 0.85, 0.45, 0.05, 0.7]) {
    // Jump, then look at the very next frame: are rows already drawn inside the visible area?
    const drawn = await viewport.evaluate(async (element, at) => {
      element.scrollTop = Math.round(element.scrollHeight * at);
      await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
      const box = element.getBoundingClientRect();
      return [...element.querySelectorAll('[role="option"]')].filter((option) => {
        const rect = option.getBoundingClientRect();
        return rect.bottom > box.top && rect.top < box.bottom;
      }).length;
    }, fraction);
    jumps.push(String(drawn));
    await demo.beat(900);
  }
  const blankJumps = jumps.filter((count) => count === '0').length;
  await demo.say(
    blankJumps === 0
      ? `Rows on screen in the first frame after each jump: ${jumps.join(', ')}. No empty frame.`
      : `Rows on screen in the first frame after each jump: ${jumps.join(', ')}. ${blankJumps} jump(s) showed an empty frame.`,
    5000,
  );
  await viewport.evaluate((element) => {
    element.scrollTop = 0;
  });
  await demo.beat(600);
  await demo.type(history.getByLabel('Filter commits'), 'chapter 17 ');
  await expect(list.getByRole('option').first()).toContainText('chapter 17 (change 2976)', { timeout: 20_000 });
  await demo.say('The filter runs on the server over the whole history, not just the rows already loaded.', 4500);
  await history.getByLabel('Filter commits').fill('');
  await demo.click(history.getByLabel('Filter by'));
  await demo.click(page.getByRole('option', { name: 'Author', exact: true }));
  await demo.type(history.getByLabel('Filter commits'), 'omar');
  await expect(list.getByRole('option').first()).toContainText('Omar Reviewer', { timeout: 20_000 });
  await demo.say('Or filter by author: only Omar\'s commits remain, still paged as you scroll.', 4000);
});

// ─── G03 ─────────────────────────────────────────────────────────────────────────────────────────

/** How many dependency packages, and log files, the G03 setup leaves in the working tree for git to ignore. */
const IGNORED_PACKAGES = 400;
const IGNORED_LOGS = 2500;

/**
 * Fills the project's working tree, straight on disk, with what a build or a package manager leaves
 * behind: a `node_modules/` of {@link IGNORED_PACKAGES} packages and a `logs/nightly/` folder of
 * {@link IGNORED_LOGS} files that `*.log` ignores one by one. Never recorded; the scene says where
 * the files came from.
 */
function leaveBuildLeftovers(projectId: string): void {
  const root = path.join(STORAGE_ROOT, projectId);
  for (let index = 0; index < IGNORED_PACKAGES; index += 1) {
    const directory = path.join(root, 'node_modules', `package-${index}`, 'lib');
    mkdirSync(directory, { recursive: true });
    writeFileSync(path.join(directory, 'index.js'), 'module.exports = {};\n');
    writeFileSync(path.join(root, 'node_modules', `package-${index}`, 'package.json'), '{}\n');
  }
  mkdirSync(path.join(root, 'logs', 'nightly'), { recursive: true });
  for (let index = 0; index < IGNORED_LOGS; index += 1) {
    writeFileSync(path.join(root, 'logs', 'nightly', `run-${index}.log`), 'ok\n');
  }
}

/** Pages of the old manual the G03 setup deletes, to show the list of changes at scale. */
const OLD_MANUAL_PAGES = 600;

/** A project imported from a repository with folders and a `.gitignore`, then changed in every way. */
async function projectWithAssortedChanges(setup: Page): Promise<string> {
  const repo = freshRepoName('manual');
  const oldManual = Object.fromEntries(
    Array.from({ length: OLD_MANUAL_PAGES }, (_, index) => [
      `old-manual/page-${String(index).padStart(3, '0')}.adoc`,
      `= Old page ${index}\n\nReplaced by the new manual.\n`,
    ]),
  );
  publishFiles(repo, {
    ...oldManual,
    '.gitignore': 'drafts/\n*.pdf\nnode_modules/\n*.log\n',
    'guide.adoc': GUIDE,
    'docs/install.adoc': '= Install\n\nRun the installer.\n',
    'docs/upgrade.adoc': '= Upgrade\n\nBack up first.\n',
    'docs/faq.adoc': '= FAQ\n\nAsk in the team channel.\n',
    'docs/legacy.adoc': '= Legacy notes\n\nNo longer relevant.\n',
    'chapters/one.adoc': '= Chapter One\n\nThe beginning.\n',
  });
  const projectId = await importRepo(setup, remoteFor(repo));
  // Modified: a live edit through the editor, written back by the collaboration server.
  await setupOpen(setup, projectId, 'guide.adoc');
  await appendToLine(setup, 'Install the tools', ' Ask for access on day one.');
  // Deleted, renamed (as the file tree does it: the old path goes, a new one appears), new files.
  await deleteTestFileNode(setup, projectId, await nodeIdOf(setup, projectId, 'docs/legacy.adoc'));
  await deleteTestFileNode(setup, projectId, await nodeIdOf(setup, projectId, 'old-manual'));
  const renamed = await setup.request.patch(
    `${API_URL}/projects/${projectId}/files/${await nodeIdOf(setup, projectId, 'docs/faq.adoc')}`,
    { data: { name: 'questions.adoc' } },
  );
  if (!renamed.ok()) throw new Error(`rename failed: ${renamed.status()}`);
  const documentsFolder = await nodeIdOf(setup, projectId, 'docs');
  await createTestFile(setup, projectId, documentsFolder, 'troubleshooting.adoc');
  await createTestFile(setup, projectId, await nodeIdOf(setup, projectId, 'chapters'), 'two.adoc');
  // Ignored by the repository's own .gitignore: never offered for commit.
  const drafts = await createTestFolder(setup, projectId, null, 'drafts');
  await createTestFile(setup, projectId, drafts, 'ideas.adoc');
  // Thousands of ignored files, as a package manager and a nightly job would leave them.
  leaveBuildLeftovers(projectId);
  return projectId;
}

test('G03 commit dialog: tree or flat list, colours per kind, thousands of ignored files', async ({ setup, record }) => {
  const projectId = await projectWithAssortedChanges(setup);

  const demo = await record({
    id: 'G03',
    title: 'Changes to commit',
    summary:
      'The commit dialog with more than 600 changes: modified, deleted, renamed and new files across folders, plus thousands of ignored files (a node_modules folder and 2,500 log files). The ignored section stays collapsed with its count; opened, it lists each wholly ignored folder as ONE row, scrolls inside a fixed height, and the dialog never outgrows the window. Both lists are the same file-list component: a flat list or a folder tree, the file tree\'s icons, a coloured letter per kind, keyboard navigation.',
    lookFor: [
      'The file tree on the left: changed, new, renamed and ignored files in the same colours as the dialog, without letters.',
      'More than 600 changes: the dialog keeps its size, and the list scrolls inside it with a scrollbar that is always visible.',
      'Letter badge + colour per kind (M modified, D deleted, N new, R renamed).',
      'The file-tree rename shown as ONE row, R, docs/faq.adoc → docs/questions.adoc (hover title), not D + U.',
      'Flat list vs folder tree toggle; the same file icons as the project tree.',
      'A folder checkbox selecting or clearing everything under it (with a partial state).',
      'Arrow keys moving through the list, Space toggling a row: the list is one tab stop.',
      '"Ignored files (N)" collapsed, with its count, before it is opened.',
      'node_modules/ and logs/ as single folder rows (I badge), not 3,000+ file rows.',
      'The dialog height staying inside the window with the ignored section open; the changes list still on screen.',
    ],
  });
  const page = demo.page;
  await openFile(demo, projectId, 'guide.adoc');
  await demo.say(`Files were edited, renamed and created, and an old manual of ${OLD_MANUAL_PAGES} pages was deleted.`);
  for (const [name, text] of [
    ['guide.adoc', 'The file tree uses the same colours as the dialogs: blue for changed…'],
    ['two.adoc', '…green for new files…'],
    ['ideas.adoc', '…and grey for ignored ones. A folder with changes takes their colour and shows a dot. Only a conflict gets a mark, “!”.'],
  ] as const) {
    await demo.point(page.getByTestId(`tree-node-${name}`), 900);
    await demo.say(text, 3500);
  }
  await demo.say('A package install and a nightly job also left thousands of files in the project folder, all matched by .gitignore.', 4500);
  await gitAction(demo, 'Commit');
  const dialog = page.getByRole('dialog').filter({ has: page.getByText('Commit changes') });
  const list = dialog.getByTestId('pending-changes-list');
  await expect(list.getByText('troubleshooting.adoc')).toBeVisible({ timeout: 30_000 });
  const size = await dialog.boundingBox();
  await demo.point(list, 800);
  await demo.say(`More than ${OLD_MANUAL_PAGES} changes, and the dialog stops at ${Math.round(size?.height ?? 0)} px: the list scrolls inside it, the message and the buttons stay in view.`, 5500);
  await list.focus();
  await page.keyboard.press('End');
  await demo.beat(1500);
  await page.keyboard.press('Home');
  await demo.beat(800);
  await demo.say('Every change, with a coloured letter for its kind — the colour is never the only cue.', 4000);
  for (const label of ['Modified', 'Deleted', 'New']) {
    await demo.point(list.getByText(label, { exact: true }).first(), 1100);
  }
  const renamedRow = list.getByRole('treeitem', { name: /questions\.adoc.*docs\/faq\.adoc/ });
  await expect(renamedRow).toBeVisible({ timeout: 10_000 });
  await demo.point(list.getByText('Renamed', { exact: true }).first(), 1200);
  await demo.point(renamedRow, 1500);
  await demo.say(
    `faq.adoc was renamed in the file tree: ${await list.getByText('Renamed', { exact: true }).count()} row, marked R, from the old path to the new — not a deletion plus a new file.`,
    5500,
  );
  await demo.click(dialog.getByRole('button', { name: 'Folder tree' }));
  await expect(list.getByRole('button', { name: 'Collapse docs' })).toBeVisible();
  await demo.say('The folder tree groups the same changes under their folders, with the project tree\'s icons.', 4000);
  await demo.click(list.getByRole('checkbox', { name: 'docs', exact: true }));
  await demo.say('A folder\'s checkbox clears or selects everything under it.', 3000);
  await demo.click(list.getByRole('checkbox', { name: 'docs/install.adoc' }).or(list.getByRole('checkbox', { name: 'docs/troubleshooting.adoc' })).first());
  await demo.point(list.getByRole('checkbox', { name: 'docs', exact: true }), 1200);
  await demo.say('Pick one file back and the folder shows a partial selection and its count.', 3500);
  await demo.click(list.getByRole('button', { name: 'Collapse docs' }));
  await demo.beat(800);
  await demo.click(list.getByRole('button', { name: 'Expand docs' }));
  await demo.say('The list is one stop for the keyboard: arrows move, Left and Right fold a folder, Space ticks a row.', 4500);
  await list.focus();
  for (const key of ['ArrowDown', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowDown']) {
    await page.keyboard.press(key);
    await demo.beat(450);
  }
  await demo.click(dialog.getByRole('button', { name: 'Flat list' }));
  await demo.say('Back to the flat list: the selection is kept.', 2500);

  const ignored = dialog.getByRole('button', { name: /^Ignored files/ });
  await expect(ignored).toHaveText(/Ignored files \(\d+\)/, { timeout: 20_000 });
  await demo.point(ignored, 1500);
  await demo.say(`Ignored files stay collapsed and out of the way, but the count is already there: “${(await ignored.textContent()) ?? ''}”.`, 4500);
  await demo.click(ignored);
  const ignoredList = dialog.getByRole('tree', { name: 'Ignored files' });
  await expect(ignoredList).toContainText('node_modules/', { timeout: 20_000 });
  await demo.point(ignoredList.getByText('node_modules/'), 1500);
  await demo.say(`${IGNORED_PACKAGES} packages in node_modules are ONE row: git reports the folder as ignored as a whole, so the dialog never lists its files.`, 5500);
  await demo.point(ignoredList.getByText('logs/'), 1500);
  await demo.say(`Same for logs/: ${IGNORED_LOGS.toLocaleString()} files each matched by *.log are one row, because nothing else is in that folder.`, 5000);
  await demo.point(ignoredList.getByText('drafts/'), 1200);
  const box = await dialog.boundingBox();
  const viewport = page.viewportSize();
  await demo.point(dialog.getByRole('heading', { name: 'Commit changes' }), 800);
  await demo.say(
    `The dialog is ${Math.round(box?.height ?? 0)} px tall in a ${viewport?.height ?? 0} px window: only the lists scroll, and the message and buttons stay put.`,
    5000,
  );
  await demo.point(list, 1200);
  await demo.say('The changes list is still right there above the ignored section.', 3000);
  await demo.type(dialog.getByLabel('Commit message'), 'Reorganise the docs');
  await demo.click(dialog.getByRole('button', { name: 'Commit', exact: true }));
  await expect(dialog).toBeHidden({ timeout: 30_000 });
  await demo.say('Committed only the selected files — none of the ignored ones.', 3000);
});

// ─── G04 ─────────────────────────────────────────────────────────────────────────────────────────

test('G04 a compact header at 1440 px', async ({ setup, record }) => {
  const { projectId } = await publishedProject(setup, 'Field Guide');
  await setupOpen(setup, projectId, 'guide.adoc');
  await appendToLine(setup, 'Install the tools', ' Use the setup script.');
  await setupCommit(setup, 'Point newcomers at the setup script');
  await setupOpen(setup, projectId, 'guide.adoc');
  await appendToLine(setup, 'Pull before you start', ' Review before you push.');

  const demo = await record({
    id: 'G04',
    title: 'Compact header',
    summary:
      'The editor header at 1440 px with a repository that has an unpushed commit and an uncommitted edit: one "Git" group with the branch, the sync readout and the single most relevant action, everything else in a "Git actions" menu.',
    lookFor: [
      'Nothing pushed off the right edge: Settings and Members stay visible.',
      'What a button does, before you press it: a chevron opens a menu, "…" opens a dialog, neither means it acts at once.',
      'A tooltip on every button.',
      'The one primary action (here Commit…) and the readout "1 to push".',
      'The Git actions menu: each action with an icon, hints such as "Last checked …".',
    ],
  });
  const page = demo.page;
  await openFile(demo, projectId, 'guide.adoc');
  await demo.say('The editor at 1440 px wide, with an unpushed commit and an uncommitted edit.', 3500);
  await demo.point(page.getByRole('button', { name: 'Switch branch' }), 1200);
  await demo.say('All git state lives in one group: the branch. Its chevron says that it opens a menu…', 3500);
  await demo.point(page.getByTestId('git-sync-readout'), 1200);
  await demo.say('…the sync readout — one commit to push. It has no mark, so it acts at once: it checks for updates…', 4000);
  await demo.point(page.getByRole('button', { name: 'Commit', exact: true }), 1200);
  await demo.say('…and only the most relevant action as a button. Its tooltip ends in "…": it opens a dialog.', 4000);
  await demo.click(page.getByRole('button', { name: 'Git actions' }));
  await expect(page.getByRole('menuitem', { name: 'History' })).toBeVisible();
  await demo.say('Everything else is in the Git actions menu, with the same marks: Push acts at once, History… opens a dialog.', 4500);
  for (const name of [/push available/i, /^Preview push/, /^Check for updates/, /^History/, /^Discard changes/]) {
    await demo.point(page.getByRole('menuitem', { name }).first(), 700);
  }
  await page.keyboard.press('Escape');
  await demo.point(page.getByRole('link', { name: /settings/i }).or(page.getByRole('button', { name: /settings/i })).first(), 1200);
  await demo.say('Settings and Members keep their place at the right edge — nothing overflows.', 3500);
});

// ─── G05 ─────────────────────────────────────────────────────────────────────────────────────────

/** Switches branch through the branch menu, confirming (and optionally narrating) its warning. */
async function switchTo(demo: Narrator, branch: string, narrate?: (dialog: Locator) => Promise<void>): Promise<void> {
  const page = demo.page;
  await demo.click(page.getByRole('button', { name: 'Switch branch' }));
  await demo.click(page.getByRole('menuitem', { name: branch, exact: true }));
  await confirmSwitch(demo, branch, narrate);
}

/** Confirms the one branch-switch warning if it appears, then waits until the header names `branch`. */
async function confirmSwitch(demo: Narrator, branch: string, narrate?: (dialog: Locator) => Promise<void>): Promise<void> {
  const page = demo.page;
  const confirm = page.getByRole('button', { name: 'Switch', exact: true });
  const switched = page.getByRole('button', { name: 'Switch branch' }).filter({ hasText: branch });
  await expect(confirm.or(switched)).toBeVisible({ timeout: 30_000 });
  if (await confirm.isVisible()) {
    const dialog = page.getByRole('dialog').filter({ has: confirm });
    if (narrate) await narrate(dialog);
    await demo.click(confirm);
  }
  await demo.fastForward(`the switch to ${branch}`, async () => {
    await expect(page.getByRole('button', { name: 'Switch branch' })).toContainText(branch, { timeout: 90_000 });
  });
}

test('G05 useful warnings, Commit only when there is something to commit', async ({ setup, record }) => {
  const BRANCH = 'onboarding-tips';
  const { projectId } = await publishedProject(setup, 'Field Guide');

  const demo = await record({
    id: 'G05',
    title: 'Warnings & Commit state',
    summary:
      'Commit is disabled (with a tooltip saying why) until something changed and enables by itself after an edit. Switching branches with an open document and uncommitted work shows one short warning: a plain title, three scannable points, and the open documents by name — confirmed in one step, never "close and try again".',
    lookFor: [
      'The disabled Commit button and its tooltip text.',
      'Commit becoming enabled on its own after typing — no reopening.',
      'The warning: a "Switch to …?" title and three short bold points, then each open document and who has it open.',
      'One "Switch" and the switch lands; the uncommitted line moves with every switch, to main and back.',
      'The note beside Undo after the switch: "Now on" and the branch name, not cut off.',
    ],
  });
  const page = demo.page;
  await openFile(demo, projectId, 'guide.adoc');
  const commit = page.getByRole('button', { name: 'Commit', exact: true });
  await expect(commit).toBeDisabled({ timeout: 30_000 });
  await demo.point(commit, 1500);
  const hint = await page.getByRole('tooltip').textContent();
  await demo.say(`Nothing has changed, so Commit is disabled. Its tooltip says: “${hint ?? ''}”`, 5000);
  await demo.say('Type something…');
  await page.locator('.cm-line', { hasText: 'Install the tools' }).click();
  await page.keyboard.press('End');
  await demo.typeHere(' Ask for access on day one.');
  await expect(commit).toBeEnabled({ timeout: 30_000 });
  await demo.point(commit, 1500);
  await demo.say('…and Commit enables by itself once the edit reaches git. No dialog to reopen.', 4000);
  await demo.say('Now create a branch while this document is open and the edit is uncommitted.');
  await demo.click(page.getByRole('button', { name: 'Switch branch' }));
  await demo.click(page.getByRole('menuitem', { name: 'New branch', exact: true }));
  const newBranch = dialogTitled(page, 'New branch');
  await demo.type(newBranch.getByLabel('Branch name'), BRANCH);
  await demo.click(newBranch.getByRole('button', { name: 'Create branch' }));
  await expect(newBranch).toBeHidden({ timeout: 30_000 });
  await confirmSwitch(demo, BRANCH, async (dialog) => {
    await demo.point(dialog.getByRole('heading').first(), 800);
    await demo.say('One warning, with a plain title and three short points to scan:', 3000);
    await demo.point(dialog.getByRole('list', { name: 'What happens when you switch' }), 4500);
    await demo.say('Your changes come with you, open documents switch for everyone, and you can undo it.', 5000);
    await demo.point(dialog.getByRole('list', { name: 'Documents open for live editing' }), 2000);
    await demo.say('Below that, the documents open right now, by name: “guide.adoc — open by you” (other people are named).', 5000);
  });
  await demo.point(page.getByRole('button', { name: 'Switch branch' }), 1200);
  await demo.say('Switched in one step — and the uncommitted edit came along to the new branch.', 3500);
  const note = page.getByRole('status').filter({ has: page.getByTestId('undoable-branch') });
  await expect(note).toBeVisible({ timeout: 10_000 });
  const noteBranch = note.getByTestId('undoable-branch');
  const cut = await noteBranch.evaluate((element) => element.scrollWidth > element.clientWidth);
  await demo.point(note, 1500);
  await demo.say(
    cut
      ? `The note beside Undo reads “Now on ${(await noteBranch.textContent()) ?? ''}”, and the branch name is still cut off.`
      : `The note beside Undo reads “Now on ${(await noteBranch.textContent()) ?? ''}”: two short words, then the branch name in full.`,
    4500,
  );
  await expect(page.locator('.cm-editor .cm-content')).toContainText('Ask for access on day one.', { timeout: 30_000 });
  await demo.point(page.locator('.cm-line', { hasText: 'Ask for access' }), 1500);
  await switchTo(demo, 'main', async (dialog) => {
    await demo.say('Switching back asks the same way; confirm once.', 3000);
    await demo.point(dialog.getByRole('button', { name: 'Switch', exact: true }), 600);
  });
  await expect(page.locator('.cm-editor .cm-content')).toContainText('Ask for access on day one.', { timeout: 60_000 });
  await demo.point(page.locator('.cm-line', { hasText: 'Ask for access' }), 1500);
  await demo.say('On main the uncommitted line is still there: uncommitted work moves with you, whichever branch you switch to.', 4500);
  await switchTo(demo, BRANCH);
  await expect(page.locator('.cm-editor .cm-content')).toContainText('Ask for access on day one.', { timeout: 60_000 });
  await demo.point(page.locator('.cm-line', { hasText: 'Ask for access' }), 1500);
  await demo.say(`And back on ${BRANCH}, it is still exactly where it was. Nothing was lost on the way.`, 3500);
});

// ─── G06 / G07 ───────────────────────────────────────────────────────────────────────────────────

/** A project imported from a repository that has commits by two different authors. */
async function projectWithHistory(setup: Page): Promise<{ projectId: string; repo: string }> {
  const { repo } = await publishedProject(setup, 'Field Guide');
  teammatePushes(repo, 'main', 'Explain the review rule', ({ read, write }) => {
    write(
      'guide.adoc',
      read('guide.adoc')
        .replace('push often.', 'push often.\n\nOne reviewer approves every change before anyone merges it.')
        .replace('Install the tools and clone the repository.', 'Install the tools, then clone the repository.'),
    );
  });
  const projectId = await importRepo(setup, remoteFor(repo));
  return { projectId, repo };
}

test('G06 a real diff view: side by side or inline, highlighted', async ({ setup, record }) => {
  const { projectId } = await projectWithHistory(setup);

  const demo = await record({
    id: 'G06',
    title: 'Commit diff',
    summary:
      'A commit opens in a wide dialog: the changed files on the left, the file\'s diff on the right with AsciiDoc highlighting, side by side (scrolling together) or inline with changed words marked within the line. Author, date and hash share one compact row with the title.',
    lookFor: [
      'Side by side: both panes scroll together; changed words are marked inside changed lines.',
      'Inline: removed and added lines interleaved, word-level marks, the file\'s own highlighting kept.',
      'The commit\'s title, with its author, date and hash on one line beneath, and the layout toggle beside the file\'s path.',
    ],
  });
  const page = demo.page;
  await openFile(demo, projectId, 'guide.adoc');
  await gitAction(demo, 'History');
  const history = dialogTitled(page, 'Commit history');
  await expect(history.getByText('Explain the review rule')).toBeVisible({ timeout: 30_000 });
  await demo.click(history.getByText('Explain the review rule'));
  const diff = page.getByRole('dialog').filter({ has: page.getByTestId('commit-diff-facts') });
  await expect(diff.locator('.cm-mergeView')).toBeVisible({ timeout: 30_000 });
  await demo.say('The commit opens wide: changed files on the left, the diff on the right.', 3500);
  await demo.point(diff.getByTestId('commit-diff-facts'), 1500);
  await demo.say('The author, date and hash sit on one line under the title.', 3000);
  await demo.point(diff.locator('.cm-mergeView .cm-changedLine').first(), 1500);
  await demo.say('Side by side: the old text left, the new right. Ribbons join each change; removed words are struck through in red, added ones are green.', 4500);
  await demo.click(diff.getByRole('button', { name: 'Inline' }));
  await expect(diff.getByRole('button', { name: 'Inline' })).toHaveAttribute('aria-pressed', 'true');
  await demo.beat(800);
  await demo.point(diff.locator('.cm-changedLine, .cm-deletedChunk').first(), 1500);
  await demo.say('Inline: removed and added lines interleaved, still with AsciiDoc highlighting and word-level marks.', 5000);
  await demo.click(diff.getByRole('button', { name: 'Side by side' }));
  await demo.beat(1200);
  await demo.click(diff.getByRole('button', { name: 'Close' }));
  await demo.beat(800);
});

test('G07 clicking a blame entry opens that whole commit at this line', async ({ setup, record }) => {
  const { projectId } = await projectWithHistory(setup);
  // A second commit by the signed-in member, so the gutter shows their avatar on lines of different
  // dates (the first commit is theirs too) next to the initial of Rita, who is not a member.
  await setupOpen(setup, projectId, 'guide.adoc');
  await appendToLine(setup, 'push often.', ' Tag releases from main.');
  await setupCommit(setup, 'Mention release tags');

  const demo = await record({
    id: 'G07',
    title: 'Blame → commit',
    summary:
      'Blame is a checkbox in the editor settings, like its neighbours. The gutter shows each line\'s author with their avatar (or initial) and the date in a smaller, muted face. Clicking an entry opens the whole commit, with this file selected in a folder tree and the line in view.',
    lookFor: [
      'The Blame setting is a checkbox, like Soft wrap and Text preview.',
      'A member\'s avatar in the gutter, also on the lines of the first commit: "Initialize & publish" commits as the person who ran it. An initial for authors who are not members.',
      'Author and date read differently: the name in the text colour, the date smaller and muted, in the gutter, the commit header and history alike.',
      'Clicking an entry: the commit dialog opens with this file selected and the line scrolled into view.',
      'The commit\'s files are a folder tree on the left (or a flat list, via the toggle).',
    ],
  });
  const page = demo.page;
  await openFile(demo, projectId, 'guide.adoc');
  await demo.say('Who changed this line, and as part of what? Turn on blame from the editor settings.');
  await demo.click(page.getByRole('button', { name: 'Editor settings' }));
  const blame = page.getByRole('checkbox', { name: 'Blame' });
  await demo.point(blame, 1000);
  await demo.say('Blame is a checkbox, like the settings next to it.', 2500);
  await blame.check();
  await expect(blame).toBeChecked();
  await page.keyboard.press('Escape');
  const teammateEntry = page.locator('.cm-blame-gutter [aria-label*="by Rita Teammate"]').first();
  await expect(teammateEntry).toBeVisible({ timeout: 30_000 });
  await demo.say('Each line shows its last author and when — lines by different people stand apart.', 3500);
  const memberAvatar = page.locator('.cm-blame-gutter .cm-blame-avatar').first();
  await expect(memberAvatar).toBeVisible({ timeout: 30_000 });
  await demo.point(memberAvatar, 1500);
  await demo.say('A line committed by a project member shows that member\'s avatar, the first commit included: it belongs to whoever published the project…', 4500);
  await demo.point(page.locator('.cm-blame-gutter .cm-blame-initial').first(), 1500);
  await demo.say('…while an author who is not a member, like Rita, gets an initial.', 4000);
  await demo.point(page.locator('.cm-blame-gutter .cm-blame-date').first(), 1500);
  await demo.say('The name is in the text colour; the date is smaller and muted, so the two never run together.', 4000);
  await demo.point(teammateEntry, 1500);
  await demo.say('Click an entry…');
  await demo.click(teammateEntry);
  const diff = page.getByRole('dialog').filter({ has: page.getByTestId('commit-diff-facts') });
  await expect(diff.getByText('Explain the review rule')).toBeVisible({ timeout: 30_000 });
  await expect(diff.locator('.cm-mergeView')).toBeVisible({ timeout: 30_000 });
  await demo.point(diff.getByTestId('commit-diff-facts'), 1200);
  await demo.say('…and the whole commit opens: this file is selected and the clicked line is in view.', 4500);
  await demo.point(diff.getByTestId('commit-diff-facts').locator('time'), 1200);
  await demo.say('The header uses the same author and date styling as the gutter and the history.', 3500);
  const files = diff.getByRole('tree', { name: 'Changed files' });
  await demo.point(files, 1500);
  await demo.say('The commit\'s files are a folder tree on the left — the same list the commit dialog uses.', 3500);
  await demo.click(diff.getByRole('button', { name: 'Flat list' }));
  await demo.beat(1000);
  await demo.click(diff.getByRole('button', { name: 'Folder tree' }));
  await demo.beat(800);
});

// ─── G08 ─────────────────────────────────────────────────────────────────────────────────────────

/** How many reference pages the G08 setup deletes in one go, to show a discard of thousands of files. */
const REFERENCE_PAGES = 1500;

/**
 * A project imported from a repository holding `guide.adoc` and a `reference/` folder of
 * {@link REFERENCE_PAGES} pages spread over a few sub-folders. Never recorded.
 */
async function projectWithReferencePages(setup: Page): Promise<string> {
  const repo = freshRepoName('reference');
  const files: Record<string, string> = { 'guide.adoc': GUIDE };
  for (let index = 0; index < REFERENCE_PAGES; index += 1) {
    files[`reference/part-${index % 10}/page-${index}.adoc`] = `= Page ${index}\n\nReference text.\n`;
  }
  publishFiles(repo, files);
  return importRepo(setup, remoteFor(repo));
}

test('G08 discard uncommitted changes, even thousands of them', async ({ setup, record }) => {
  const projectId = await projectWithReferencePages(setup);

  const demo = await record({
    id: 'G08',
    title: 'Discard changes',
    summary:
      `The sync readout in the header is a real button (border, hover, a refresh icon) that checks for remote changes. Discard lists what it will throw away in the same file list the commit dialog uses — here an edit plus a deleted folder of ${REFERENCE_PAGES.toLocaleString('en')} pages — inside a dialog that stays within the window; then everything returns to its last committed state.`,
    lookFor: [
      'The readout looking and behaving like a button: hover, focus ring, the refresh icon.',
      'Discard stays disabled until the complete list of what will be lost is there; the list then never changes under you.',
      'What each file loses, beside the list.',
      'The discard dialog: bounded height, a visible scrollbar, a tree with the deleted folder.',
      'Numbered files in number order (page-0, page-10, page-20 …), not text order (page-10, page-100, page-1000 …).',
      'The edit reverting in place and the reference folder coming back.',
    ],
  });
  const page = demo.page;
  await openFile(demo, projectId, 'guide.adoc');
  const readout = page.getByRole('button', { name: /check for remote changes/ });
  await expect(readout).toBeVisible({ timeout: 30_000 });
  await demo.point(readout, 1500);
  await demo.say('The sync state in the header is a button: it has a border, a hover state and a refresh icon. Click it to check for remote changes.', 5000);
  await demo.click(readout);
  await demo.beat(1500);
  await demo.say('Make an edit you will regret…');
  await page.locator('.cm-line', { hasText: 'Install the tools' }).click();
  await page.keyboard.press('End');
  await demo.typeHere(' THIS SENTENCE IS A MISTAKE.');
  await expect(page.getByRole('button', { name: 'Commit', exact: true })).toBeEnabled({ timeout: 30_000 });
  await demo.say(`…and delete the whole reference folder: ${REFERENCE_PAGES.toLocaleString('en')} pages.`, 3500);
  await deleteTestFileNode(setup, projectId, await nodeIdOf(setup, projectId, 'reference'));
  await expect(page.getByTestId('tree-node-reference')).toBeHidden({ timeout: 30_000 });
  await gitAction(demo, 'Discard changes');
  const dialog = page.getByTestId('discard-dialog');
  await expect(dialog).toBeVisible();
  const list = dialog.getByRole('tree', { name: 'Files to discard' });
  await expect(list).toBeVisible({ timeout: 30_000 });
  // The server answers with the complete list; until then the dialog says it is checking.
  await demo.fastForward('the complete list of changes', async () => {
    await expect(dialog.getByRole('heading', { name: `Discard changes to ${(REFERENCE_PAGES + 1).toLocaleString('en')} files?` })).toBeVisible({
      timeout: 60_000,
    });
  });
  await demo.point(dialog.getByRole('heading').first(), 1200);
  await demo.say('Discard could not be pressed until this complete list was here. If anything changes from now on, the server refuses and shows the new list.', 6000);
  await demo.point(dialog.locator('.cm-editor').first(), 1200);
  await demo.say('Beside the list: exactly what the selected file loses.', 3500);
  await demo.click(dialog.getByRole('button', { name: 'Flat list' }));
  await demo.point(list, 800);
  await demo.say('As a flat list, all of them scroll inside the box; only the rows in view are drawn.', 4000);
  await list.focus();
  await page.keyboard.press('End');
  await demo.beat(1500);
  await page.keyboard.press('Home');
  await demo.beat(800);
  const firstNames = await list.evaluate((element) =>
    [...element.querySelectorAll('[data-testid="file-list-row"]')]
      .slice(0, 6)
      .map((row) => row.querySelector('span.truncate')?.textContent ?? ''),
  );
  await demo.point(list.getByTestId('file-list-row').nth(2), 1200);
  await demo.say(`Numbered files are in number order: ${firstNames.join(', ')} …`, 5500);
  await demo.click(dialog.getByRole('button', { name: 'Folder tree' }));
  await demo.say('As a tree, the deleted folder is one row you can open.', 3500);
  await demo.point(list.getByRole('treeitem', { name: /reference/ }).first(), 1500);
  await demo.click(dialog.getByRole('button', { name: 'Discard', exact: true }));
  await demo.fastForward('the discard to finish', async () => {
    // The dialog shows the lost text in editors of its own.
    await expect(dialog).toBeHidden({ timeout: 60_000 });
    await expect(page.locator('.cm-editor .cm-content')).not.toContainText('MISTAKE', { timeout: 60_000 });
    await expect(page.getByTestId('tree-node-reference')).toBeVisible({ timeout: 120_000 });
  });
  await demo.point(page.getByTestId('tree-node-reference'), 1500);
  await demo.say('The document is back to its committed text, and the reference folder is back with all its pages.', 4500);
});

// ─── G09 / G10 ───────────────────────────────────────────────────────────────────────────────────

/** Your rewrite of the workflow line — long on purpose, so the resolver has to wrap it. */
const LOCAL_LINE =
  'Always pull before you start, commit small changes with a message that says why, push often, and open the merge request as a draft so reviewers can follow along early.';

/** The teammate's rewrite of the same line, differing near its end. */
const TEAMMATE_LINE =
  'Pull every Monday before the stand-up, commit small changes with a message that says why, push often, and ask for a review only once the checks pass.';

/** The hand-merged line typed into the resolver's result. */
const MERGED_LINE =
  'Pull every Monday and before you start, commit small changes with a message that says why, push often, and open the merge request as a draft.';

/** The setup line both sides also rewrite, differently, so the G09 file has two conflicts. */
const INSTALL_LINE = 'Install the tools and clone the repository.';
/** Your version of {@link INSTALL_LINE}. */
const LOCAL_INSTALL_LINE = 'Install the tools with the package manager and clone the repository over SSH.';
/** The teammate's version of {@link INSTALL_LINE}. */
const TEAMMATE_INSTALL_LINE = 'Install the latest tools and clone the repository with its submodules.';

/** Replaces a whole line of the setup page's open editor with `text`. */
async function setupReplaceLine(setup: Page, lineText: string, text: string): Promise<void> {
  await setup.locator('.cm-line', { hasText: lineText }).click();
  await setup.keyboard.press('Home');
  await setup.keyboard.press('Shift+End');
  await setup.keyboard.type(text);
}

/** The second file of the G09 project, whose one rule both sides change. */
const STYLE_GUIDE = '= Style guide\n\nWrap lines at 80 characters.\n';

/**
 * A project with an unpushed local commit that rewrites what a teammate will also change: two lines of
 * `guide.adoc` and the rule in `style.adoc`.
 */
async function projectWithLocalCommit(setup: Page): Promise<{ projectId: string; repo: string }> {
  const repo = freshRepoName('field-guide');
  publishFiles(repo, { 'guide.adoc': GUIDE, 'style.adoc': STYLE_GUIDE });
  const projectId = await importRepo(setup, remoteFor(repo));
  await setupOpen(setup, projectId, 'guide.adoc');
  await setupReplaceLine(setup, INSTALL_LINE, LOCAL_INSTALL_LINE);
  await setupReplaceLine(setup, 'Pull before you start', LOCAL_LINE);
  await setupOpen(setup, projectId, 'style.adoc');
  await setupReplaceLine(setup, 'Wrap lines at 80', 'Write one sentence per line.');
  await setupCommit(setup, 'Stress pulling first');
  return { projectId, repo };
}

/** The teammate's commit: the same workflow line (and install line) rewritten differently, plus `more`. */
function teammateChangesTheSameLine(
  repo: string,
  more: (files: { read: (file: string) => string; write: (file: string, content: string) => void }) => void = () => undefined,
): void {
  teammatePushes(repo, 'main', 'Weekly instead of daily', (files) => {
    files.write(
      'guide.adoc',
      files
        .read('guide.adoc')
        .replace('Pull before you start, commit small changes, push often.', TEAMMATE_LINE)
        .replace(INSTALL_LINE, TEAMMATE_INSTALL_LINE),
    );
    more(files);
  });
}

/** How many chapter pages the G10 setup puts in conflict at once, to show the list at scale. */
const CHAPTER_PAGES = 240;

/** Path of chapter page `index`, spread over a few chapter folders. */
function chapterPage(index: number): string {
  return `chapters/chapter-${index % 6}/page-${String(index).padStart(3, '0')}.adoc`;
}

/**
 * A project imported from a repository holding `guide.adoc` and {@link CHAPTER_PAGES} chapter pages,
 * with an unpushed local commit that rewrites the workflow line and deletes the whole `chapters/`
 * folder. A teammate then edits every one of those pages, so the pull stops on hundreds of files at
 * once (each page modified on one side and deleted on the other). Never recorded.
 */
async function projectWithManyConflicts(setup: Page): Promise<{ projectId: string; repo: string }> {
  const repo = freshRepoName('chapters');
  const files: Record<string, string> = { 'guide.adoc': GUIDE };
  for (let index = 0; index < CHAPTER_PAGES; index += 1) {
    files[chapterPage(index)] = `= Page ${index}\n\nDraft text.\n`;
  }
  publishFiles(repo, files);
  const projectId = await importRepo(setup, remoteFor(repo));
  await setupOpen(setup, projectId, 'guide.adoc');
  await setupReplaceLine(setup, 'Pull before you start', LOCAL_LINE);
  await deleteTestFileNode(setup, projectId, await nodeIdOf(setup, projectId, 'chapters'));
  await setupCommit(setup, 'Stress pulling first; retire the chapter drafts');
  return { projectId, repo };
}

/** The teammate's side of {@link projectWithManyConflicts}: the workflow line plus every chapter page. */
function teammateEditsEveryChapter(repo: string): void {
  teammateChangesTheSameLine(repo, ({ read, write }) => {
    for (let index = 0; index < CHAPTER_PAGES; index += 1) {
      write(chapterPage(index), read(chapterPage(index)).replace('Draft text.', 'Reviewed text.'));
    }
  });
}

/** Waits (fast-forwarded) until the toolbar offers a pull — the background refresh noticed the remote moved. */
async function waitForPullOffer(demo: Narrator): Promise<void> {
  await demo.fastForward('the background refresh to notice the remote changed', async () => {
    await expect(demo.page.getByRole('button', { name: /pull available/i })).toBeVisible({ timeout: 60_000 });
  });
}

/** Pulls on camera until the pull stops on the conflict, then opens the conflict panel. */
async function pullIntoConflict(demo: Narrator): Promise<Locator> {
  const page = demo.page;
  await demo.click(page.getByRole('button', { name: /pull available/i }));
  const pull = dialogTitled(page, 'Pull from remote');
  await expect(pull.getByText('Weekly instead of daily')).toBeVisible({ timeout: 30_000 });
  await demo.click(pull.getByRole('button', { name: 'Pull', exact: true }));
  const resolve = page.getByRole('button', { name: 'Resolve conflicts' });
  await demo.fastForward('the pull to reach the conflict', async () => {
    await expect(resolve).toBeVisible({ timeout: 60_000 });
  });
  await demo.point(resolve);
  await demo.say('Both sides changed the same lines, so the pull pauses and asks you to decide.');
  const treeRow = page.getByTestId('tree-node-guide.adoc');
  await expect(treeRow.getByLabel(/conflict/i)).toBeVisible({ timeout: 15_000 });
  await demo.point(treeRow, 900);
  await demo.say('The file tree marks every conflicting file in red with an exclamation mark, too.', 3000);
  await demo.click(resolve);
  const panel = page.getByRole('dialog').filter({ has: page.getByText('Resolve conflicts') });
  // The list is windowed: with hundreds of files guide.adoc may sit outside the rows drawn, so wait
  // for the list itself rather than for one file name.
  await expect(panel.getByRole('tree', { name: 'Conflicting files' }).getByRole('treeitem').first()).toBeVisible({
    timeout: 30_000,
  });
  return panel;
}

test('G09 resolve a conflict in a three-way editor', async ({ setup, record }) => {
  const { projectId, repo } = await projectWithLocalCommit(setup);
  teammateChangesTheSameLine(repo, ({ read, write }) => {
    write('style.adoc', read('style.adoc').replace('80 characters', '100 characters'));
  });

  const demo = await record({
    id: 'G09',
    title: 'Three-way merge',
    summary:
      'Your unpushed commit and a teammate\'s push rewrote the same two lines. The resolver opens nearly full-screen beside the list of conflicting files: your version, the editable result and theirs, joined by ribbons in the gutters, with each conflict in its own colour in all three panes and the words that differ marked inside each line. Taking one side names the pane it takes from, and two buttons take a side for the entire file; it fits a 1440×900 window so only the panes scroll. Opening another file keeps a half-done merge.',
    lookFor: [
      'Leaving a half-done merge for the other file: nothing asks, the list says "unsaved merge", and it is all there on the way back.',
      'The file list on the left (the same list the commit dialog uses), the "2 files" progress and next/previous unresolved file.',
      'Ribbons in the two gutters joining each conflict to its counterpart in the result, staying attached while the panes scroll and lines wrap.',
      'Each conflict tinted its own colour in all three panes; the active one stronger, outlined everywhere at once.',
      'Inside each conflict only the words that differ are highlighted (removed words struck through in red, added ones green), not just whole lines.',
      'The toolbar: "Use yours" / "Use incoming" (the pane names) and "Mark resolved" with icon and label; "Keep both" with either order; "Conflict 1 of 2" opens the row, since its buttons act on that conflict only; the whole-file row above says "All yours" / "All incoming" with file icons.',
      'The gutter arrows taking a side for one conflict straight from beside it; Reset putting the conflict back.',
      'At 1440×900 the dialog itself does not scroll: title and buttons stay in view, only the panes scroll.',
      'Editing the result by hand, then Save merge and Complete.',
    ],
  });
  const page = demo.page;
  await openFile(demo, projectId, 'guide.adoc');
  await demo.say('You committed changes to two files locally. A teammate pushed different edits to the same lines.');
  await waitForPullOffer(demo);
  const panel = await pullIntoConflict(demo);
  await demo.point(panel.getByText('0 of 2 files resolved'), 1500);
  await demo.say('On the left: every conflicting file, how many are done, and buttons to jump between the ones left.', 4500);
  const details = panel.getByRole('region', { name: 'guide.adoc' });
  await demo.point(details.getByRole('group', { name: 'Whole file' }), 1200);
  await demo.say('"All yours" and "All incoming" settle the whole file at once. Or merge it conflict by conflict.', 3500);
  await demo.click(details.getByRole('button', { name: 'Open merge editor' }));
  const result = panel.getByRole('textbox', { name: /^Result/ });
  await expect(result).toBeVisible({ timeout: 30_000 });
  const yours = panel.getByRole('textbox', { name: /left pane, read-only/ });
  const incoming = panel.getByRole('textbox', { name: /right pane, read-only/ });
  await demo.say('Three panes, nearly full-screen, with the editor\'s AsciiDoc highlighting — and the file list still beside them.', 4500);
  await demo.beat(800);
  const layout = await panel.evaluate((dialog) => {
    const editors = [...dialog.querySelectorAll('.cm-editor')];
    // The dialog itself (or any ancestor inside it other than the panes and the file list) must not need to scroll.
    const outerScroll = [dialog, ...dialog.querySelectorAll('*')]
      .filter((element) => !element.closest('.cm-editor') && !element.closest('[role="tree"]'))
      .some((element) => {
        const style = getComputedStyle(element);
        return /(auto|scroll)/.test(style.overflowY) && element.scrollHeight > element.clientHeight + 1;
      });
    const box = dialog.getBoundingClientRect();
    return {
      panes: editors.length,
      wrapping: editors.filter((element) => element.querySelector('.cm-lineWrapping')).length,
      ribbons: dialog.querySelectorAll('[data-testid^="merge-connectors-"] path[data-hunk]').length,
      fits: box.top >= 0 && box.bottom <= window.innerHeight,
      outerScroll,
    };
  });
  await demo.say(
    layout.fits && !layout.outerScroll
      ? `At 1440×900 the whole resolver fits the window: only the panes scroll; ${layout.wrapping} of ${layout.panes} panes wrap long lines.`
      : `At 1440×900 the resolver does NOT fit: fits=${String(layout.fits)}, outer scroll=${String(layout.outerScroll)}.`,
    5000,
  );
  await demo.point(yours, 1200);
  await demo.say('Left: your version. Right: the incoming one. Middle: the result that will be saved, starting from the common ancestor.', 5000);
  await demo.point(panel.getByTestId('merge-connectors-left'), 1500);
  await demo.say(`Ribbons in the gutters join each conflict to the same place in the result — ${layout.ribbons} of them here — and each conflict keeps one colour in all three panes.`, 5500);
  await demo.point(result.locator('.cm-diff-removed').first(), 1500);
  await demo.say('In the result, the words either side removed are struck through in red, so a one-word change in a long line stands out.', 5000);
  await demo.point(incoming.locator('.cm-diff-added').first(), 1500);
  await demo.say('Words a side added are green in its own pane.', 3000);
  const toolbar = panel.getByRole('toolbar', { name: 'Conflict resolution' });
  await demo.point(toolbar.getByText('Conflict 1 of 2'), 1500);
  await demo.say('The toolbar counts what is left and steps between conflicts. "Use yours" and "Use incoming" name the pane they take from; "Keep both" takes both sides in either order, and Reset puts the conflict back.', 6000);
  await demo.point(toolbar.getByRole('button', { name: 'Use yours' }), 1000);
  await demo.point(toolbar.getByRole('button', { name: 'Use incoming' }), 1000);
  await demo.point(toolbar.getByRole('button', { name: 'Keep both' }), 1000);
  await demo.point(toolbar.getByRole('button', { name: 'Reset' }), 1000);
  await demo.point(toolbar.getByRole('button', { name: 'Mark resolved' }), 1000);
  const takeIncoming = panel.getByTestId('merge-connectors-right').getByRole('button', { name: 'Use incoming for conflict 1' });
  await demo.point(takeIncoming, 1200);
  await demo.say('Or take a side for one conflict straight from the arrow beside it.', 3000);
  await demo.click(takeIncoming);
  await expect(panel.getByText('1 conflict remaining')).toBeVisible({ timeout: 10_000 });
  const list = panel.getByRole('tree', { name: 'Conflicting files' });
  await demo.say('One of two is done. What if you look at another file now?', 3000);
  await demo.click(list.getByTitle('style.adoc', { exact: true }));
  await demo.point(list.getByText('unsaved merge'), 1500);
  await demo.say('Nothing is lost and nothing asks. The list says guide.adoc holds an unsaved merge.', 4500);
  await demo.say('Settle this file first: keep yours.', 2500);
  await demo.click(panel.getByRole('region', { name: 'style.adoc' }).getByRole('button', { name: 'All yours' }));
  await expect(panel.getByText('1 of 2 files resolved')).toBeVisible({ timeout: 30_000 });
  await demo.click(list.getByTitle('guide.adoc', { exact: true }));
  await expect(panel.getByText('1 conflict remaining')).toBeVisible({ timeout: 10_000 });
  await demo.say('Back in guide.adoc, the merge is where you left it: one conflict still to go.', 4500);
  await demo.say('Changed your mind? Reset puts the conflict back as it was.', 3000);
  await demo.click(toolbar.getByRole('button', { name: 'Reset' }));
  await expect(panel.getByText('2 conflicts remaining')).toBeVisible({ timeout: 10_000 });
  await demo.say('Back to two conflicts. Take yours for the first; for the second keep both, incoming first.', 4000);
  await demo.click(panel.getByTestId('merge-connectors-left').getByRole('button', { name: 'Use yours for conflict 1' }));
  await demo.click(toolbar.getByRole('button', { name: 'Next conflict' }));
  await demo.click(toolbar.getByRole('button', { name: 'Keep both' }));
  await demo.click(page.getByRole('menuitem', { name: 'Both, incoming first' }));
  await expect(panel.getByText('All conflicts resolved')).toBeVisible({ timeout: 10_000 });
  await demo.point(result.locator('.cm-line', { hasText: 'Pull every Monday' }), 1500);
  await demo.say('Both long lines are now in the result, the incoming one first. Merge them by hand.', 4000);
  // The two conflicting lines are the last in the file; wrapped rows make Home/End visual, so select
  // from the first one's start to the end of the document instead.
  await result.locator('.cm-line', { hasText: 'Pull every Monday' }).click({ position: { x: 3, y: 6 } });
  await page.keyboard.press('Home');
  await page.keyboard.press('Control+Shift+End');
  await demo.typeHere(`${MERGED_LINE}\n`, 14);
  await demo.click(panel.getByRole('button', { name: 'Save merge' }));
  const complete = panel.getByRole('button', { name: 'Complete' });
  await expect(complete).toBeEnabled({ timeout: 30_000 });
  await expect(panel.getByText('All 2 files resolved')).toBeVisible({ timeout: 30_000 });
  await demo.say('Every conflicted file is resolved — complete the pull.');
  await demo.click(complete);
  await demo.fastForward('the merge to complete', async () => {
    await expect(panel).toBeHidden({ timeout: 60_000 });
    await expect(page.locator('.cm-editor .cm-content')).toContainText('Pull every Monday and before you start', {
      timeout: 60_000,
    });
  });
  await expect(page.getByText('Pull paused — conflicts need resolving.')).toHaveCount(0);
  await expect(page.locator('.cm-editor .cm-content')).toContainText(LOCAL_INSTALL_LINE);
  await demo.say('The merged lines are in the document; push them when ready.', 3500);
});

test('G10 a teammate\'s push shows up within seconds; hundreds of conflicts; back out of the pull', async ({ setup, record }) => {
  const { projectId, repo } = await projectWithManyConflicts(setup);

  const demo = await record({
    id: 'G10',
    title: 'Live remote status, many conflicts & undo pull',
    summary:
      `A teammate pushes while the project is open. With no click, the background refresh (every 10 s, one per open repository however many people have it open) shows the incoming commit. The pull then conflicts in ${CHAPTER_PAGES + 1} files at once: the resolver lists them in the shared file list — windowed, flat or as a tree, with a progress count and next/previous unresolved file — inside a dialog that stays within the window. The pull is then backed out to the exact prior state.`,
    lookFor: [
      'The time between the teammate\'s push and the "to pull" readout — not cut from the video.',
      'That nothing was clicked in between.',
      `The conflict list at ${CHAPTER_PAGES + 1} files: the dialog keeps its size, the list scrolls inside it, "N of ${CHAPTER_PAGES + 1} files resolved" counts them all.`,
      'Next/previous unresolved file, the flat/tree switch, and the list moving on by itself after a file is resolved.',
      'Undo pull and the project afterwards — your version, untouched, even after resolving a file.',
    ],
  });
  const page = demo.page;
  await openFile(demo, projectId, 'guide.adoc');
  await demo.point(page.getByTestId('git-sync-readout'), 1200);
  await demo.say(`You have one unpushed commit: a rewritten line, and ${CHAPTER_PAGES} chapter drafts deleted. Now a teammate edits that line and every one of those drafts…`, 5000);
  teammateEditsEveryChapter(repo);
  const pushedAt = Date.now();
  await demo.say('…pushed. Nobody touches anything here; watch the header.', 1500);
  await expect(page.getByRole('button', { name: /pull available/i })).toBeVisible({ timeout: 30_000 });
  const seconds = Math.round((Date.now() - pushedAt) / 1000);
  await demo.point(page.getByTestId('git-sync-readout'), 1200);
  await demo.say(
    `Noticed ${seconds} s after the push, with no click. Open repositories refresh every 10 s — once per repository, not once per person.`,
    5500,
  );
  const panel = await pullIntoConflict(demo);
  const total = CHAPTER_PAGES + 1;
  await expect(panel.getByText(`0 of ${total} files resolved`)).toBeVisible({ timeout: 30_000 });
  await demo.point(panel.getByText(`0 of ${total} files resolved`), 1500);
  await demo.say(`${total} conflicting files. The dialog keeps its size: the list scrolls inside it, and only the rows in view are drawn.`, 5000);
  const list = panel.getByRole('tree', { name: 'Conflicting files' });
  await list.focus();
  await page.keyboard.press('End');
  await demo.beat(1500);
  await page.keyboard.press('Home');
  await demo.beat(800);
  await demo.click(panel.getByRole('button', { name: 'Folder tree' }));
  await demo.say('As a tree, the chapters fold into their folders.', 3000);
  await demo.beat(1200);
  await demo.click(panel.getByRole('button', { name: 'Flat list' }));
  await demo.point(panel.getByRole('button', { name: 'Next unresolved file' }), 1000);
  await demo.say('These buttons jump to the next or previous file still to resolve.', 3500);
  await demo.click(panel.getByRole('button', { name: 'Next unresolved file' }));
  await demo.click(panel.getByRole('button', { name: 'Next unresolved file' }));
  const current = panel.getByRole('region').filter({ has: page.getByRole('group', { name: 'Whole file' }) });
  await demo.point(current.getByRole('heading'), 1200);
  await demo.say('This page was edited on one side and deleted on the other: take one side for the whole file.', 4500);
  await demo.click(current.getByRole('button', { name: 'All incoming' }));
  await expect(panel.getByText(`1 of ${total} files resolved`)).toBeVisible({ timeout: 30_000 });
  await demo.say('Resolved — the count moves, and the next unresolved file is already open.', 4000);
  await demo.say('Not ready to deal with the rest now? Back out of the whole pull — the resolved file too.', 4000);
  await demo.click(panel.getByRole('button', { name: 'Undo pull' }));
  await demo.say('One file is resolved already, so it asks first.', 2500);
  await demo.click(panel.getByRole('button', { name: 'Throw it away and undo' }));
  const resolve = page.getByRole('button', { name: 'Resolve conflicts' });
  await demo.fastForward('the pull to be undone', async () => {
    await expect(panel).toBeHidden({ timeout: 60_000 });
    await expect(resolve).toHaveCount(0, { timeout: 60_000 });
  });
  await expect(page.getByText('Pull paused — conflicts need resolving.')).toHaveCount(0);
  await expect(page.getByTestId('tree-node-chapters')).toHaveCount(0);
  await demo.point(page.locator('.cm-line', { hasText: 'Always pull before you start' }));
  await demo.say('The project is exactly as it was before the pull: your commit, the drafts still deleted, nothing lost.', 4500);
});

// ─── G11 ─────────────────────────────────────────────────────────────────────────────────────────

test('G11 rotating the token verifies it first; disconnect', async ({ setup, record }) => {
  const { projectId, repo } = await publishedProject(setup, 'Field Guide');

  const demo = await record({
    id: 'G11',
    title: 'Rotate & disconnect',
    summary:
      'A new token is checked against the repository before it replaces the stored one: a wrong token is refused and the dialog keeps what was typed; a correct one is stored, the dialog closes by itself and the page confirms it. Disconnect then completes in about a second.',
    lookFor: [
      'The refusal message for a wrong token, directly above the buttons, with the typed value still in the field.',
      'The dialog closing on its own once the token works, and the confirmation line naming the new token\'s last characters.',
      'Disconnect finishing promptly.',
      'The connected provider and remote URL, shown in the section.',
      'The one-line ".gitignore" pointer with its "Open .gitignore" button in place of an ignore-patterns form.',
      'The rotate dialog dismissed with "Cancel", like Disconnect.',
    ],
  });
  const page = demo.page;
  await page.goto(`/dashboard/projects/${projectId}/settings?section=repository`);
  await expect(page.getByRole('button', { name: 'Disconnect' })).toBeVisible({ timeout: 30_000 });
  await demo.say('The Repository section of a connected project.', 2500);
  await demo.point(page.getByText(localRemoteUrl(repo), { exact: true }), 1500);
  await demo.say('It names the provider and the remote URL the project is connected to.', 3500);
  const openGitignore = page.getByRole('button', { name: 'Open .gitignore' });
  await demo.point(openGitignore, 1500);
  await demo.say('What git ignores is the project\'s own .gitignore: this opens it in the editor, an ordinary file you edit and commit.', 5000);
  await demo.say('This project has no .gitignore yet, so the button creates one at the root and opens it.', 4000);
  await demo.click(openGitignore);
  await expect(page.getByTestId('tree-node-.gitignore')).toBeVisible({ timeout: 30_000 });
  const gitignoreEditor = page.locator('.asciidoc-editor');
  const readOnlyBanner = page.getByText('This file is shown read-only');
  await expect(gitignoreEditor.and(page.locator('[data-collab-state="synced"]')).or(readOnlyBanner)).toBeVisible({
    timeout: 30_000,
  });
  if (await readOnlyBanner.isVisible()) {
    await demo.point(readOnlyBanner, 1500);
    await demo.say('It opens read-only: the .gitignore cannot be edited here.', 4500);
  } else {
    await demo.point(page.getByTestId('tree-node-.gitignore'), 1000);
    await demo.say('It is open in the editor like any other file. Type the patterns straight in.', 3500);
    await demo.click(page.locator('.cm-editor .cm-content'));
    await demo.typeHere('build/\n*.pdf\n', 60);
    await expect(page.getByRole('button', { name: 'Commit', exact: true })).toBeEnabled({ timeout: 30_000 });
    await demo.point(page.getByRole('button', { name: 'Commit', exact: true }), 1200);
    await demo.say('Git sees the new .gitignore as a change, committed like any other.', 3500);
  }
  await page.goto(`/dashboard/projects/${projectId}/settings?section=repository`);
  await expect(page.getByRole('button', { name: 'Disconnect' })).toBeVisible({ timeout: 30_000 });
  await demo.say('Back in the Repository section: now replace the stored token.', 2500);
  await demo.click(page.getByRole('button', { name: 'Rotate credential' }));
  const rotate = page.getByRole('dialog').filter({ has: page.getByText('New access token') });
  const field = rotate.getByLabel('New access token');
  await demo.point(rotate.getByRole('button', { name: 'Cancel', exact: true }), 900);
  await demo.say('First, a token that does not work.');
  await demo.type(field, 'expired-token-1234', 25);
  await demo.click(rotate.getByRole('button', { name: 'Rotate credential' }));
  const refusal = rotate.getByRole('alert');
  await expect(refusal).toBeVisible({ timeout: 30_000 });
  await demo.point(refusal, 1500);
  await demo.say(`Checked against the repository and refused: “${(await refusal.textContent()) ?? ''}”`, 5000);
  await expect(field).toHaveValue('expired-token-1234');
  await demo.point(field, 1500);
  await demo.say('The stored token is untouched, and the dialog keeps what you typed so you can fix it.', 4000);
  await demo.say('Now the right token.', 1500);
  await field.fill('');
  await demo.type(field, DEV_REMOTE_TOKEN, 25);
  await demo.click(rotate.getByRole('button', { name: 'Rotate credential' }));
  await expect(rotate).toBeHidden({ timeout: 30_000 });
  const updated = page.getByRole('status').filter({ hasText: 'Credential updated' });
  await expect(updated).toBeVisible();
  await demo.point(updated, 1500);
  await demo.say('This one works: the dialog closes by itself, and the page confirms the new token by its last characters.', 4500);
  await demo.say('Disconnecting removes the link to the remote; the project and its files stay.');
  await demo.click(page.getByRole('button', { name: 'Disconnect' }));
  const disconnect = page.getByRole('dialog').filter({ has: page.getByRole('button', { name: 'Disconnect' }) });
  await demo.beat(2000);
  const started = Date.now();
  await demo.click(disconnect.getByRole('button', { name: 'Disconnect' }));
  const disconnected = page.getByText('This project is not connected to a remote git repository.');
  await expect(disconnected).toBeVisible({ timeout: 30_000 });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  await demo.point(disconnected, 1200);
  await demo.say(`Disconnected in ${seconds} s. The project can be connected again at any time.`, 3500);
});

// ─── G12 ─────────────────────────────────────────────────────────────────────────────────────────

test('G12 a refused token holds Start import until something is edited; a click during the check is never lost', async ({ setup, record }) => {
  const projectId = await createProject(setup, `Errors ${Date.now().toString(36)}`);

  const demo = await record({
    id: 'G12',
    title: 'Errors keep your input',
    summary:
      'A mistyped token is refused by the pre-check and Start import is held after the refusal, so a doomed import is never queued. While the check runs the button stays enabled: a click then waits for the answer instead of being swallowed. Editing any looked-up field releases the hold, and nothing typed is cleared. A host outside the server\'s allowlist gets its own message naming the host. Every refusal appears in the same place, directly above the buttons.',
    lookFor: [
      'The refusal directly above the buttons, and Start import disabled after it.',
      'Every field keeping its value; fixing only the token and clicking Start import at once still starts the import.',
      'The blocked-host message — specific, naming the host and who can fix it — in the same place, with Initialize & publish held back.',
      'The held button\'s tooltip repeating that reason, not a generic "the repository refused them".',
    ],
  });
  const page = demo.page;
  await page.goto('/dashboard');
  await demo.say('What happens when something is wrong? First, a mistyped token.');
  await demo.click(page.getByRole('button', { name: 'Import from Git' }));
  const dialog = page.getByRole('dialog').filter({ has: page.getByText('Import a repository') });
  const start = dialog.getByRole('button', { name: 'Start import' });
  await selectProviderInDialog(dialog, 'github');
  await demo.type(dialog.getByLabel('Remote URL'), localRemoteUrl('handbook'));
  await demo.type(dialog.getByLabel('Access token'), 'dev-git-tokne', 30);
  const refusal = dialog.getByRole('alert');
  await expect(refusal).toBeVisible({ timeout: 20_000 });
  await demo.point(refusal, 1500);
  await demo.say(`Checked as soon as it is typed and refused, just above the buttons: “${(await refusal.textContent()) ?? ''}”`, 5000);
  await expect(start).toBeDisabled();
  await demo.point(start, 1500);
  await demo.say(`Start import is held now the check refused, and its tooltip says why: “${await tooltipText(page)}”`, 5500);
  await demo.point(dialog.getByLabel('Remote URL'), 900);
  await demo.point(dialog.getByLabel('Access token'), 900);
  await expect(dialog.getByLabel('Remote URL')).toHaveValue(localRemoteUrl('handbook'));
  await expect(dialog.getByLabel('Access token')).toHaveValue('dev-git-tokne');
  await demo.say('Provider, URL and token are all still there. Fix only the token, and click Start import straight away.', 4000);
  await dialog.getByLabel('Access token').fill('');
  await demo.type(dialog.getByLabel('Access token'), DEV_REMOTE_TOKEN, 30);
  await expect(start).toBeEnabled();
  await demo.click(start);
  await demo.say('The click lands while the token is still being checked: it waits for the answer, and the import starts.', 4000);
  await demo.fastForward('the import to finish', async () => {
    await page.waitForURL(/\/dashboard\/projects\/[^/?#]+$/, { timeout: 120_000 });
    await expect(page.getByTestId('tree-node-handbook.adoc')).toBeVisible({ timeout: 60_000 });
  });
  await demo.say('Imported, without retyping anything else.', 2500);

  await page.goto(`/dashboard/projects/${projectId}/settings?section=repository`);
  await demo.say('Next, a remote on a host the server is not allowed to reach.');
  await demo.click(page.getByRole('button', { name: 'Initialize & publish' }));
  const init = page.getByRole('dialog').filter({ has: page.getByText('Initialize a new repository') });
  await selectProviderInDialog(init, 'github');
  await demo.type(init.getByLabel('Remote URL'), 'https://git.internal.example/team/notes.git');
  await demo.type(init.getByLabel('Access token'), DEV_REMOTE_TOKEN, 20);
  const initRefusal = init.getByRole('alert');
  await expect(initRefusal).toContainText('not allowed', { timeout: 20_000 });
  await demo.point(initRefusal, 1500);
  await demo.say('It says exactly that — naming the host, and who can change it — in the same place above the buttons.', 4500);
  const publish = init.getByRole('button', { name: 'Initialize & publish', exact: true });
  await expect(publish).toBeDisabled();
  await demo.point(publish, 1500);
  await demo.say('And, like the refused token, it holds Initialize & publish until the URL changes. Nothing left the server.', 4500);
  await demo.say(`Hovering the held button gives the same reason: “${await tooltipText(page)}”`, 5500);
});

// ─── G13 ─────────────────────────────────────────────────────────────────────────────────────────

test('G13 provider select, Data Center token type, and a real connect', async ({ setup, record }) => {
  const projectId = await createProject(setup, `Providers ${Date.now().toString(36)}`);
  const repo = freshRepoName('providers');
  publishFiles(repo, { 'guide.adoc': GUIDE });

  const demo = await record({
    id: 'G13',
    title: 'Providers & Data Center',
    summary:
      'The connect dialog\'s provider select (the import and initialize dialogs share it). Bitbucket Data Center asks no separate server URL: the server is read from the clone URL, and a URL that is not a clone URL is explained beside the field. Instead of a hint to read, it asks which token you hold: a personal token reveals a required username field, a project or repository token asks for nothing more. No Data Center server exists locally, so the dialog is pointed at the local git server (which is not Bitbucket) to show a server refusal. Finally the local remote is connected as GitHub, for real: the project is linked to the branch and its files are kept.',
    lookFor: [
      'The select starting with no provider chosen, then four providers, each changing the URL placeholder, the token placeholder and the token guide link.',
      'Data Center: no server URL field; the "Token type" choice, defaulting to "Personal token (mine)" with "Your Bitbucket username".',
      'A browse URL (no /scm/) explained beside the Remote URL field once you leave it.',
      'The server refusal in the error region directly above the buttons; Connect held back, its tooltip giving the same reason.',
      'Connect succeeding: the dialog closes and the section shows Connected with the branch.',
    ],
  });
  const page = demo.page;
  await page.goto(`/dashboard/projects/${projectId}/settings?section=repository`);
  await expect(page.getByText('This project is not connected to a remote git repository.')).toBeVisible({ timeout: 30_000 });
  await demo.say('Connect an existing project to a remote repository.', 2500);
  await demo.click(page.getByRole('button', { name: 'Connect to a remote' }));
  const dialog = page.getByRole('dialog').filter({ has: page.getByText('Connect a remote repository') });
  await demo.point(dialog.getByText(/Links this project to a branch/), 1500);
  await demo.say('It says what it does: the project is linked to a branch, its files stay, and differences show as changes to commit and push.', 5000);
  const providers = dialog.getByRole('combobox', { name: 'Provider', exact: true });
  await demo.point(providers, 1200);
  await demo.say('The provider select — the same one the import and initialize dialogs use.', 3500);
  const startsWith = ((await providers.textContent()) ?? '').trim();
  await demo.say(
    /GitHub|GitLab|Bitbucket/.test(startsWith)
      ? `It starts on “${startsWith}”.`
      : `It starts with no provider chosen (“${startsWith}”), so nothing is assumed for a server it does not recognise.`,
    4500,
  );
  const remoteUrl = dialog.getByLabel('Remote URL');
  for (const name of ['GitHub', 'GitLab', 'Bitbucket Cloud']) {
    await providers.click();
    await page.getByRole('option', { name, exact: true }).click();
    await demo.point(remoteUrl, 700);
    await demo.say(`${name}: the URL example is “${(await remoteUrl.getAttribute('placeholder')) ?? ''}”, and the token guide is ${name}'s.`, 3200);
  }
  await selectProviderInDialog(dialog, 'bitbucket-datacenter');
  const tokenType = dialog.getByRole('group', { name: 'Token type' });
  await expect(tokenType).toBeVisible();
  await expect(dialog.getByLabel(/server url/i)).toHaveCount(0);
  await demo.point(remoteUrl, 1200);
  await demo.say('Bitbucket Data Center is self-hosted, but there is no server field: the server is read from the clone URL itself.', 4500);
  await demo.point(tokenType, 1500);
  await demo.say('And instead of a hint to read, one question: which token do you hold?', 3500);
  const username = dialog.getByLabel('Your Bitbucket username');
  await expect(username).toBeVisible();
  await demo.point(username, 1500);
  await demo.say('A personal token — the usual kind — needs its owner\'s username, so the field appears, required.', 4000);
  await demo.click(dialog.getByRole('radio', { name: 'Project or repository token' }));
  await expect(username).toHaveCount(0);
  await demo.say('A project or repository token signs in as itself: nothing more to fill in.', 3500);
  await demo.click(dialog.getByRole('radio', { name: 'Personal token (mine)' }));

  await demo.type(remoteUrl, 'https://bitbucket.example.com/projects/DOCS/repos/handbook', 22);
  await dialog.getByLabel('Access token').click();
  const urlProblem = dialog.getByText(/clone URL looks like/);
  await expect(urlProblem).toBeVisible();
  await demo.point(urlProblem, 1500);
  await demo.say('A browse URL has no /scm/ path to read the server from, so the field says what to paste instead — before anything is sent.', 5000);

  await demo.say('There is no Data Center server here. Point the dialog at the local git server instead, which is not Bitbucket.', 4500);
  await remoteUrl.fill('');
  await demo.type(remoteUrl, 'https://127.0.0.1:4020/scm/docs/handbook.git', 22);
  await expect(urlProblem).toHaveCount(0);
  await demo.type(dialog.getByLabel('Access token'), DEV_REMOTE_TOKEN, 25);
  await demo.type(dialog.getByLabel('Your Bitbucket username'), 'rita', 60);
  await dialog.getByLabel('Your Bitbucket username').blur();
  const refusal = dialog.getByRole('alert');
  const connect = dialog.getByRole('button', { name: 'Connect', exact: true });
  await expect(refusal).toContainText(/Bitbucket Data Center|not one this service may reach|reached|turned off/, { timeout: 45_000 });
  await demo.point(refusal, 1500);
  await demo.say(`The server is asked to identify itself first, and refuses just above the buttons: “${(await refusal.textContent()) ?? ''}”`, 6500);
  await demo.point(connect, 1200);
  await demo.say(`Connect is ${(await connect.isDisabled()) ? 'held back' : 'still enabled'} until the address changes.`, 3000);
  await demo.say(`Its tooltip gives the same reason: “${await tooltipText(page)}”`, 5500);

  await demo.say('To finish, connect for real: the local remote, as GitHub.', 3000);
  await selectProviderInDialog(dialog, 'github');
  await expect(tokenType).toHaveCount(0);
  await demo.say('The Data Center question is gone — and the username is never sent for GitHub.', 3500);
  await remoteUrl.fill('');
  await demo.type(remoteUrl, localRemoteUrl(repo), 22);
  await demo.click(connect);
  await demo.fastForward('the connect', async () => {
    await expect(dialog).toBeHidden({ timeout: 60_000 });
  });
  const connected = page.getByText('Connected', { exact: true });
  await expect(connected).toBeVisible({ timeout: 30_000 });
  await demo.point(connected, 1500);
  await demo.say('Connected, and the project\'s own files are unchanged: anything that differs from the branch now shows as a change to commit and push.', 5500);
});

// ─── G14 ─────────────────────────────────────────────────────────────────────────────────────────

test('G14 rotating a Data Center credential shows its own fields', async ({ setup, record }) => {
  const { projectId, repo } = await publishedProject(setup, 'Data Center');
  // No Bitbucket Data Center server is available locally, so the connection made above (to the local
  // remote) is relabelled as a Data Center connection directly in the dev database. The scene says so.
  const dataCenterRemote = `https://127.0.0.1:4020/scm/docs/${repo}.git`;
  runDevelopmentSql(
    `update "GitRepository" set provider = 'BITBUCKET_DATACENTER', "remoteUrl" = '${dataCenterRemote}' where "projectId" = '${projectId}'`,
  );
  runDevelopmentSql(
    `update "GitCredential" set provider = 'BITBUCKET_DATACENTER', "serverUrl" = 'https://127.0.0.1:4020', "accountUsername" = 'rita' where "projectId" = '${projectId}'`,
  );
  runDevelopmentSql(`update "GitRepositoryWebhook" set provider = 'BITBUCKET_DATACENTER' where "projectId" = '${projectId}'`);

  const demo = await record({
    id: 'G14',
    title: 'Rotate — provider fields',
    summary:
      'The rotate dialog of a Bitbucket Data Center connection: the token placeholder names an HTTP access token, and the same "Token type" choice as the connect dialogs decides whether a username is needed. There is no Data Center server locally, so this connection was relabelled as Data Center in the dev database before recording, pointing at the local git server; the new token is therefore refused with the "not Bitbucket Data Center" wording, in the error region above the buttons, and the stored credential is left alone.',
    lookFor: [
      'The "HTTP access token" placeholder (GitHub\'s dialog in G11 says "Personal access token").',
      'The "Token type" choice and the required "Your Bitbucket username" field (absent from the GitHub rotate dialog in G11).',
      'The refusal directly above the buttons, ending "The current credential is unchanged."; the dialog stays open with what was typed.',
    ],
  });
  const page = demo.page;
  await page.goto(`/dashboard/projects/${projectId}/settings?section=repository`);
  await expect(page.getByRole('button', { name: 'Rotate credential' })).toBeVisible({ timeout: 30_000 });
  await demo.say('A project connected to a Bitbucket Data Center server (staged in the database: there is no such server here).', 4500);
  await demo.click(page.getByRole('button', { name: 'Rotate credential' }));
  const rotate = page.getByRole('dialog').filter({ has: page.getByText('New access token') });
  const tokenField = rotate.getByLabel('New access token');
  await demo.point(tokenField, 1500);
  await demo.say(`The token field names what Data Center issues: “${(await tokenField.getAttribute('placeholder')) ?? ''}”.`, 4000);
  await demo.point(rotate.getByRole('group', { name: 'Token type' }), 1500);
  const username = rotate.getByLabel('Your Bitbucket username');
  await demo.say('The same question as when connecting: which token is it? A personal token needs its owner\'s username.', 4500);
  await demo.type(rotate.getByLabel('New access token'), DEV_REMOTE_TOKEN, 25);
  await demo.type(username, 'rita', 60);
  await demo.click(rotate.getByRole('button', { name: 'Rotate credential' }));
  const refusal = rotate.getByRole('alert');
  await demo.fastForward('the server check', async () => {
    await expect(refusal).toBeVisible({ timeout: 60_000 });
  });
  await demo.point(refusal, 1500);
  await demo.say(`“${(await refusal.textContent()) ?? ''}”`, 6500);
  await demo.say('The local server is not Bitbucket, so the token is not stored; the dialog keeps what was typed.', 4000);
  await expect(username).toHaveValue('rita');
  const cancel = rotate.getByRole('button', { name: 'Cancel', exact: true });
  await demo.point(cancel, 1200);
  await demo.say('Cancel leaves the stored credential as it was, the same word as every other dialog.', 3500);
  await demo.click(cancel);
  await expect(rotate).toBeHidden();
});

// ─── G15 ─────────────────────────────────────────────────────────────────────────────────────────

test('G15 live updates: polling with its reason, then a teammate\'s push arriving', async ({ setup, record }) => {
  const { projectId, repo } = await publishedProject(setup, 'Field Guide');

  const demo = await record({
    id: 'G15',
    title: 'Live updates indicator',
    summary:
      'The Repository settings say how remote changes reach the project: instantly through a provider webhook, or by periodic checks with the reason. Locally webhooks are off (no public URL is configured), and the page says so from the first moment after connecting. A teammate then pushes and the periodic refresh picks it up with no click; a clean pull brings it into the open document.',
    lookFor: [
      'The indicator right after connecting: "Instant updates are not enabled on this server", with no reload and no claim that they are being set up.',
      'The time from the teammate\'s push to "pull available" — not cut from the video.',
      'The pulled paragraph appearing in the open document.',
    ],
  });
  const page = demo.page;
  await page.goto(`/dashboard/projects/${projectId}/settings?section=repository`);
  const indicator = page.getByText(/Remote changes (arrive instantly|are checked periodically)/);
  await expect(indicator).toBeVisible({ timeout: 30_000 });
  await demo.point(indicator, 1800);
  await expect(indicator).toContainText('Instant updates are not enabled on this server');
  await demo.say(`Right after connecting: “${(await indicator.textContent()) ?? ''}”`, 5500);
  await demo.say('Webhooks are off here because no public address is configured, and the page says so at once.', 4500);
  await demo.say('With a public address configured, the server registers a push webhook and this reads “arrive instantly”.', 4500);
  await openFile(demo, projectId, 'guide.adoc');
  await demo.say('Now a teammate pushes a new section while the document is open…', 3000);
  teammatePushes(repo, 'main', 'Add a section on releases', ({ read, write }) => {
    write('guide.adoc', `${read('guide.adoc')}\n== Releases\n\nTag every release from main.\n`);
  });
  const pushedAt = Date.now();
  await demo.say('…pushed. Nothing is clicked here; watch the header.', 1500);
  const pull = page.getByRole('button', { name: /pull available/i });
  await expect(pull).toBeVisible({ timeout: 60_000 });
  const seconds = Math.round((Date.now() - pushedAt) / 1000);
  await demo.point(page.getByTestId('git-sync-readout'), 1200);
  await demo.say(`Noticed ${seconds} s after the push by the periodic check.`, 3500);
  await demo.click(pull);
  const dialog = dialogTitled(page, 'Pull from remote');
  await expect(dialog.getByText('Add a section on releases')).toBeVisible({ timeout: 30_000 });
  await demo.say('The incoming commit, before anything changes.', 2500);
  await demo.click(dialog.getByRole('button', { name: /^Pull$/ }));
  await demo.fastForward('the pull to finish', async () => {
    await expect(page.locator('.cm-editor .cm-content')).toContainText('Tag every release from main.', { timeout: 60_000 });
  });
  await demo.point(page.locator('.cm-line', { hasText: 'Tag every release' }), 1500);
  await demo.say('The teammate\'s section is in the open document.', 3000);
});

// ─── G16 ─────────────────────────────────────────────────────────────────────────────────────────

test('G16 a failed commit leaves the staging area as it was', async ({ setup, record }) => {
  const repo = freshRepoName('manual');
  publishFiles(repo, { 'guide.adoc': GUIDE, 'docs/install.adoc': '= Install\n\nRun the installer.\n' });
  const projectId = await importRepo(setup, remoteFor(repo));
  await setupOpen(setup, projectId, 'guide.adoc');
  await appendToLine(setup, 'Install the tools', ' Ask for access on day one.');
  await createTestFile(setup, projectId, await nodeIdOf(setup, projectId, 'docs'), 'troubleshooting.adoc');
  await expect.poll(() => workingTreeStatus(projectId), { timeout: 30_000 }).toContain('guide.adoc');
  const before = workingTreeStatus(projectId);
  // A lock on the branch ref, as a concurrent git process would hold: `git add` still works, the
  // commit itself fails. Removed again before the successful retry.
  const branchLock = path.join(STORAGE_ROOT, projectId, '.git', 'refs', 'heads', 'main.lock');

  const demo = await record({
    id: 'G16',
    title: 'Failed commit',
    summary:
      'A commit that git refuses after staging (here: a lock on the branch, as another git process would hold) used to leave the selected files staged. Now the staging area is put back exactly as it was: the dialog stays open with the error, the change list is unchanged, and the retry commits normally.',
    lookFor: [
      'The error shown inline; the dialog, message and selection kept.',
      'The new file still "N" (new), not "A" (added) — and git\'s own status before and after, read out.',
      'The retry succeeding once the lock is gone.',
    ],
  });
  const page = demo.page;
  await openFile(demo, projectId, 'guide.adoc');
  await demo.say('One edited file and one new file. Commit only the new one.', 3000);
  await gitAction(demo, 'Commit');
  const dialog = page.getByRole('dialog').filter({ has: page.getByText('Commit changes') });
  const list = dialog.getByTestId('pending-changes-list');
  await expect(list.getByText('troubleshooting.adoc')).toBeVisible({ timeout: 30_000 });
  await demo.click(list.getByRole('checkbox', { name: 'guide.adoc' }));
  await demo.point(list.getByText('New', { exact: true }).first(), 1200);
  await demo.say('The new file is marked N: nothing is staged yet.', 3000);
  writeFileSync(branchLock, '');
  await demo.say('Meanwhile another git process holds a lock on the branch, so git will refuse the commit.', 4000);
  await demo.type(dialog.getByLabel('Commit message'), 'Add troubleshooting page');
  await demo.click(dialog.getByRole('button', { name: 'Commit', exact: true }));
  const alert = dialog.getByRole('alert');
  await expect(alert).toBeVisible({ timeout: 30_000 });
  await demo.point(alert, 1500);
  await demo.say(`Refused: “${(await alert.textContent()) ?? ''}” The dialog, message and selection stay.`, 4500);
  const after = workingTreeStatus(projectId);
  await demo.say(
    before === after
      ? `git status before the attempt: ${before.split('\n').join(' · ')}. After: identical — the file it staged was unstaged again.`
      : `git status changed! Before: ${before.split('\n').join(' · ')}. After: ${after.split('\n').join(' · ')}.`,
    6500,
  );
  await demo.click(dialog.getByRole('button', { name: 'Cancel' }));
  await gitAction(demo, 'Commit');
  await expect(list.getByText('troubleshooting.adoc')).toBeVisible({ timeout: 30_000 });
  await demo.point(list.getByText('troubleshooting.adoc'), 1500);
  await demo.say('Reopened: the same two changes, the new file still untracked — not left staged.', 4000);
  rmSync(branchLock, { force: true });
  await demo.say('The lock is released. Try again.', 2500);
  await demo.click(list.getByRole('checkbox', { name: 'guide.adoc' }));
  await demo.type(dialog.getByLabel('Commit message'), 'Add troubleshooting page');
  await demo.click(dialog.getByRole('button', { name: 'Commit', exact: true }));
  await expect(dialog).toBeHidden({ timeout: 30_000 });
  await demo.say('Committed. Only the edit to guide.adoc is still pending.', 3000);
});

// ─── G17 ─────────────────────────────────────────────────────────────────────────────────────────

// Needs the API restarted with ASCIIDOCOLLAB_GIT_USER_DATACENTER_SERVERS=disabled (the worker reads the
// same variable) and with no self-hosted host on ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS, since any such
// host counts as an approved Data Center server and keeps the option available. Only recorded when
// DEMO_DATACENTER_DISABLED=1 says the stack was started that way.
if (process.env.DEMO_DATACENTER_DISABLED === '1') test('G17 an administrator turned off Data Center servers by URL', async ({ record }) => {
  const demo = await record({
    id: 'G17',
    title: 'Data Center turned off',
    summary:
      'Recorded with the API restarted with ASCIIDOCOLLAB_GIT_USER_DATACENTER_SERVERS=disabled and an egress allowlist of only github.com, gitlab.com and bitbucket.org (the dev stack also allowlists 127.0.0.1, which would count as an approved server). The dialog asks the server which providers it offers before anything is typed: Bitbucket Data Center is listed, so its absence is explained, but cannot be chosen — there is no form to fill in for a connection that cannot work. (When an administrator has approved specific Data Center servers, the option stays available with a note saying only those can be reached.)',
    lookFor: [
      'The provider select listing "Bitbucket Data Center (turned off on this server)", disabled.',
      'Selecting it is impossible, so no Data Center fields ever appear.',
    ],
  });
  const page = demo.page;
  await page.goto('/dashboard');
  await demo.say('On this server an administrator has turned off Data Center servers named by URL.', 4000);
  await demo.click(page.getByRole('button', { name: 'Import from Git' }));
  const dialog = page.getByRole('dialog').filter({ has: page.getByText('Import a repository') });
  const providers = dialog.getByRole('combobox', { name: 'Provider', exact: true });
  await demo.point(providers, 1500);
  await providers.click();
  const option = page.getByRole('option', { name: /Bitbucket Data Center/ });
  await expect(option).toHaveText(/Bitbucket Data Center/);
  const disabled = await option.isDisabled();
  await demo.say(
    disabled
      ? `Before anything is typed, the select already says so: “${(await option.textContent()) ?? ''}”, and it cannot be picked.`
      : 'Data Center is offered because an administrator approved specific servers; only those can be reached.',
    5500,
  );
  await page.keyboard.press('Escape');
  if (disabled) {
    await expect(dialog.getByRole('group', { name: 'Token type' })).toHaveCount(0);
    await demo.say('So there are no Data Center fields to fill in for a connection that could never work.', 4000);
  }
});
