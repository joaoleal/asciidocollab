import { expect, test } from '@playwright/test';
import { ensureCommentsPanelOpen } from '../../helpers/review';
import { ASSISTANT, REWORDINGS, allowAssistantsOnServer, allowDirectEdits, showPublicAddress } from './assistant';
import { CAST, PROJECT_NAME, backstage, fileIdOf, prepareCast, sessionOf, stageProject } from './cast';
import { ClaudeCode, type Round } from './claude-code';
import { Clip, type Area, type Layout } from './recorder';
import { commentsArea, dressPreview, lineWith, openFile } from './stage';

const CHAPTER = '02-first-document.adoc';

/** The middle of the editor and the preview: zoomed in on it, both fill the frame. */
const TEXT_AND_PREVIEW: Area = { x: 159, y: 250, width: 590, height: 370 };

/** The line the table goes below, and the table. */
const BEFORE_TABLE = { line: 40, text: 'Each extra sign goes one level deeper.' };
const TABLE = `.Signs and levels
[cols="1,2",options="header"]
|===
|You type |You get

|\`+= Title+\`
|The title of the document

|\`+== Title+\`
|A section

|\`+=== Title+\`
|A section inside that one
|===`;

/** What the model answers: we wrote this, the rest is Claude Code's own. */
function script(projectId: string, fileId: string): Round[] {
  const read = { tool: 'read_file', input: { projectId, fileId, lines: '36-58' } };
  return [
    { answer: () => [{ say: "I'll read that section first." }, read] },
    {
      waits: true,
      answer: () => REWORDINGS.map(({ line, from, to, title, reason }) => ({
        tool: 'propose_changes',
        input: { projectId, title, rationale: reason, suggestions: [{ fileId, anchor: { lines: [line, line] }, expected: from, op: 'REPLACE', text: to }] },
      })),
    },
    { answer: () => [{ say: `I made two suggestions in ${CHAPTER}. Accept or reject them in the editor.` }] },
    { answer: () => [{ say: "I'll add it below the paragraph about equals signs." }, read] },
    {
      waits: true,
      answer: () => [{ tool: 'open_edit_session', input: { projectId, files: [fileId], regions: [{ fileId, lines: [BEFORE_TABLE.line - 1, BEFORE_TABLE.line] }], activity: 'EDITING' } }],
    },
    {
      waits: true,
      answer: (results) => {
        const version = [...results.matchAll(/version[\\"]+:[\\" ]+(\d+);lines/g)].at(-1)?.[1];
        if (version === undefined) throw new Error('The file was read without a version.');
        const { line, text } = BEFORE_TABLE;
        return [{ tool: 'edit_file', input: { projectId, fileId, baseVersion: Number(version), edits: [{ anchor: { lines: [line, line] }, expected: text, replacement: `${text}\n\n${TABLE}` }] } }];
      },
    },
    { answer: () => [{ say: 'I added the table to the section about headings.' }] },
  ];
}

test('assistants', async ({ browser }) => {
  test.setTimeout(400_000);
  await allowAssistantsOnServer(browser);
  await prepareCast(browser);
  const owner = await backstage(browser, CAST.anaRita);
  const projectId = await stageProject(owner, []);
  await allowDirectEdits(owner, projectId);
  const fileId = await fileIdOf(owner, projectId, CHAPTER);
  await owner.context().close();
  const claude = await ClaudeCode.open(script(projectId, fileId));

  try {
    const clip = new Clip('assistants');
    const ana = await clip.addActor(browser, 'Ana Rita', sessionOf(CAST.anaRita), '/dashboard');
    const { page } = ana;
    const terminal = await clip.addActor(browser, 'Terminal', sessionOf(CAST.anaRita), claude.pageUrl);
    await ana.context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await showPublicAddress(page);
    await claude.returnsFrom(page);
    await page.goto('/dashboard/account/agents/connect');
    const programs = page.getByRole('list', { name: 'Programs' });
    await expect(programs).toBeVisible();
    await page.waitForTimeout(1500);

    const inBrowser: Layout = { kind: 'single', actor: 'Ana Rita' };
    const inTerminal: Layout = { kind: 'single', actor: 'Terminal' };
    const cards = page.getByTestId('comment-rail').getByTestId('suggestion-card');
    await clip.start();

    await clip.step('s1', inBrowser, async () => {
      await page.waitForTimeout(500);
      await ana.click(programs.getByRole('button', { name: ASSISTANT.name }));
      await page.waitForTimeout(500);
      await ana.click(page.getByRole('button', { name: 'Copy command' }).first());
      await page.waitForTimeout(900);
    });

    await clip.step('s2', inTerminal, async () => {
      await page.waitForTimeout(900);
      await claude.addServer();
      await page.waitForTimeout(1500);
      await claude.say('claude');
      await claude.shows('/effort');
      await page.waitForTimeout(1000);
      await claude.say('/mcp');
      await claude.shows('needs sign-in');
      await page.waitForTimeout(1100);
      claude.confirm();
      await claude.shows('Authenticate');
      await page.waitForTimeout(1100);
      claude.confirm();
      await claude.shows('Waiting for you to sign in');
      await page.waitForTimeout(1700);
    });
    await clip.cut(async () => {
      await page.goto(await claude.signInPage());
      await expect(page.getByLabel(PROJECT_NAME, { exact: true })).toBeVisible();
      await page.waitForTimeout(800);
    });

    await clip.step('s3', inBrowser, async () => {
      await page.waitForTimeout(900);
      await ana.click(page.getByLabel(PROJECT_NAME, { exact: true }));
      await ana.click(page.getByLabel('Edit files directly'));
      await page.waitForTimeout(700);
      // The click itself leads to the program's own page, so it is made in the cut.
      await ana.showClick(page.getByRole('button', { name: 'Allow', exact: true }));
    });
    await clip.cut(async () => {
      await page.getByRole('button', { name: 'Allow', exact: true }).click();
      await claude.shows('Signed in and connected');
      await page.waitForURL(/\/callback\?/);
      await page.waitForTimeout(500);
    });
    // The person's window goes to the chapter while the terminal is on screen.
    const openChapter = async () => {
      await page.goto(`/dashboard/projects/${projectId}`);
      await openFile(page, CHAPTER, 'Your first document');
      await ensureCommentsPanelOpen(page);
      await page.getByRole('button', { name: 'collapse sidebar' }).click();
      await dressPreview(page);
      const editor = page.locator('.cm-scroller').first();
      await editor.evaluate((element) => { element.scrollTop = 1220; });
      await page.waitForTimeout(3000);
      // The heading goes to the top: the suggestions and the table then all fit above the caption.
      const top = await editor.evaluate((element) => element.getBoundingClientRect().top);
      const heading = await lineWith(page, '=== Sections').evaluate((element) => element.getBoundingClientRect().top);
      await editor.evaluate((element, by) => { element.scrollTop += by; }, heading - top);
      await page.waitForTimeout(800);
    };


    let opened = Promise.resolve();
    await clip.step('s4', inTerminal, async () => {
      // The program's own page shows until the terminal has taken its place.
      await terminal.page.waitForTimeout(1200);
      opened = openChapter();
      await terminal.page.waitForTimeout(700);
      await claude.say('Suggest clearer wording for the section about headings.');
      await claude.shows("I'll read that section first.");
      await terminal.page.waitForTimeout(1400);
    });
    await clip.cut(() => opened);

    await clip.step('s5', inBrowser, async () => {
      await page.waitForTimeout(700);
      await claude.goOn();
      await expect(cards).toHaveCount(REWORDINGS.length);
      // Time to read them in the text before the zoom on the cards takes it off screen.
      await page.waitForTimeout(3200);
      await ana.focusOn(await commentsArea(page), () => page.waitForTimeout(1800));
    });

    await clip.step('s6', inBrowser, async () => {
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

    await clip.step('s7', inTerminal, async () => {
      await page.waitForTimeout(1000);
      await claude.say('Add a table that shows what each heading level looks like.');
      await claude.shows("I'll add it below");
      await page.waitForTimeout(1400);
    });

    await clip.step('s8', inBrowser, async () => {
      await page.waitForTimeout(500);
      await ana.focusOn(TEXT_AND_PREVIEW, async () => {
        await claude.goOn();
        await expect(page.locator('.cm-agent-claim').first()).toBeInViewport();
        await page.waitForTimeout(1800);
        await claude.goOn();
        await expect(lineWith(page, '.Signs and levels')).toBeInViewport();
        await page.waitForTimeout(4500);
      });
    });
    const agent = page.getByRole('listitem', { name: ASSISTANT.name }).first();
    await clip.cut(async () => {
      await page.goto('/dashboard/account?section=agents');
      await expect(agent).toBeVisible();
      await page.waitForTimeout(800);
    });

    await clip.step('s9', inBrowser, async () => {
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
    await terminal.page.waitForTimeout(100);
    await clip.finish();
  } finally {
    await claude.close();
  }
});
