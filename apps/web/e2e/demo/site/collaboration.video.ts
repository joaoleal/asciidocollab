import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { CAST, backstage, prepareCast, sessionOf, stageProject } from './cast';
import { Clip, type Actor, type Area, type Layout } from './recorder';
import { caretAfter, dressPreview, edgeOf, lineWith, openFile } from './stage';

const FILE = '01-introduction.adoc';
const NEW_FILE = '07-monitoring.adoc';

/** The members page's lists, and the part of the editor page shown when two windows share the frame. */
const MEMBERS: Area = { x: 305, y: 100, width: 690, height: 400 };
const SIDE_BY_SIDE: Area = { x: 24, y: 0, width: 842, height: 800 };

/** Opens the chapter two people edit. */
async function openForEditing(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await openFile(page, FILE, 'Introduction');
  await dressPreview(page);
  await page.waitForTimeout(500);
}

/** Puts the caret at the end of a line and types there. */
async function editLine(actor: Actor, line: string, words: string): Promise<void> {
  await caretAfter(actor, line);
  await actor.type(words);
}

test('collaboration', async ({ browser }) => {
  test.setTimeout(400_000);
  await prepareCast(browser);
  const owner = await backstage(browser, CAST.anaRita);
  // Wendy owns the project too, so the members page has no note about a sole owner.
  const projectId = await stageProject(owner, [{ person: CAST.wendy, role: 'owner' }]);
  await owner.context().close();
  const url = `/dashboard/projects/${projectId}`;

  const clip = new Clip('collaboration');
  const ana = await clip.addActor(browser, 'Ana Rita', sessionOf(CAST.anaRita), `${url}/members`);
  // Peter and João have no access until Ana Rita invites them.
  const peter = await clip.addActor(browser, 'Peter', sessionOf(CAST.peter), '/dashboard');
  const joao = await clip.addActor(browser, 'João', sessionOf(CAST.joao), '/dashboard');
  await expect(ana.page.getByRole('heading', { name: 'Manage Members' })).toBeVisible();

  const invite = async (name: string, role: string): Promise<void> => {
    const { page } = ana;
    await ana.click(page.getByPlaceholder('Search by name or email…'));
    await ana.type(name.slice(0, 4));
    await ana.click(page.getByRole('button', { name: new RegExp(name) }).or(page.getByRole('option', { name: new RegExp(name) })).last());
    await ana.click(page.getByRole('combobox', { name: 'Role *' }));
    await ana.click(page.getByRole('option', { name: role }));
    await ana.click(page.getByRole('button', { name: 'Add Member' }));
    await page.waitForTimeout(500);
  };

  const both: Layout = { kind: 'split', actors: ['Ana Rita', 'Peter'], view: SIDE_BY_SIDE };
  await clip.start();

  await clip.step('s1', { kind: 'single', actor: 'Ana Rita' }, async () => {
    await ana.focusOn(MEMBERS, async () => {
      await invite('Peter', 'Editor');
      await invite('João', 'Viewer');
    }, 600);
  });
  await clip.cut(async () => {
    await Promise.all([openForEditing(ana.page, url), openForEditing(peter.page, url)]);
    await joao.page.goto(url);
    await openFile(joao.page, FILE, 'Introduction');
    await dressPreview(joao.page);
    await expect(ana.page.locator('.cm-remoteCaret')).toHaveCount(0);
    await ana.page.waitForTimeout(2500);
  });

  await clip.step('s2', both, async () => {
    await Promise.all([
      editLine(ana, 'This chapter explains who', ' Read it first.'),
      ana.page.waitForTimeout(900).then(() => editLine(peter, 'There is no external database', ' It needs no cloud account.')),
    ]);
    // The name shows while the pointer is on the caret.
    const [peters, anas] = await Promise.all([ana, peter].map((actor) => actor.page.locator('.cm-remoteCaret').first().boundingBox()));
    if (!peters || !anas) throw new Error('A caret of the other person is missing.');
    await Promise.all([
      ana.glide({ x: peters.x + peters.width / 2, y: peters.y + peters.height / 2 }),
      peter.page.waitForTimeout(500).then(() => peter.glide({ x: anas.x + anas.width / 2, y: anas.y + anas.height / 2 })),
    ]);
    await ana.page.waitForTimeout(1200);
  });

  await clip.step('s3', both, async () => {
    const { page } = peter;
    await peter.click(page.getByTestId('tree-root-actions').getByRole('button', { name: 'actions' }));
    await peter.click(page.getByRole('menuitem', { name: 'New File', exact: true }));
    const dialog = page.getByRole('dialog');
    await expect(dialog.locator('input')).toBeVisible();
    await dialog.locator('input').selectText();
    await page.waitForTimeout(400);
    await peter.type(NEW_FILE);
    await peter.click(dialog.getByRole('button', { name: 'Create', exact: true }));
    await expect(ana.page.getByTestId(`tree-node-${NEW_FILE}`)).toBeVisible({ timeout: 15_000 });
    await ana.moveTo(ana.page.getByTestId(`tree-node-${NEW_FILE}`));
    await page.waitForTimeout(1200);
  });

  await clip.step('s4', { kind: 'single', actor: 'João' }, async () => {
    const { page } = joao;
    const line = lineWith(page, 'This chapter explains who');
    await joao.clickAt(await edgeOf(line, 'end'));
    const before = await line.textContent();
    await joao.type('Hello');
    expect(await line.textContent()).toBe(before);
    await joao.glide({ x: 1000, y: 500 });
    for (let turn = 0; turn < 60; turn++) {
      await page.mouse.wheel(0, 14);
      await page.waitForTimeout(24);
    }
    await page.waitForTimeout(900);
  });
  await clip.finish();
});
