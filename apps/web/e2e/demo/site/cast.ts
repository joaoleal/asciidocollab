import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, request, type Browser, type Page } from '@playwright/test';
import { importViaUi } from '../../helpers/git';
import { extractInvitationToken, waitForEmail } from '../../helpers/mailpit';
import { TEST_USER, ensureTestUser } from '../../helpers/test-user';
import { VIDEO_ROOT } from './recorder';

/**
 * The people in the website videos, their accounts, and the sample project they work on. Everything
 * here runs off camera: it prepares the state each clip starts from.
 */

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';
const REMOTE_PORT = process.env.ASCIIDOCOLLAB_DEV_GIT_REMOTE_PORT ?? '4020';
const REMOTE_TOKEN = process.env.ASCIIDOCOLLAB_DEV_GIT_REMOTE_TOKEN ?? 'dev-git-token';
const STATE_ROOT = path.join(VIDEO_ROOT, 'build/state');
const PASSWORD = 'Guide-Demo-2026!';

/** One person on screen. */
export interface Person {
  readonly name: string;
  readonly email: string;
  readonly avatarKey: string;
}

/** The cast, with the avatars chosen for the videos. */
export const CAST = {
  anaRita: { name: 'Ana Rita', email: 'ana.rita@example.com', avatarKey: 'fun-emoji:2' },
  peter: { name: 'Peter', email: 'peter@example.com', avatarKey: 'cats:10' },
  wendy: { name: 'Wendy', email: 'wendy@example.com', avatarKey: 'cats:20' },
  joao: { name: 'João', email: 'joao@example.com', avatarKey: 'bottts-neutral:23' },
} satisfies Record<string, Person>;

/** The project's name, as the dashboard shows it. */
export const PROJECT_NAME = 'A Practical Guide to AsciiDoc';

/** Names and product terms in the guide, which the project's dictionary accepts. */
const DICTIONARY = ['AsciiDoc', 'Asciidoctor', 'AsciiMath', 'DocBook', 'EPUB3', 'H2O', 'EPUB', 'Knuth', 'Lamport', 'LaTeX', 'Leonard', 'macOS', 'MathML', 'Muellner', 'Plex', 'Rackham', 'TeXbook', 'Tidmarsh', 'YAML'];

/**
 * Path of a person's saved session, for opening their recorded window already signed in.
 *
 * @param person - Whose session.
 * @returns The storage-state file.
 */
export function sessionOf(person: Person): string {
  return path.join(STATE_ROOT, `${person.email}.json`);
}

/**
 * Creates every account that does not exist yet, sets each person's avatar, and saves their sessions.
 *
 * @param browser - Browser to sign in with.
 */
export async function prepareCast(browser: Browser): Promise<void> {
  await ensureTestUser();
  mkdirSync(STATE_ROOT, { recursive: true });
  const admin = await browser.newContext();
  const adminPage = await admin.newPage();
  await adminPage.request.post(`${API_URL}/auth/login`, { data: { email: TEST_USER.email, password: TEST_USER.password } });
  const usersResponse = await adminPage.request.get(`${API_URL}/admin/users`);
  const existing: { users: { email: string }[] } = await usersResponse.json();
  for (const person of Object.values(CAST)) {
    if (!existing.users.some((user) => user.email === person.email)) {
      await inviteAndAccept(adminPage, person);
    }
  }
  await admin.close();

  for (const person of Object.values(CAST)) {
    if (await sessionIsReady(browser, person)) continue;
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto('/login');
    await page.getByLabel(/email/i).fill(person.email);
    await page.getByLabel(/password/i).fill(PASSWORD);
    await page.getByRole('button', { name: /sign in/i }).click();
    await page.waitForURL(/\/dashboard/);
    const meResponse = await page.request.get(`${API_URL}/auth/me`);
    const me: { avatarKey?: string | null; displayName?: string } = await meResponse.json();
    if (me.avatarKey === person.avatarKey && me.displayName === person.name) {
      await context.storageState({ path: sessionOf(person) });
      await context.close();
      continue;
    }
    const profile = await page.request.patch(`${API_URL}/auth/me/profile`, {
      data: { displayName: person.name, avatarKey: person.avatarKey },
    });
    if (!profile.ok()) throw new Error(`Setting ${person.name}'s profile failed: ${profile.status()} ${await profile.text()}`);
    await context.storageState({ path: sessionOf(person) });
    await context.close();
  }
}

/**
 * Whether a saved session for `person` still signs them in with the right name and avatar, so setup
 * can skip signing in again (sign-in and profile changes are rate-limited).
 *
 * @param browser - Browser to check with.
 * @param person - Whose session.
 * @returns True when the saved session is usable as is.
 */
async function sessionIsReady(browser: Browser, person: Person): Promise<boolean> {
  if (!existsSync(sessionOf(person))) return false;
  const context = await browser.newContext({ storageState: sessionOf(person) });
  try {
    const response = await context.request.get(`${API_URL}/auth/me`);
    if (!response.ok()) return false;
    const me: { avatarKey?: string | null; displayName?: string; user?: { avatarKey?: string | null; displayName?: string } } = await response.json();
    const user = me.user ?? me;
    return user.avatarKey === person.avatarKey && user.displayName === person.name;
  } finally {
    await context.close();
  }
}

/**
 * Invites `person` as the admin and accepts the invitation from its email. An invitation still pending
 * from an interrupted run is accepted instead of sent again.
 *
 * @param adminPage - Page with the admin's session.
 * @param person - Who to invite.
 */
async function inviteAndAccept(adminPage: Page, person: Person): Promise<void> {
  const invite = await adminPage.request.post(`${API_URL}/admin/users/invite`, { data: { email: person.email } });
  if (!invite.ok() && invite.status() !== 409) throw new Error(`Inviting ${person.name} failed: ${invite.status()} ${await invite.text()}`);
  const message = await waitForEmail(person.email, 30_000);
  const context = await request.newContext({ baseURL: API_URL });
  try {
    const accepted = await context.post('/auth/accept-invite', {
      data: { token: extractInvitationToken(message.HTML), displayName: person.name, password: PASSWORD },
    });
    if (!accepted.ok()) throw new Error(`${person.name} could not accept the invitation: ${accepted.status()} ${await accepted.text()}`);
  } finally {
    await context.dispose();
  }
}

/**
 * Opens an unrecorded page signed in as `person`.
 *
 * @param browser - Browser to open it in.
 * @param person - Who is signed in.
 * @returns The page.
 */
export async function backstage(browser: Browser, person: Person): Promise<Page> {
  const context = await browser.newContext({ storageState: sessionOf(person), viewport: { width: 1280, height: 800 } });
  return context.newPage();
}

/**
 * Publishes the sample project, with its history, to a fresh repository on the local remote.
 *
 * @returns The repository's URL, without credentials.
 */
export function publishSampleProject(): string {
  const name = `asciidoc-guide-${Date.now().toString(36)}`;
  const work = mkdtempSync(path.join(tmpdir(), 'asciidoc-guide-'));
  const target = path.join(work, 'repo');
  try {
    execFileSync(path.join(VIDEO_ROOT, 'sample-project/make-history.sh'), [target], { stdio: 'pipe' });
    const authed = `http://x-token-auth:${REMOTE_TOKEN}@127.0.0.1:${REMOTE_PORT}/${name}.git`;
    execFileSync('git', ['-c', 'credential.helper=', 'push', '--quiet', authed, 'HEAD:main'], {
      cwd: target,
      env: { ...process.env, GIT_ASKPASS: '', GIT_TERMINAL_PROMPT: '0' },
      stdio: 'pipe',
    });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return `http://127.0.0.1:${REMOTE_PORT}/${name}.git`;
}

/**
 * The remote settings to import or connect `remoteUrl` with.
 *
 * @param remoteUrl - Repository URL.
 * @returns The import dialog's inputs.
 */
export function remoteFor(remoteUrl: string) {
  return { remoteUrl, token: REMOTE_TOKEN, provider: 'github' as const, accountUsername: '' };
}

/**
 * Deletes every project `person` owns, so the dashboard shows only what the clip creates.
 *
 * @param page - A page signed in as the owner.
 */
export async function clearProjects(page: Page): Promise<void> {
  const response = await page.request.get(`${API_URL}/api/projects`);
  if (!response.ok()) return;
  const body: { data?: { id: string }[] } = await response.json();
  for (const project of body.data ?? []) {
    await page.request.delete(`${API_URL}/api/projects/${project.id}`);
  }
}

/**
 * Imports the sample project as Ana Rita, sets its main file and adds `members` with their roles.
 *
 * @param page - Ana Rita's unrecorded page.
 * @param members - People to add, with their project role.
 * @returns The project's id.
 */
export async function stageProject(page: Page, members: readonly { person: Person; role: 'owner' | 'editor' | 'viewer' }[]): Promise<string> {
  await clearProjects(page);
  const projectId = await importViaUi(page, remoteFor(publishSampleProject()));
  await expect(page.getByTestId('tree-node-guide.adoc')).toBeVisible({ timeout: 30_000 });
  await settleProject(page, projectId);
  for (const { person, role } of members) await addMember(page, projectId, person, role);
  return projectId;
}

/**
 * Adds a person to a project.
 *
 * @param page - An owner's page.
 * @param projectId - The project.
 * @param person - Who to add.
 * @param role - Their role in it.
 */
export async function addMember(page: Page, projectId: string, person: Person, role: 'owner' | 'editor' | 'viewer'): Promise<void> {
  const added = await page.request.post(`${API_URL}/api/projects/${projectId}/members`, { data: { email: person.email, role } });
  if (!added.ok()) throw new Error(`Adding ${person.name} failed: ${added.status()} ${await added.text()}`);
}

/**
 * Names a freshly imported sample project, sets its main file and fills its dictionary.
 *
 * @param page - Ana Rita's page.
 * @param projectId - The project.
 */
export async function settleProject(page: Page, projectId: string): Promise<void> {
  const main = await fileIdOf(page, projectId, 'guide.adoc');
  const set = await page.request.put(`${API_URL}/projects/${projectId}/main-file`, { data: { mainFileNodeId: main } });
  if (!set.ok()) throw new Error(`Setting the main file failed: ${set.status()} ${await set.text()}`);
  const renamed = await page.request.patch(`${API_URL}/api/projects/${projectId}`, { data: { name: PROJECT_NAME } });
  if (!renamed.ok()) throw new Error(`Renaming the project failed: ${renamed.status()} ${await renamed.text()}`);
  for (const term of DICTIONARY) {
    const accepted = await page.request.post(`${API_URL}/api/projects/${projectId}/dictionary`, { data: { term } });
    if (!accepted.ok()) throw new Error(`Adding "${term}" to the dictionary failed: ${accepted.status()} ${await accepted.text()}`);
  }
}

/**
 * Finds a file of a project by its name.
 *
 * @param page - A member's page.
 * @param projectId - The project.
 * @param name - The file's name.
 * @returns The file's id.
 */
export async function fileIdOf(page: Page, projectId: string, name: string): Promise<string> {
  const tree = await page.request.get(`${API_URL}/projects/${projectId}/files`);
  if (!tree.ok()) throw new Error(`Reading the file tree failed: ${tree.status()} ${await tree.text()}`);
  const id = findNode(await tree.json(), name);
  if (!id) throw new Error(`The project has no ${name}`);
  return id;
}

/** Depth-first search of a file-tree response for the node named `name`. */
function findNode(tree: unknown, name: string): string | null {
  if (Array.isArray(tree)) {
    for (const item of tree) {
      const found = findNode(item, name);
      if (found) return found;
    }
    return null;
  }
  if (tree && typeof tree === 'object') {
    const record: Record<string, unknown> = { ...tree };
    if (record.name === name && typeof record.id === 'string') return record.id;
    for (const value of Object.values(record)) {
      const found = findNode(value, name);
      if (found) return found;
    }
  }
  return null;
}

/** @returns Whether the sample project has been written yet. */
export function sampleProjectExists(): boolean {
  return existsSync(path.join(VIDEO_ROOT, 'sample-project/make-history.sh'));
}
