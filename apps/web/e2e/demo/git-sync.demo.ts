import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { createAdocFile, waitCollabSynced } from '../helpers/editor';
import { clickGitAction, fillRemoteCredentialsInDialog, initializeViaUi, type GitTestRemoteConfig } from '../helpers/git';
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
  return { configured: true, remoteUrl: localRemoteUrl(repo), token: DEV_REMOTE_TOKEN, provider: 'github', accountUsername: '' };
}

/**
 * Imports `repo` in the unrecorded setup page. Unlike the shared e2e `importViaUi`, this waits for
 * the token check to finish before clicking Start import: a click made while the check is about to
 * start is swallowed (see the open finding on G12), which would stall the setup.
 */
async function importRepo(setup: Page, remote: GitTestRemoteConfig): Promise<string> {
  await setup.goto('/dashboard');
  await setup.getByRole('button', { name: 'Import from Git' }).click();
  const dialog = setup.getByRole('dialog').filter({ has: setup.getByText('Import a repository') });
  await fillRemoteCredentialsInDialog(dialog, remote);
  await expect(dialog.getByText(/Token accepted/)).toBeVisible({ timeout: 30_000 });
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
  await clickGitAction(setup, 'Commit…', { timeout: 60_000 });
  const dialog = setup.getByRole('dialog').filter({ has: setup.getByText('Commit changes') });
  await expect(dialog.getByTestId('pending-change-row').first()).toBeVisible({ timeout: 30_000 });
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
      'The provider picker: four providers, each with its own URL placeholder and token guide.',
      'The status line under the branch field while the token is checked, then "Token accepted. 3 branches found."',
      'The branch field turning into a searchable list with the default branch pre-selected.',
      'Filtering the list by typing, then importing.',
    ],
  });
  const page = demo.page;
  await page.goto('/dashboard');
  await demo.say('Import a repository the team already keeps on a git server.');
  await demo.click(page.getByRole('button', { name: 'Import from Git' }));
  const dialog = page.getByRole('dialog').filter({ has: page.getByText('Import a repository') });
  await expect(dialog).toBeVisible();
  const providers = dialog.getByRole('radiogroup', { name: 'Git hosting provider' });
  await demo.point(providers, 1200);
  await demo.say('First the provider: GitHub, GitLab, Bitbucket Cloud or Bitbucket Data Center. The local test server stands in for GitHub.', 4500);
  await demo.click(providers.getByRole('radio', { name: 'GitHub' }));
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
  await expect(dialog.getByRole('option')).toHaveCount(1);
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
  await history.getByLabel('Filter by').selectOption('author');
  await demo.type(history.getByLabel('Filter commits'), 'omar');
  await expect(list.getByRole('option').first()).toContainText('Omar Reviewer', { timeout: 20_000 });
  await demo.say('Or filter by author: only Omar\'s commits remain, still paged as you scroll.', 4000);
});

// ─── G03 ─────────────────────────────────────────────────────────────────────────────────────────

/** A project imported from a repository with folders and a `.gitignore`, then changed in every way. */
async function projectWithAssortedChanges(setup: Page): Promise<string> {
  const repo = freshRepoName('manual');
  publishFiles(repo, {
    '.gitignore': 'drafts/\n*.pdf\n',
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
  return projectId;
}

test('G03 commit dialog: tree or flat list, colours per kind, ignored files', async ({ setup, record }) => {
  const projectId = await projectWithAssortedChanges(setup);

  const demo = await record({
    id: 'G03',
    title: 'Changes to commit',
    summary:
      'The commit dialog with modified, deleted, renamed and new files across folders: a rename made in the file tree is one R row (old → new), a flat list or a folder tree using the file tree\'s icons, a coloured letter badge per kind of change, per-folder checkboxes, and a collapsed "Ignored files" section.',
    lookFor: [
      'Letter badge + colour per kind (M modified, D deleted, U untracked/new, R renamed).',
      'The file-tree rename shown as ONE row, R, docs/faq.adoc → docs/questions.adoc (hover title), not D + U.',
      'Flat list vs folder tree toggle; the same file icons as the project tree.',
      'A folder checkbox selecting or clearing everything under it (with a partial state).',
      'The collapsed Ignored files section, loaded only when opened.',
      'The list is windowed (only visible rows are drawn), so thousands of changed files stay fast.',
    ],
  });
  const page = demo.page;
  await openFile(demo, projectId, 'guide.adoc');
  await demo.say('Several files changed: one edited, one deleted, one renamed in the file tree, two created.');
  await gitAction(demo, 'Commit…');
  const dialog = page.getByRole('dialog').filter({ has: page.getByText('Commit changes') });
  const list = dialog.getByTestId('pending-changes-list');
  await expect(list.getByText('troubleshooting.adoc')).toBeVisible({ timeout: 30_000 });
  await demo.say('Every change, with a coloured letter for its kind — the colour is never the only cue.', 4000);
  for (const label of ['Modified', 'Deleted', 'Untracked']) {
    await demo.point(list.getByTitle(label).first(), 1100);
  }
  const renamedRow = list.getByTitle('docs/faq.adoc → docs/questions.adoc');
  await expect(renamedRow).toBeVisible({ timeout: 10_000 });
  await demo.point(list.getByTitle('Renamed').first(), 1200);
  await demo.point(renamedRow, 1500);
  await demo.say(
    `faq.adoc was renamed in the file tree: ${await list.getByTitle('Renamed').count()} row, marked R, from the old path to the new — not a deletion plus a new file.`,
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
  await demo.click(dialog.getByRole('button', { name: 'Flat list' }));
  await demo.say('Back to the flat list: the selection is kept.', 2500);
  const ignored = dialog.getByRole('button', { name: /^Ignored files/ });
  await demo.point(ignored, 1000);
  await demo.say('Files git ignores are kept out of the way, in a collapsed section loaded only when opened.', 4000);
  await demo.click(ignored);
  await expect(dialog.getByRole('list', { name: 'Ignored files' })).toContainText('drafts/', { timeout: 20_000 });
  await demo.point(dialog.getByRole('list', { name: 'Ignored files' }), 1500);
  await demo.say('The drafts folder matches the repository\'s .gitignore, so it is never committed.', 4000);
  await demo.type(dialog.getByLabel('Commit message'), 'Reorganise the docs');
  await demo.click(dialog.getByRole('button', { name: 'Commit', exact: true }));
  await expect(dialog).toBeHidden({ timeout: 30_000 });
  await demo.say('Committed only the selected files.', 2500);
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
      'The one primary action (here Commit…) and the readout "1 to push".',
      'The Git actions menu: each action with an icon, hints such as "Last checked …".',
    ],
  });
  const page = demo.page;
  await openFile(demo, projectId, 'guide.adoc');
  await demo.say('The editor at 1440 px wide, with an unpushed commit and an uncommitted edit.', 3500);
  await demo.point(page.getByRole('button', { name: 'Switch branch' }), 1200);
  await demo.say('All git state lives in one group: the branch…', 2500);
  await demo.point(page.getByTestId('git-sync-readout'), 1200);
  await demo.say('…the sync readout — one commit to push…', 2500);
  await demo.point(page.getByRole('button', { name: 'Commit…' }), 1200);
  await demo.say('…and only the most relevant action as a button. Commit comes first while there are edits.', 4000);
  await demo.click(page.getByRole('button', { name: 'Git actions' }));
  await expect(page.getByRole('menuitem', { name: 'History' })).toBeVisible();
  await demo.say('Everything else is one click away in the Git actions menu.', 3500);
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
  const confirm = page.getByRole('button', { name: 'Switch anyway' });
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
  const { projectId } = await publishedProject(setup, 'Field Guide');

  const demo = await record({
    id: 'G05',
    title: 'Warnings & Commit state',
    summary:
      'Commit is disabled (with a tooltip saying why) until something changed and enables by itself after an edit. Switching branches with an open document and uncommitted work shows one warning that names the open documents and states exactly what happens to them — confirmed in one step, never "close and try again".',
    lookFor: [
      'The disabled Commit button and its tooltip text.',
      'Commit becoming enabled on its own after typing — no reopening.',
      'The warning naming each open document and who has it open, and the concrete consequence.',
      'One "Switch anyway" and the switch lands; the uncommitted line comes back on the way back.',
    ],
  });
  const page = demo.page;
  await openFile(demo, projectId, 'guide.adoc');
  const commit = page.getByRole('button', { name: 'Commit…' });
  await expect(commit).toBeDisabled({ timeout: 30_000 });
  await demo.point(commit, 1500);
  const hint = await commit.locator('xpath=..').getAttribute('title');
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
  await demo.click(page.getByRole('menuitem', { name: 'New branch…', exact: true }));
  const newBranch = dialogTitled(page, 'New branch');
  await demo.type(newBranch.getByLabel('Branch name'), 'rewrite-intro');
  await demo.click(newBranch.getByRole('button', { name: 'Create branch' }));
  await expect(newBranch).toBeHidden({ timeout: 30_000 });
  await confirmSwitch(demo, 'rewrite-intro', async (dialog) => {
    await demo.point(dialog.getByRole('heading').first(), 800);
    await demo.say('One warning covers both conditions, and it names what is affected:', 3000);
    await demo.point(dialog.getByRole('list', { name: 'Documents open for live editing' }), 2000);
    await demo.say('“guide.adoc — open by you” (other people are named). Above it, what happens: the edit is shelved, pinned to an undo point and reapplied; open documents change live.', 7000);
    await demo.point(dialog.getByText(/uncommitted/i).first(), 2500);
  });
  await demo.point(page.getByRole('button', { name: 'Switch branch' }), 1200);
  await demo.say('Switched in one step — and the uncommitted edit came along to the new branch.', 3500);
  await expect(page.locator('.cm-editor .cm-content')).toContainText('Ask for access on day one.', { timeout: 30_000 });
  await demo.point(page.locator('.cm-line', { hasText: 'Ask for access' }), 1500);
  await switchTo(demo, 'main', async (dialog) => {
    await demo.say('Switching back asks the same way; confirm once.', 3000);
    await demo.point(dialog.getByRole('button', { name: 'Switch anyway' }), 600);
  });
  await demo.say('On main the draft is set aside, not lost: it travels with the branch it was made on.', 4000);
  await switchTo(demo, 'rewrite-intro');
  await expect(page.locator('.cm-editor .cm-content')).toContainText('Ask for access on day one.', { timeout: 60_000 });
  await demo.point(page.locator('.cm-line', { hasText: 'Ask for access' }), 1500);
  await demo.say('And back on rewrite-intro, the uncommitted line is exactly where it was.', 3500);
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
      'One compact header row (title · author · date · hash · layout toggle · close).',
    ],
  });
  const page = demo.page;
  await openFile(demo, projectId, 'guide.adoc');
  await gitAction(demo, 'History');
  const history = dialogTitled(page, 'Commit history');
  await expect(history.getByText('Explain the review rule')).toBeVisible({ timeout: 30_000 });
  await demo.click(history.getByText('Explain the review rule'));
  const diff = page.getByRole('dialog').filter({ has: page.getByTestId('commit-diff-header') });
  await expect(diff.locator('.cm-mergeView')).toBeVisible({ timeout: 30_000 });
  await demo.say('The commit opens wide: changed files on the left, the diff on the right.', 3500);
  await demo.point(diff.getByTestId('commit-diff-header'), 1500);
  await demo.say('Title, author, date and hash share one compact row.', 3000);
  await demo.point(diff.locator('.cm-mergeView .cm-changedLine').first(), 1500);
  await demo.say('Side by side: the old text left, the new right, in sync, with the changed words marked.', 4500);
  await demo.click(diff.getByRole('button', { name: 'Inline' }));
  await expect(diff.getByRole('button', { name: 'Inline' })).toHaveAttribute('aria-pressed', 'true');
  await demo.beat(800);
  await demo.point(diff.locator('.cm-changedLine, .cm-deletedChunk').first(), 1500);
  await demo.say('Inline: removed and added lines interleaved, still with AsciiDoc highlighting and word-level marks.', 5000);
  await demo.click(diff.getByRole('button', { name: 'Side by side' }));
  await demo.beat(1200);
  await demo.click(diff.getByTestId('commit-diff-header').getByRole('button', { name: 'Close' }));
  await demo.beat(800);
});

test('G07 clicking a blame entry opens that whole commit at this line', async ({ setup, record }) => {
  const { projectId } = await projectWithHistory(setup);

  const demo = await record({
    id: 'G07',
    title: 'Blame → commit',
    summary:
      'The blame gutter shows each line\'s author and date. Clicking an entry opens the whole commit, with this file selected and the line in view.',
    lookFor: [
      'Blame gutter readability (author, relative date).',
      'Clicking an entry: the commit dialog opens with this file selected and the line scrolled into view.',
      'Other files of the same commit are one click away in the left list.',
    ],
  });
  const page = demo.page;
  await openFile(demo, projectId, 'guide.adoc');
  await demo.say('Who changed this line, and as part of what? Turn on blame from the editor settings.');
  await demo.click(page.getByRole('button', { name: 'Editor settings' }));
  await demo.click(page.getByRole('button', { name: 'Blame' }));
  await page.keyboard.press('Escape');
  const teammateEntry = page.locator('.cm-blame-gutter [aria-label*="by Rita Teammate"]').first();
  await expect(teammateEntry).toBeVisible({ timeout: 30_000 });
  await demo.say('Each line shows its last author and when — lines by different people stand apart.', 3500);
  await demo.point(teammateEntry, 1500);
  await demo.say('Click an entry…');
  await demo.click(teammateEntry);
  const diff = page.getByRole('dialog').filter({ has: page.getByTestId('commit-diff-header') });
  await expect(diff.getByText('Explain the review rule')).toBeVisible({ timeout: 30_000 });
  await expect(diff.locator('.cm-mergeView')).toBeVisible({ timeout: 30_000 });
  await demo.point(diff.getByTestId('commit-diff-header'), 1200);
  await demo.say('…and the whole commit opens: this file is selected and the clicked line is in view.', 4500);
  await demo.point(diff.getByRole('list', { name: 'Changed files' }), 1500);
  await demo.say('The commit\'s other files are listed on the left.', 3000);
});

// ─── G08 ─────────────────────────────────────────────────────────────────────────────────────────

test('G08 discard uncommitted changes', async ({ setup, record }) => {
  const { projectId } = await publishedProject(setup, 'Field Guide');

  const demo = await record({
    id: 'G08',
    title: 'Discard changes',
    summary: 'Makes an edit, then throws it away, returning the document to its last committed state.',
    lookFor: [
      'Discard appearing in the Git actions menu as soon as the edit reaches git — no reload.',
      'The confirmation dialog and the open document reverting in place.',
    ],
  });
  const page = demo.page;
  await openFile(demo, projectId, 'guide.adoc');
  await demo.say('Make an edit you will regret.');
  await page.locator('.cm-line', { hasText: 'Install the tools' }).click();
  await page.keyboard.press('End');
  await demo.typeHere(' THIS SENTENCE IS A MISTAKE.');
  await expect(page.getByRole('button', { name: 'Commit…' })).toBeEnabled({ timeout: 30_000 });
  await demo.point(page.getByTestId('git-sync-readout'), 1200);
  await demo.say('The header picks up the change by itself.');
  await gitAction(demo, 'Discard changes');
  const dialog = page.getByRole('dialog').filter({ has: page.getByText(/Discard changes to/) });
  await expect(dialog).toBeVisible();
  await demo.say('Confirm putting the changed files back to their last commit.', 3000);
  await demo.click(dialog.getByRole('button', { name: 'Discard', exact: true }));
  await demo.fastForward('the discard to finish', async () => {
    await expect(page.locator('.cm-editor .cm-content')).not.toContainText('MISTAKE', { timeout: 60_000 });
  });
  await demo.say('The document is back to its committed text.', 3000);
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

/** A project with an unpushed local commit that rewrites the line a teammate will also change. */
async function projectWithLocalCommit(setup: Page): Promise<{ projectId: string; repo: string }> {
  const { projectId, repo } = await publishedProject(setup, 'Field Guide');
  await setupOpen(setup, projectId, 'guide.adoc');
  await setup.locator('.cm-line', { hasText: 'Pull before you start' }).click();
  await setup.keyboard.press('Home');
  await setup.keyboard.press('Shift+End');
  await setup.keyboard.type(LOCAL_LINE);
  await setupCommit(setup, 'Stress pulling first');
  return { projectId, repo };
}

function teammateChangesTheSameLine(repo: string): void {
  teammatePushes(repo, 'main', 'Weekly instead of daily', ({ read, write }) => {
    write('guide.adoc', read('guide.adoc').replace('Pull before you start, commit small changes, push often.', TEAMMATE_LINE));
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
  await demo.click(pull.getByRole('button', { name: 'Pull anyway' }));
  const resolve = page.getByRole('button', { name: 'Resolve conflicts' });
  await demo.fastForward('the pull to reach the conflict', async () => {
    await expect(resolve).toBeVisible({ timeout: 60_000 });
  });
  await demo.point(resolve);
  await demo.say('Both sides changed the same line, so the pull pauses and asks you to decide.');
  await demo.click(resolve);
  const panel = page.getByRole('dialog').filter({ has: page.getByText('Resolve conflicts') });
  await expect(panel.getByText('guide.adoc')).toBeVisible({ timeout: 30_000 });
  return panel;
}

test('G09 resolve a conflict in a three-way editor', async ({ setup, record }) => {
  const { projectId, repo } = await projectWithLocalCommit(setup);
  teammateChangesTheSameLine(repo);

  const demo = await record({
    id: 'G09',
    title: 'Three-way merge',
    summary:
      'Your unpushed commit and a teammate\'s push rewrote the same long line. The resolver opens nearly full-screen in three panes — your version, the editable result, theirs — unscrolled, with long lines wrapped, fitting a 1440×900 window so only the panes scroll; AsciiDoc highlighting, per-conflict buttons, next/previous navigation and a running count.',
    lookFor: [
      'Width and readability: three highlighted panes, the result in the middle.',
      'The panes open at the left edge (":toc:", "Install" not clipped); the measured horizontal scroll is read out.',
      'Long conflicting lines wrap in all three panes, so the part that differs (near the end) is visible.',
      'At 1440×900 the dialog itself does not scroll: title and buttons stay in view, only the panes scroll.',
      'The toolbar: "N conflicts remaining", previous/next, Accept left/right, Left then right, Right then left, Ignore.',
      'Editing the result by hand, then Save merge and Complete.',
    ],
  });
  const page = demo.page;
  await openFile(demo, projectId, 'guide.adoc');
  await demo.say('You committed a change locally. A teammate pushed a different edit to the same line.');
  await waitForPullOffer(demo);
  const panel = await pullIntoConflict(demo);
  await demo.say('Keep your version, take theirs, or open the merge editor.', 3000);
  await demo.click(panel.getByRole('button', { name: 'Edit merge…' }));
  const result = panel.getByRole('textbox', { name: 'Result (editable)' });
  await expect(result).toBeVisible({ timeout: 30_000 });
  await demo.say('Three panes, nearly full-screen, with the editor\'s AsciiDoc highlighting.', 3500);
  await demo.beat(800);
  const layout = await panel.evaluate((dialog) => {
    const scrollers = [...dialog.querySelectorAll('.cm-scroller')];
    const editors = [...dialog.querySelectorAll('.cm-editor')];
    // The dialog itself (or any ancestor inside it other than the panes) must not need to scroll.
    const outerScroll = [dialog, ...dialog.querySelectorAll('*')]
      .filter((element) => !element.closest('.cm-editor'))
      .some((element) => {
        const style = getComputedStyle(element);
        return /(auto|scroll)/.test(style.overflowY) && element.scrollHeight > element.clientHeight + 1;
      });
    const box = dialog.getBoundingClientRect();
    return {
      panes: editors.length,
      maxScrollLeft: Math.max(0, ...scrollers.map((element) => element.scrollLeft)),
      wrapping: editors.filter((element) => element.querySelector('.cm-lineWrapping')).length,
      horizontalOverflow: scrollers.filter((element) => element.scrollWidth > element.clientWidth + 1).length,
      fits: box.top >= 0 && box.bottom <= window.innerHeight,
      outerScroll,
    };
  });
  await demo.point(panel.getByRole('textbox', { name: /ours, read-only/ }).locator('.cm-line').first(), 1200);
  await demo.say(
    `Measured as it opened: horizontal scroll ${layout.maxScrollLeft} px, so ":toc:" and "Install" start at the left edge; ${layout.wrapping} of ${layout.panes} panes wrap long lines (${layout.horizontalOverflow} need a horizontal scrollbar).`,
    6500,
  );
  await demo.say(
    layout.fits && !layout.outerScroll
      ? 'At 1440×900 the whole resolver fits the window: only the panes scroll, the title and the buttons stay put.'
      : `At 1440×900 the resolver does NOT fit: fits=${String(layout.fits)}, outer scroll=${String(layout.outerScroll)}.`,
    5000,
  );
  await demo.point(panel.getByRole('textbox', { name: /ours, read-only/ }), 1500);
  await demo.say('Left: your version. Right: the teammate\'s. Both read-only.', 3000);
  await demo.point(result, 1500);
  await demo.say('Middle: the result that will be saved. It starts from the common ancestor and is editable.', 4500);
  const toolbar = panel.getByRole('toolbar', { name: 'Conflict resolution' });
  await demo.point(toolbar.getByText('1 conflict remaining'), 1500);
  await demo.say('The toolbar counts what is left and steps between conflicts.', 3000);
  await demo.click(toolbar.getByRole('button', { name: 'Next conflict' }));
  await demo.point(toolbar.getByRole('button', { name: 'Left then right' }), 1200);
  await demo.say('Per conflict: accept left, accept right, keep both in either order, or ignore it.', 4000);
  await demo.click(toolbar.getByRole('button', { name: 'Right then left' }));
  await expect(toolbar.getByText('All conflicts resolved')).toBeVisible({ timeout: 10_000 });
  await demo.point(result.locator('.cm-line', { hasText: 'Pull every Monday' }), 1500);
  await demo.say('Both long lines are now in the result, theirs first, each wrapped so the whole sentence is readable. Merge them by hand.', 5000);
  // The two conflicting lines are the last in the file; wrapped rows make Home/End visual, so select
  // from the first one's start to the end of the document instead.
  await result.locator('.cm-line', { hasText: 'Pull every Monday' }).click({ position: { x: 3, y: 6 } });
  await page.keyboard.press('Home');
  await page.keyboard.press('Control+Shift+End');
  await demo.typeHere(`${MERGED_LINE}\n`, 14);
  await demo.click(panel.getByRole('button', { name: 'Save merge' }));
  const complete = panel.getByRole('button', { name: 'Complete' });
  await expect(complete).toBeEnabled({ timeout: 30_000 });
  await demo.say('Every conflicted file is resolved — complete the pull.');
  await demo.click(complete);
  await demo.fastForward('the merge to complete', async () => {
    await expect(panel).toBeHidden({ timeout: 60_000 });
    await expect(page.locator('.cm-editor .cm-content')).toContainText('Pull every Monday and before you start', {
      timeout: 60_000,
    });
  });
  await expect(page.getByText('Pull paused — conflicts need resolving.')).toHaveCount(0);
  await demo.say('The merged line is in the document; push it when ready.', 3500);
});

test('G10 a teammate\'s push shows up within seconds; back out of a conflicted pull', async ({ setup, record }) => {
  const { projectId, repo } = await projectWithLocalCommit(setup);

  const demo = await record({
    id: 'G10',
    title: 'Live remote status & undo pull',
    summary:
      'A teammate pushes while the project is open. With no click, the background refresh (every 10 s, one per open repository however many people have it open) shows the incoming commit. The pull then conflicts, and is backed out to the exact prior state.',
    lookFor: [
      'The time between the teammate\'s push and the "to pull" readout — not cut from the video.',
      'That nothing was clicked in between.',
      'Undo pull and the document afterwards — your version, untouched.',
    ],
  });
  const page = demo.page;
  await openFile(demo, projectId, 'guide.adoc');
  await demo.point(page.getByTestId('git-sync-readout'), 1200);
  await demo.say('You have one unpushed commit. Now a teammate pushes a change to the same line…', 3500);
  teammateChangesTheSameLine(repo);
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
  await demo.say('Not ready to deal with this now? Back out of the whole pull.');
  await demo.click(panel.getByRole('button', { name: 'Undo pull' }));
  const resolve = page.getByRole('button', { name: 'Resolve conflicts' });
  await demo.fastForward('the pull to be undone', async () => {
    await expect(panel).toBeHidden({ timeout: 60_000 });
    await expect(resolve).toHaveCount(0, { timeout: 60_000 });
  });
  await expect(page.getByText('Pull paused — conflicts need resolving.')).toHaveCount(0);
  await demo.point(page.locator('.cm-line', { hasText: 'Always pull before you start' }));
  await demo.say('The project is exactly as it was before the pull: your commit, nothing lost.', 4000);
});

// ─── G11 ─────────────────────────────────────────────────────────────────────────────────────────

test('G11 rotating the token verifies it first; disconnect', async ({ setup, record }) => {
  const { projectId } = await publishedProject(setup, 'Field Guide');

  const demo = await record({
    id: 'G11',
    title: 'Rotate & disconnect',
    summary:
      'A new token is checked against the repository before it replaces the stored one: a wrong token is refused and the dialog keeps what was typed; a correct one is stored. Disconnect then completes in about a second.',
    lookFor: [
      'The refusal message for a wrong token, with the typed value still in the field.',
      'The success line naming the new token\'s last characters.',
      'Disconnect finishing promptly.',
    ],
  });
  const page = demo.page;
  await page.goto(`/dashboard/projects/${projectId}/settings?section=repository`);
  await expect(page.getByRole('button', { name: 'Disconnect' })).toBeVisible({ timeout: 30_000 });
  await demo.say('The Repository section of a connected project. Replace the stored token.', 3500);
  await demo.click(page.getByRole('button', { name: 'Rotate credential' }));
  const rotate = page.getByRole('dialog').filter({ has: page.getByText('New access token') });
  const field = rotate.getByLabel('New access token');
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
  await field.fill('');
  await demo.type(field, DEV_REMOTE_TOKEN, 25);
  await demo.click(rotate.getByRole('button', { name: 'Rotate credential' }));
  const updated = rotate.getByText(/Credential updated/);
  await expect(updated).toBeVisible({ timeout: 30_000 });
  await demo.point(updated, 1200);
  await demo.say('This one works, so it replaces the old token — confirmed by its last characters.', 4000);
  await demo.click(rotate.getByRole('button', { name: 'Close' }));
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

test('G12 a refused token holds Start import until something is edited; a blocked host says so', async ({ setup, record }) => {
  const projectId = await createProject(setup, `Errors ${Date.now().toString(36)}`);

  const demo = await record({
    id: 'G12',
    title: 'Errors keep your input',
    summary:
      'A mistyped token is refused by the pre-check, and Start import stays disabled while the check runs and after it refused — so a doomed import is never queued. Editing any looked-up field releases it, and nothing typed is cleared. A host outside the server\'s allowlist gets its own message naming the host, and holds the submit the same way.',
    lookFor: [
      'Start import disabled while "Checking the token…" is shown, and still disabled after the refusal.',
      'Every field keeping its value; fixing only the token re-enables Start import once it is accepted.',
      'The blocked-host message — specific, naming the host and who can fix it — with Initialize & publish held back.',
    ],
  });
  const page = demo.page;
  await page.goto('/dashboard');
  await demo.say('What happens when something is wrong? First, a mistyped token.');
  await demo.click(page.getByRole('button', { name: 'Import from Git' }));
  const dialog = page.getByRole('dialog').filter({ has: page.getByText('Import a repository') });
  const start = dialog.getByRole('button', { name: 'Start import' });
  await demo.click(dialog.getByRole('radiogroup', { name: 'Git hosting provider' }).getByRole('radio', { name: 'GitHub' }));
  await demo.type(dialog.getByLabel('Remote URL'), localRemoteUrl('handbook'));
  await demo.type(dialog.getByLabel('Access token'), 'dev-git-tokne', 30);
  const status = dialog.locator('[id$="-lookup-status"]');
  const sawCheckingDisabled = await status
    .getByText('Checking the token')
    .waitFor({ timeout: 3000 })
    .then(async () => start.isDisabled())
    .catch(() => null);
  await expect(status).not.toContainText('Checking', { timeout: 20_000 });
  await expect(status).not.toBeEmpty();
  await demo.point(status, 1500);
  await demo.say(`Checked as soon as it is typed and refused: “${(await status.textContent()) ?? ''}”`, 5000);
  await expect(start).toBeDisabled();
  await demo.point(start, 1500);
  await demo.say(
    sawCheckingDisabled === true
      ? 'Start import was disabled while the check ran, and stays disabled now it refused: an import that cannot succeed is never queued.'
      : 'Start import stays disabled now the check refused: an import that cannot succeed is never queued.',
    5000,
  );
  await demo.point(dialog.getByLabel('Remote URL'), 900);
  await demo.point(dialog.getByLabel('Access token'), 900);
  await expect(dialog.getByLabel('Remote URL')).toHaveValue(localRemoteUrl('handbook'));
  await expect(dialog.getByLabel('Access token')).toHaveValue('dev-git-tokne');
  await demo.say('Provider, URL and token are all still there. Fix only the token: one keystroke releases the hold.', 4000);
  await dialog.getByLabel('Access token').fill('');
  await demo.type(dialog.getByLabel('Access token'), DEV_REMOTE_TOKEN, 30);
  await expect(dialog.getByText(/Token accepted/)).toBeVisible({ timeout: 20_000 });
  await expect(start).toBeEnabled();
  await demo.point(start, 1200);
  await demo.say('Accepted — the branches load and Start import is enabled again. Import.', 3500);
  await demo.click(start);
  await demo.fastForward('the import to finish', async () => {
    await page.waitForURL(/\/dashboard\/projects\/[^/?#]+$/, { timeout: 120_000 });
    await expect(page.getByTestId('tree-node-handbook.adoc')).toBeVisible({ timeout: 60_000 });
  });
  await demo.say('Imported, without retyping anything else.', 2500);

  await page.goto(`/dashboard/projects/${projectId}/settings?section=repository`);
  await demo.say('Next, a remote on a host the server is not allowed to reach.');
  await demo.click(page.getByRole('button', { name: 'Initialize & publish' }));
  const init = page.getByRole('dialog').filter({ has: page.getByText('Initialize a new repository') });
  await demo.click(init.getByRole('radiogroup', { name: 'Git hosting provider' }).getByRole('radio', { name: 'GitHub' }));
  await demo.type(init.getByLabel('Remote URL'), 'https://git.internal.example/team/notes.git');
  await demo.type(init.getByLabel('Access token'), DEV_REMOTE_TOKEN, 20);
  const initStatus = init.locator('[id$="-lookup-status"]');
  await expect(initStatus).toContainText('not allowed', { timeout: 20_000 });
  await demo.point(initStatus, 1500);
  await demo.say('It says exactly that — naming the host, and who can change it.', 4000);
  const publish = init.getByRole('button', { name: 'Initialize & publish', exact: true });
  await expect(publish).toBeDisabled();
  await demo.point(publish, 1500);
  await demo.say('And, like the refused token, it holds Initialize & publish until the URL changes. Nothing left the server.', 4500);
});

// ─── G13 ─────────────────────────────────────────────────────────────────────────────────────────

test('G13 provider picker and Bitbucket Data Center fields', async ({ setup, record }) => {
  const projectId = await createProject(setup, `Providers ${Date.now().toString(36)}`);
  const repo = freshRepoName('providers');
  publishFiles(repo, { 'guide.adoc': GUIDE });

  const demo = await record({
    id: 'G13',
    title: 'Providers & Data Center',
    summary:
      'The connect dialog\'s provider picker (the import and initialize dialogs share it). Bitbucket Data Center adds an Account username and a Data Center server URL; pasting a /scm/ clone URL pre-fills the server. No Data Center server exists locally, so the dialog is pointed at the local git server (which is not Bitbucket) and at a loopback name to show two of the server refusals, then the local remote is connected as GitHub — which exposes an open bug: the link is saved but git status fails, so the page still reads "not connected".',
    lookFor: [
      'Four providers, each changing the URL placeholder, the token placeholder and the token guide link.',
      'Data Center only: the "Data Center server URL" and "Account username" fields, with their hints.',
      'The server field filling itself from a pasted /scm/ URL, including a context path, and following the URL until edited.',
      'The refusal wording: "didn\'t identify itself as Bitbucket Data Center", then "address is not one this service may reach"; Connect held back.',
      'Switching to GitHub drops the Data Center fields; the token is accepted and Connect is enabled.',
      'OPEN BUG shown at the end: Connect is saved (201) but the page keeps saying "not connected" because git status fails with 500.',
    ],
  });
  const page = demo.page;
  await page.goto(`/dashboard/projects/${projectId}/settings?section=repository`);
  await expect(page.getByText('This project is not connected to a remote git repository.')).toBeVisible({ timeout: 30_000 });
  await demo.say('Connect an existing project to a remote repository.', 2500);
  await demo.click(page.getByRole('button', { name: 'Connect to a remote' }));
  const dialog = page.getByRole('dialog').filter({ has: page.getByText('Connect a remote repository') });
  const providers = dialog.getByRole('radiogroup', { name: 'Git hosting provider' });
  await demo.point(providers, 1200);
  await demo.say('The provider picker — the same one the import and initialize dialogs use.', 3500);
  const remoteUrl = dialog.getByLabel('Remote URL');
  for (const name of ['GitHub', 'GitLab', 'Bitbucket Cloud']) {
    await demo.click(providers.getByRole('radio', { name, exact: true }));
    await demo.point(remoteUrl, 700);
    await demo.say(`${name}: the URL example is “${(await remoteUrl.getAttribute('placeholder')) ?? ''}”, and the token guide is ${name}'s.`, 3200);
  }
  await demo.click(providers.getByRole('radio', { name: 'Bitbucket Data Center', exact: true }));
  const server = dialog.getByLabel('Data Center server URL');
  const username = dialog.getByLabel('Account username');
  await expect(server).toBeVisible();
  await demo.point(server, 1500);
  await demo.say('Bitbucket Data Center is self-hosted, so the dialog also asks where the server is…', 3500);
  await demo.point(username, 1500);
  await demo.say('…and, for a personal HTTP access token, whose it is. A project or repository token leaves it blank.', 4500);
  await demo.type(remoteUrl, 'https://bitbucket.example.com/bitbucket/scm/DOCS/handbook.git', 22);
  await expect(server).toHaveValue('https://bitbucket.example.com/bitbucket');
  await demo.point(server, 1800);
  await demo.say('Paste a clone URL and the server fills itself in — the context path (/bitbucket) included.', 4500);

  await demo.say('There is no Data Center server here. Point the dialog at the local git server instead, which is not Bitbucket.', 4500);
  await remoteUrl.fill('');
  await demo.type(remoteUrl, 'https://127.0.0.1:4020/scm/docs/handbook.git', 22);
  await expect(server).toHaveValue('https://127.0.0.1:4020');
  await demo.point(server, 1200);
  await demo.type(dialog.getByLabel('Access token'), DEV_REMOTE_TOKEN, 25);
  await demo.type(username, 'rita', 60);
  const status = dialog.locator('[id$="-lookup-status"]');
  const connect = dialog.getByRole('button', { name: 'Connect', exact: true });
  await expect(status).toContainText(/Bitbucket Data Center|not one this service may reach|reached|turned off/, { timeout: 45_000 });
  await demo.point(status, 1500);
  await demo.say(`The server is asked to identify itself first: “${(await status.textContent()) ?? ''}”`, 6000);
  await demo.point(connect, 1200);
  await demo.say(`Connect is ${(await connect.isDisabled()) ? 'held back' : 'still enabled'} until the address changes.`, 3000);

  await demo.say('A name that resolves to this machine is refused before anything is sent to it.', 3500);
  await remoteUrl.fill('');
  await demo.type(remoteUrl, 'https://localhost:4020/scm/docs/handbook.git', 22);
  await expect(server).toHaveValue('https://localhost:4020');
  await remoteUrl.blur();
  await expect(status).toContainText(/not one this service may reach|identify itself|reached|turned off/, { timeout: 45_000 });
  await demo.point(status, 1500);
  await demo.say(`“${(await status.textContent()) ?? ''}”`, 6000);

  await demo.say('To finish, connect for real: the local remote, as GitHub.', 3000);
  await demo.click(providers.getByRole('radio', { name: 'GitHub', exact: true }));
  await expect(server).toHaveCount(0);
  await expect(username).toHaveCount(0);
  await demo.say('The Data Center fields are gone — and their values are never sent for GitHub.', 3500);
  await remoteUrl.fill('');
  await demo.type(remoteUrl, localRemoteUrl(repo), 22);
  await remoteUrl.blur();
  await expect(dialog.getByText(/Token accepted/)).toBeVisible({ timeout: 30_000 });
  await demo.point(dialog.getByText(/Token accepted/), 1200);
  await expect(connect).toBeEnabled();
  const connectResponse = page.waitForResponse((response) => response.url().endsWith('/git/connect'));
  const statusResponse = page.waitForResponse(
    (response) => response.url().endsWith('/git/status') && response.request().method() === 'GET',
  );
  await demo.click(connect);
  const connectReply = await connectResponse;
  const connected = connectReply.status();
  const statusAfter = await statusResponse;
  await expect(dialog).toBeHidden({ timeout: 30_000 });
  const disconnect = page.getByRole('button', { name: 'Disconnect' });
  if (await disconnect.isVisible({ timeout: 10_000 }).catch(() => false)) {
    await demo.point(page.getByText('Connected', { exact: true }), 1500);
    await demo.say('Connected.', 2500);
    return;
  }
  // The connect call succeeds, but the section reads the connection back from git status, which
  // fails for a project that has no working tree yet. Shown as it is; recorded as an open bug.
  const statusBody = await statusAfter.text();
  await demo.point(page.getByText('This project is not connected to a remote git repository.'), 1800);
  await demo.say(
    `BUG: the connect was saved (HTTP ${connected}), but reading git status back fails (HTTP ${statusAfter.status()}: ${statusBody.slice(0, 90)}), so the page still says "not connected".`,
    7500,
  );
  await page.reload();
  await expect(page.getByText('This project is not connected to a remote git repository.')).toBeVisible({ timeout: 30_000 });
  await demo.point(page.getByText('This project is not connected to a remote git repository.'), 1500);
  await demo.say('Still the same after a reload: Connect stores the link but never creates the project\'s working tree. Recorded as an open finding.', 6000);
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
      'The rotate dialog of a Bitbucket Data Center connection: the stored server is shown read-only and the account username field is offered. There is no Data Center server locally, so this connection was relabelled as Data Center in the dev database before recording, pointing at the local git server; the new token is therefore refused with the "not Bitbucket Data Center" wording, and the stored credential is left alone.',
    lookFor: [
      'The stored "Data Center server URL", read-only, with the hint saying how to change servers.',
      'The "Account username" field and its hint (absent from the GitHub rotate dialog in G11).',
      'The refusal ending "The current credential is unchanged."',
    ],
  });
  const page = demo.page;
  await page.goto(`/dashboard/projects/${projectId}/settings?section=repository`);
  await expect(page.getByRole('button', { name: 'Rotate credential' })).toBeVisible({ timeout: 30_000 });
  await demo.say('A project connected to a Bitbucket Data Center server (staged in the database: there is no such server here).', 4500);
  await demo.click(page.getByRole('button', { name: 'Rotate credential' }));
  const rotate = page.getByRole('dialog').filter({ has: page.getByText('New access token') });
  const server = rotate.getByLabel('Data Center server URL');
  await expect(server).toHaveValue('https://127.0.0.1:4020');
  await demo.point(server, 1500);
  await demo.say(
    `The server the connection uses is shown, read-only (${(await server.getAttribute('readonly')) === null ? 'editable!' : 'not editable'}): a new token is checked against it, and changing servers means reconnecting.`,
    5500,
  );
  const username = rotate.getByLabel('Account username');
  await demo.point(username, 1500);
  await demo.say('A Data Center personal token needs its owner\'s username, so the field is offered here too.', 4000);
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
});

// ─── G15 ─────────────────────────────────────────────────────────────────────────────────────────

test('G15 live updates: polling with its reason, then a teammate\'s push arriving', async ({ setup, record }) => {
  const { projectId, repo } = await publishedProject(setup, 'Field Guide');

  const demo = await record({
    id: 'G15',
    title: 'Live updates indicator',
    summary:
      'The Repository settings say how remote changes reach the project: instantly through a provider webhook, or by periodic checks with the reason. Locally webhooks are off (no public URL is configured): right after connecting it reads "Setting up instant updates from the provider" until the worker\'s first sweep, and only after a reload "Instant updates are not enabled on this server". A teammate then pushes and the periodic refresh picks it up with no click; a clean pull brings it into the open document.',
    lookFor: [
      'The indicator right after connecting ("Setting up instant updates…"), then after a reload ("not enabled on this server").',
      'The time from the teammate\'s push to "pull available" — not cut from the video.',
      'The pulled paragraph appearing in the open document.',
    ],
  });
  const page = demo.page;
  await page.goto(`/dashboard/projects/${projectId}/settings?section=repository`);
  const indicator = page.getByText(/Remote changes (arrive instantly|are checked periodically)/);
  await expect(indicator).toBeVisible({ timeout: 30_000 });
  await demo.point(indicator, 1800);
  await demo.say(`Right after connecting: “${(await indicator.textContent()) ?? ''}”`, 5500);
  await demo.say('The worker has not looked at this repository yet. The line is read once, so reload once it has.', 4500);
  await demo.fastForward('the worker\'s first sweep to record the webhook state', async () => {
    await expect(async () => {
      await page.reload();
      await expect(page.getByText(/Instant updates are not enabled on this server|arrive instantly/)).toBeVisible({
        timeout: 3000,
      });
    }).toPass({ timeout: 90_000 });
  });
  await demo.point(indicator, 1800);
  await demo.say(`After a reload: “${(await indicator.textContent()) ?? ''}” — webhooks are off here because no public address is configured.`, 6500);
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
  await demo.click(dialog.getByRole('button', { name: /^Pull( anyway)?$/ }));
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
      'The new file still "U" (untracked), not "A" (staged) — and git\'s own status before and after, read out.',
      'The retry succeeding once the lock is gone.',
    ],
  });
  const page = demo.page;
  await openFile(demo, projectId, 'guide.adoc');
  await demo.say('One edited file and one new file. Commit only the new one.', 3000);
  await gitAction(demo, 'Commit…');
  const dialog = page.getByRole('dialog').filter({ has: page.getByText('Commit changes') });
  const list = dialog.getByTestId('pending-changes-list');
  await expect(list.getByText('troubleshooting.adoc')).toBeVisible({ timeout: 30_000 });
  await demo.click(list.getByRole('checkbox', { name: 'guide.adoc' }));
  await demo.point(list.getByTitle('Untracked').first(), 1200);
  await demo.say('The new file is untracked (U): nothing is staged yet.', 3000);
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
  await gitAction(demo, 'Commit…');
  await expect(list.getByText('troubleshooting.adoc')).toBeVisible({ timeout: 30_000 });
  await demo.point(list.getByText('troubleshooting.adoc'), 1500);
  await demo.say('Reopened: the same two changes, the new file still untracked — not left staged.', 4000);
  rmSync(branchLock, { force: true });
  await demo.say('The lock is released. Try again.', 2500);
  await demo.click(list.getByRole('checkbox', { name: 'guide.adoc' }));
  await demo.type(dialog.getByLabel('Commit message'), 'Add troubleshooting page');
  await demo.click(dialog.getByRole('button', { name: 'Commit', exact: true }));
  const busy = dialog.getByRole('alert').filter({ hasText: 'already in progress' });
  await expect(async () => {
    if (await busy.isVisible()) throw new Error('busy');
    await expect(dialog).toBeHidden({ timeout: 1000 });
  })
    .toPass({ timeout: 30_000 })
    .catch(async () => {
      if (!(await busy.isVisible())) throw new Error('the retry neither committed nor reported the busy state');
      // Recorded as an open finding: a background refresh that is running refuses the commit.
      await demo.point(busy, 1500);
      await demo.say('Refused again — this time because the background refresh was fetching at that moment. Commit once more.', 5000);
      await demo.click(dialog.getByRole('button', { name: 'Commit', exact: true }));
      await expect(dialog).toBeHidden({ timeout: 30_000 });
    });
  await demo.say('Committed. Only the edit to guide.adoc is still pending.', 3000);
});

// ─── G17 ─────────────────────────────────────────────────────────────────────────────────────────

// Needs the git-worker restarted with ASCIIDOCOLLAB_GIT_USER_DATACENTER_SERVERS=disabled; skipped
// unless DEMO_DATACENTER_DISABLED=1 says the stack was started that way.
test('G17 an administrator turned off Data Center servers by URL', async ({ record }) => {
  test.skip(process.env.DEMO_DATACENTER_DISABLED !== '1', 'needs a git-worker with user Data Center servers disabled');

  const demo = await record({
    id: 'G17',
    title: 'Data Center turned off',
    summary:
      'The third Data Center refusal, recorded with the git-worker restarted with ASCIIDOCOLLAB_GIT_USER_DATACENTER_SERVERS=disabled: a server named by URL is no longer reached at all, and the import dialog says an administrator turned it off. Start import stays disabled.',
    lookFor: [
      'The provider picker in the import dialog, Data Center selected.',
      'The wording "An administrator has turned off connecting to Bitbucket Data Center servers by URL…".',
      'Start import held back.',
    ],
  });
  const page = demo.page;
  await page.goto('/dashboard');
  await demo.say('On this server an administrator has turned off Data Center servers named by URL.', 4000);
  await demo.click(page.getByRole('button', { name: 'Import from Git' }));
  const dialog = page.getByRole('dialog').filter({ has: page.getByText('Import a repository') });
  await demo.click(dialog.getByRole('radiogroup', { name: 'Git hosting provider' }).getByRole('radio', { name: 'Bitbucket Data Center' }));
  await demo.type(dialog.getByLabel('Remote URL'), 'https://bitbucket.example.com/scm/DOCS/handbook.git', 22);
  await expect(dialog.getByLabel('Data Center server URL')).toHaveValue('https://bitbucket.example.com');
  await demo.type(dialog.getByLabel('Access token'), DEV_REMOTE_TOKEN, 25);
  await dialog.getByLabel('Access token').blur();
  const status = dialog.locator('[id$="-lookup-status"]');
  await expect(status).toContainText(/turned off|not allowed|identify itself|not one this service/, { timeout: 45_000 });
  await demo.point(status, 1500);
  await demo.say(`“${(await status.textContent()) ?? ''}”`, 6500);
  const start = dialog.getByRole('button', { name: 'Start import' });
  await demo.point(start, 1200);
  await demo.say(`Start import is ${(await start.isDisabled()) ? 'held back' : 'still enabled'}: nothing was sent to that server.`, 3500);
});
