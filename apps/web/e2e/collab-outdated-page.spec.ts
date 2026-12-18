import { test, expect, type Page, type WebSocketRoute } from '@playwright/test';
import { COLLAB_REFUSED_OUTDATED_CLIENT } from '@asciidocollab/shared';
import { ensureTestUser } from './helpers/test-user';
import { signIn, createProject, cleanupProject, createTestFile } from './helpers/test-project';
import { openFileInEditor } from './helpers/review';

// A page older than the collaboration server is refused before any of its edits reach a document. The
// server is updated while the page is open, so this page stands in for an old one: once "updated", the
// route answers every room it opens the way the server answers a page that does not name the current
// document format. What the user typed while the server was away must stay visible and copyable, the
// page must ask for a reload instead of promising a save that never comes, and the reloaded page offers
// the text again without putting it in by itself.

const COLLAB_URL = process.env.NEXT_PUBLIC_COLLAB_URL ?? 'ws://localhost:4002';

const AUTH = 2;
const AUTH_PERMISSION_DENIED = 1;

function lengthPrefix(value: number): number[] {
  const bytes: number[] = [];
  let rest = value;
  while (rest > 0x7F) {
    bytes.push((rest & 0x7F) | 0x80);
    rest >>>= 7;
  }
  bytes.push(rest);
  return bytes;
}

function encodedString(text: string): number[] {
  const bytes = new TextEncoder().encode(text);
  return [...lengthPrefix(bytes.length), ...bytes];
}

/** Reads the room a provider frame is for, and whether it is the auth message that opens it. */
function readOpening(frame: Uint8Array): { room: string; opens: boolean } {
  let offset = 0;
  const readUint = (): number => {
    let value = 0;
    let shift = 0;
    for (;;) {
      const byte = frame[offset];
      offset += 1;
      value += (byte & 0x7F) * 2 ** shift;
      if (byte < 0x80) return value;
      shift += 7;
    }
  };
  const length = readUint();
  const room = new TextDecoder().decode(frame.subarray(offset, offset + length));
  offset += length;
  return { room, opens: readUint() === AUTH };
}

/** The answer the updated server gives a page that does not name the current document format. */
function refusal(room: string): Buffer {
  return Buffer.from([...encodedString(room), AUTH, AUTH_PERMISSION_DENIED, ...encodedString(COLLAB_REFUSED_OUTDATED_CLIENT)]);
}

/** Puts the page's collaboration connections behind a switch that can stop the server and bring it back updated. */
async function serverUpdate(page: Page) {
  const open = new Set<WebSocketRoute>();
  let state: 'running' | 'stopped' | 'updated' = 'running';
  await page.routeWebSocket((url) => url.host === new URL(COLLAB_URL).host, (socket) => {
    if (state === 'stopped') {
      void socket.close();
      return;
    }
    if (state === 'updated') {
      socket.onMessage((message) => {
        const frame = typeof message === 'string' ? Buffer.from(message) : message;
        const { room, opens } = readOpening(frame);
        if (opens) socket.send(refusal(room));
      });
      return;
    }
    open.add(socket);
    socket.connectToServer();
  });
  return {
    async stop() {
      state = 'stopped';
      await Promise.all([...open].map((socket) => socket.close()));
      open.clear();
    },
    update() {
      state = 'updated';
    },
    /** Lets the next page through, as a reload loads the current version of the page. */
    reloadedPage() {
      state = 'running';
    },
  };
}

test.describe('A page loaded before the collaboration server was updated', () => {
  test.beforeAll(async () => {
    await ensureTestUser();
  });

  let projectId = '';

  test.afterEach(async ({ page }) => {
    if (projectId) await cleanupProject(page, projectId);
  });

  test('keeps what was typed, says it was not saved, and offers it again in the reloaded, editable file', async ({ page, context }) => {
    test.slow();
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const server = await serverUpdate(page);
    await signIn(page);
    projectId = await createProject(page, `Collab Outdated ${Date.now()}`);
    await createTestFile(page, projectId, null, 'typed.adoc');

    const editor = page.locator('.cm-editor .cm-content');
    const statusBar = page.getByTestId('editor-status-bar');
    await openFileInEditor(page, projectId, 'typed.adoc');
    await expect(editor).toHaveAttribute('contenteditable', 'true', { timeout: 15_000 });
    await editor.click();
    await page.keyboard.type('Saved before. ');
    await expect(statusBar.getByText('Saved', { exact: true })).toBeVisible();

    await server.stop();
    await expect(page.getByTestId('collab-banner-reconnecting')).toBeVisible();
    await page.keyboard.type('Typed during the update.');
    await expect(statusBar.getByText('Unsaved', { exact: true })).toBeVisible();

    server.update();
    await expect(page.getByText(/This page was loaded before AsciiDoCollab was updated/)).toBeVisible({ timeout: 45_000 });
    await expect(page.getByText(/This browser keeps it, and offers it again when you open this file after the reload/)).toBeVisible();
    await expect(editor).toHaveAttribute('contenteditable', 'false');
    await expect(editor).toContainText('Saved before. Typed during the update.');

    await page.getByRole('button', { name: 'Copy text' }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('Typed during the update.');

    // Leaving still asks first, while this page holds text the server never got. The question blocks
    // the page until it is answered, the click that raised it included, so it is answered as it comes.
    const asked = new Promise<string>((resolve) => {
      page.once('dialog', (dialog) => {
        server.reloadedPage();
        resolve(dialog.type());
        void dialog.accept();
      });
    });
    await page.getByRole('button', { name: 'Reload page' }).click();
    expect(await asked).toBe('beforeunload');

    await openFileInEditor(page, projectId, 'typed.adoc');
    await expect(editor).toHaveAttribute('contenteditable', 'true', { timeout: 15_000 });
    await expect(editor).toHaveText('Saved before. ');
    const offer = page.getByText(/before the page was reloaded was not saved/);
    await expect(offer).toBeVisible();

    await page.getByRole('button', { name: 'Restore' }).click();
    await expect(editor).toHaveText('Saved before. Typed during the update.');
    await expect(offer).toBeHidden();
    await expect(statusBar.getByText('Saved', { exact: true })).toBeVisible({ timeout: 15_000 });
  });
});
