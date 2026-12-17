import { test, expect, type Page } from '@playwright/test';
import { ensureTestUser } from './helpers/test-user';
import { signIn, cleanupProject } from './helpers/test-project';
import { openFileInEditor, typeInEditor } from './helpers/review';
import { createFileViaUi, createProjectViaUi, initializeViaUi, requireEmptyRemote } from './helpers/git';

/**
 * The editor header must fit the narrowest desktop widths it supports without scrolling sideways or
 * pushing a control out of reach: every button and link sits wholly inside the header, and the
 * header itself never overflows. A long project name is used on purpose — it is the one element
 * allowed to give way (it truncates), so it must not shove the controls off the edge instead.
 */

const WIDTHS = [1280, 1440] as const;

/** A name long enough to need truncating at every width under test. */
const LONG_NAME_PREFIX = 'A deliberately long project name that cannot possibly fit beside the controls';

interface HeaderFit {
  headerOverflow: number;
  pageOverflow: number;
  clipped: string[];
  // Every height a header button has; one button that differs shows up as a second entry.
  heights: number[];
}

/** Measures the header: its own overflow, the page's, and every control not wholly inside it. */
async function measureHeader(page: Page): Promise<HeaderFit> {
  const header = page.getByTestId('editor-header');
  await expect(header).toBeVisible({ timeout: 20_000 });
  return header.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const clipped: string[] = [];
    const heights = new Set<number>();
    for (const control of element.querySelectorAll('button, a, [role="button"]')) {
      const rect = control.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      heights.add(Math.round(rect.height * 10) / 10);
      if (rect.left < box.left - 1 || rect.right > box.right + 1 || rect.right > window.innerWidth + 1) {
        clipped.push(control.getAttribute('aria-label') ?? control.textContent?.trim() ?? control.tagName);
      }
    }
    return {
      headerOverflow: element.scrollWidth - element.clientWidth,
      pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
      clipped,
      heights: [...heights],
    };
  });
}

async function expectHeaderFits(page: Page): Promise<void> {
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    // Let layout settle after the resize before measuring.
    await expect(async () => {
      const fit = await measureHeader(page);
      expect(fit.heights, `heights of the header's buttons at ${width}px`).toHaveLength(1);
      expect(fit.clipped, `controls outside the header at ${width}px`).toEqual([]);
      expect(fit.headerOverflow, `header overflow at ${width}px`).toBeLessThanOrEqual(0);
      expect(fit.pageOverflow, `page overflow at ${width}px`).toBeLessThanOrEqual(0);
    }).toPass({ timeout: 10_000 });
  }
}

test.describe('Editor header fits at 1280 and 1440 px', () => {
  test.beforeAll(async () => {
    await ensureTestUser();
  });

  let projectId: string;

  test.beforeEach(async ({ page }) => {
    await signIn(page);
  });

  test.afterEach(async ({ page }) => {
    if (projectId) await cleanupProject(page, projectId);
  });

  test('a project without a repository: no control is pushed out of the header', async ({ page }) => {
    const fileName = 'header-fit.adoc';
    projectId = await createProjectViaUi(page, `${LONG_NAME_PREFIX} ${Date.now()}`);
    await createFileViaUi(page, fileName);
    await openFileInEditor(page, projectId, fileName);

    await expectHeaderFits(page);
  });

  test('a project with a repository and local changes: the git cluster fits too', async ({ page }) => {
    const remote = requireEmptyRemote('e2e-header-fit');
    const fileName = 'header-fit-git.adoc';
    const branch = `e2e-header-fit-with-a-long-branch-name-${Date.now()}`;

    projectId = await createProjectViaUi(page, `${LONG_NAME_PREFIX} ${Date.now()}`);
    await createFileViaUi(page, fileName);
    await openFileInEditor(page, projectId, fileName);
    await typeInEditor(page, 'Published at initialize time.\n');
    await initializeViaUi(page, projectId, remote, branch);

    await openFileInEditor(page, projectId, fileName);
    await typeInEditor(page, 'A local change so the header shows its fullest git state.\n');
    await expect(page.getByRole('group', { name: 'Git' })).toBeVisible({ timeout: 20_000 });

    await expectHeaderFits(page);

    // A conflicted repository: its one required action keeps its words, however narrow the window.
    await page.route(/\/git\/status(\?|$)/, async (route) => {
      const response = await route.fetch();
      const answer = await response.json();
      Object.assign(answer.data ?? answer, { syncStatus: 'CONFLICTED' });
      await route.fulfill({ response, json: answer });
    });
    await page.reload();
    await expect(page.getByRole('button', { name: 'Resolve conflicts' })).toBeVisible({ timeout: 20_000 });
    await expectHeaderFits(page);
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      await expect(page.getByText('Resolve conflicts')).toBeVisible();
    }
  });
});
