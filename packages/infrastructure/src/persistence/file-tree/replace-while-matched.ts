import type { Prisma, PrismaClient } from '@prisma/client';
import type { FilePath, PlacedFile, StagedFile } from '@asciidocollab/domain';
import { workInPlace } from './file-in-place';

/**
 * Longest a conditional replacement may hold its row, in ms: long enough to stage a file of the largest
 * upload size; a writer waiting for the row counts its wait in it too.
 */
const REPLACE_HOLD_TIMEOUT_MS = 30_000;

/**
 * Time a conditional replacement must still have left on its hold to put its staged bytes in place, in ms.
 * Placing and committing take milliseconds; this margin keeps the database from ending the hold after the
 * bytes are placed, which would leave them under the old record.
 */
const PLACE_MARGIN_MS = 5000;

/** How long a conditional replacement may hold its row; the defaults suit production, tests shorten them. */
export interface ReplaceHold {
  /** Longest the row is held, in ms; the database ends the transaction after it. */
  readonly timeoutMs: number;
  /** Time that must still be left on the hold to place the staged bytes, in ms. */
  readonly placeMarginMs: number;
}

/** The hold production uses. */
export const DEFAULT_REPLACE_HOLD: ReplaceHold = { timeoutMs: REPLACE_HOLD_TIMEOUT_MS, placeMarginMs: PLACE_MARGIN_MS };

/**
 * Replaces a file's bytes together with the row that records them, only while the row is still as its writer
 * read it. The file is kept in its place first, so that a rename or move waits until the bytes are placed, or
 * is waited for. `match` updates the row in a conditional update on what the writer read, which locks it; the new
 * bytes are staged beside the file while it is locked, renamed into place, and the transaction commits. A
 * concurrent replacement, from this process or another, waits for the lock and then finds the row changed
 * (PostgreSQL re-reads a row updated under it), so it is refused without staging. Bytes are placed only while
 * the hold has `placeMarginMs` left, so the database never ends it after they are in place; when the commit
 * fails all the same, the old bytes are renamed back. Once committed the replacement stands: a failure to drop
 * the old bytes goes to `keepFailed`, never undoes it.
 *
 * @param prisma - The client whose transaction holds the row.
 * @param hold - How long the row may be held.
 * @param fileNodeId - Whose file is replaced.
 * @param match - Updates the row only while it is as the writer read it; true when it did.
 * @param stage - Writes the new bytes beside the file, at the path it is given.
 * @param keepFailed - Told when the old bytes could not be dropped after the commit.
 * @returns Whether the row matched and the bytes were replaced.
 * @throws {Error} Whatever `stage` throws, or a database failure; the row and the bytes are then as they were.
 */
export async function replaceWhileMatched(
  prisma: PrismaClient,
  hold: ReplaceHold,
  fileNodeId: string,
  match: (transaction: Prisma.TransactionClient) => Promise<boolean>,
  stage: (path: FilePath) => Promise<StagedFile>,
  keepFailed: (error: unknown) => void,
): Promise<boolean> {
  const { timeoutMs, placeMarginMs } = hold;
  let staging: Promise<StagedFile> | undefined;
  let placing: Promise<PlacedFile> | undefined;
  let replaced: boolean;
  try {
    // The node before the match: a deletion takes the node first and what belongs to it after, so the two never wait for each other.
    const done = await workInPlace(
      prisma,
      fileNodeId,
      async (path, transaction) => {
        const startedAt = Date.now();
        if (!(await match(transaction))) return false;
        staging = stage(path);
        const staged = await staging;
        if (Date.now() - startedAt > timeoutMs - placeMarginMs) {
          throw new Error(`Staging the new bytes held the row past ${timeoutMs - placeMarginMs} ms; nothing was replaced`);
        }
        placing = staged.place();
        await placing;
        return true;
      },
      timeoutMs,
    );
    replaced = done?.value === true;
  } catch (error) {
    await putBack(staging, () => placing);
    throw error;
  }
  const placed = await placing;
  await placed?.keep().catch(keepFailed);
  return replaced;
}

/**
 * Leaves the file as it was after a replacement that did not commit: placed bytes are undone, staged ones
 * discarded. Waits for a staging the database gave up on, since the transaction's callback goes on running
 * after a timeout; that callback places nothing then, its hold having run out.
 *
 * @param staging - The staging, when it was started.
 * @param placing - Reads the placing once the staging settled, when it was started.
 * @returns Resolves once the file is as it was.
 * @throws {Error} Only on a storage failure while putting it back.
 */
async function putBack(staging: Promise<StagedFile> | undefined, placing: () => Promise<PlacedFile> | undefined): Promise<void> {
  const staged = await staging?.catch(() => undefined);
  const started = placing();
  if (started === undefined) {
    await staged?.discard();
    return;
  }
  const placed = await started.catch(() => undefined);
  await placed?.undo();
}
