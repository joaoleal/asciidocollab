/**
 * @file Behaviour the stores of mentions and of requests to agents must show, run against the in-memory
 * fakes here and against the Prisma adapters in `packages/infrastructure`. It speaks only strings and
 * dates, through a driver each side implements over its own build of the domain.
 */

/** One of the two grants a driver prepares. */
export type ContractGrant = 'agent' | 'other-agent';

/** One of the two members a driver prepares. */
export type ContractAsker = 'member' | 'other-member';

/** Drives the stores on behalf of the contract. */
export interface MentionContractDriver {
  // Stores a comment, or a reply to one; returns its id.
  comment(parentId: string | null): Promise<string>;
  // Deletes a comment with its replies.
  deleteComment(id: string): Promise<void>;
  // Calls `saveMany` with a mention of the member or of an agent for each target.
  mention(commentId: string, targets: readonly ('member' | ContractGrant)[]): Promise<void>;
  // Calls `listForComments`; returns whom each mention names, sorted.
  mentioned(commentIds: readonly string[]): Promise<string[]>;
  // Changes the text of a comment to something else.
  rewrite(commentId: string): Promise<void>;
  // Calls `save`; a null reason means delivered, asked by the member unless told otherwise. Returns the request's id.
  request(commentId: string, grant: ContractGrant, reason: string | null, at: Date, by?: ContractAsker): Promise<string>;
  // Calls `withdrawAskedByOthers`, as if the member or another one had changed the comment's text.
  textChanged(commentId: string, editor: ContractAsker): Promise<void>;
  // Calls `listForComments`; returns ids with their reasons, in the order returned.
  requests(commentIds: readonly string[]): Promise<{ id: string; reason: string | null }[]>;
  // Calls `findLastDelivered`; returns the request's id.
  lastDelivered(threadId: string, grant: ContractGrant): Promise<string | null>;
}

const at = (seconds: number): Date => new Date(Date.parse('2026-12-01T10:00:00.123Z') + seconds * 1000);

/**
 * Registers the contract's tests.
 *
 * @param makeDriver - Builds a driver over empty stores; called before every test.
 */
export function describeMentionRepositoriesContract(makeDriver: () => Promise<MentionContractDriver>): void {
  describe('mention and agent request repositories contract', () => {
    let driver: MentionContractDriver;

    beforeEach(async () => {
      driver = await makeDriver();
    });

    it('lists whom the asked comments mention, and nobody else', async () => {
      const root = await driver.comment(null);
      const reply = await driver.comment(root);
      const other = await driver.comment(null);
      await driver.mention(root, ['member', 'agent']);
      await driver.mention(reply, ['other-agent']);
      await driver.mention(other, ['member']);
      await driver.mention(other, []);
      expect(await driver.mentioned([root, reply])).toEqual(['agent', 'member', 'other-agent']);
      expect(await driver.mentioned([])).toEqual([]);
    });

    it('lists the requests of the asked comments, oldest first, with why one was not sent', async () => {
      const root = await driver.comment(null);
      const reply = await driver.comment(root);
      const later = await driver.request(reply, 'agent', 'GRANT_INACTIVE', at(2));
      const first = await driver.request(root, 'agent', null, at(1));
      await driver.request(await driver.comment(null), 'agent', null, at(3));
      expect(await driver.requests([reply, root])).toEqual([{ id: first, reason: null }, { id: later, reason: 'GRANT_INACTIVE' }]);
    });

    it('finds the last request that reached an agent anywhere in a thread', async () => {
      const root = await driver.comment(null);
      const reply = await driver.comment(root);
      await driver.request(root, 'agent', null, at(1));
      const last = await driver.request(reply, 'agent', null, at(2));
      await driver.request(reply, 'agent', 'NOT_ALLOWED', at(3));
      await driver.request(reply, 'other-agent', null, at(4));
      await driver.request(await driver.comment(null), 'agent', null, at(5));
      expect(await driver.lastDelivered(root, 'agent')).toBe(last);
      expect(await driver.lastDelivered(await driver.comment(null), 'agent')).toBeNull();
    });

    it('takes back the requests somebody else made in a comment whose text changed, and no others', async () => {
      const root = await driver.comment(null);
      const reply = await driver.comment(root);
      const own = await driver.request(root, 'agent', null, at(1), 'member');
      const others = await driver.request(root, 'other-agent', null, at(2), 'other-member');
      const refused = await driver.request(root, 'agent', 'NOT_ALLOWED', at(3), 'other-member');
      const elsewhere = await driver.request(reply, 'other-agent', null, at(4), 'other-member');
      await driver.textChanged(root, 'member');
      expect(await driver.requests([root, reply])).toEqual([
        { id: own, reason: null },
        { id: others, reason: 'TEXT_CHANGED' },
        { id: refused, reason: 'NOT_ALLOWED' },
        { id: elsewhere, reason: null },
      ]);
      expect(await driver.lastDelivered(root, 'other-agent')).toBe(elsewhere);
    });

    it('keeps a request as not sent when its text is not the one it was made against any more', async () => {
      const root = await driver.comment(null);
      await driver.rewrite(root);
      const late = await driver.request(root, 'agent', null, at(1));
      const refused = await driver.request(root, 'agent', 'NOT_ALLOWED', at(2));
      expect(await driver.requests([root])).toEqual([{ id: late, reason: 'TEXT_CHANGED' }, { id: refused, reason: 'NOT_ALLOWED' }]);
      expect(await driver.lastDelivered(root, 'agent')).toBeNull();
    });

    it('never leaves a request standing for a text that changed at the same moment', async () => {
      for (let round = 0; round < 10; round += 1) {
        const root = await driver.comment(null);
        await Promise.all([
          driver.request(root, 'agent', null, at(1), 'other-member'),
          driver.rewrite(root).then(() => driver.textChanged(root, 'member')),
        ]);
        expect(await driver.requests([root])).toMatchObject([{ reason: 'TEXT_CHANGED' }]);
      }
    });

    it('forgets the mentions and requests of a deleted thread', async () => {
      const root = await driver.comment(null);
      const reply = await driver.comment(root);
      await driver.mention(reply, ['member']);
      await driver.request(reply, 'agent', null, at(1));
      await driver.deleteComment(root);
      expect(await driver.mentioned([root, reply])).toEqual([]);
      expect(await driver.requests([root, reply])).toEqual([]);
      expect(await driver.lastDelivered(root, 'agent')).toBeNull();
    });
  });
}
