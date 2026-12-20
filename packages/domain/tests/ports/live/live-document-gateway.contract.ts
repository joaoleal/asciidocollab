/**
 * @file Behaviour every `LiveDocumentGateway` adapter must show, run against the in-memory fake here and
 * against the Yjs adapter in `apps/collab`.
 */
import type { LiveDocumentGateway } from '../../../src/ports/live/live-document-gateway';
import type { ChangeAttribution, LiveDocumentKey } from '../../../src/ports/storage/collaborative-document-service';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { UserId } from '../../../src/value-objects/ids/user-id';
import { YjsStateId } from '../../../src/value-objects/ids/yjs-state-id';

const PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440030');

/** A document key for the contract; the adapter maps it to its own room. */
export const GATEWAY_CONTRACT_DOCUMENT: LiveDocumentKey = {
  projectId: PROJECT,
  yjsStateId: YjsStateId.create('550e8400-e29b-41d4-a716-446655440031'),
};

/** A second document key, for the checks that two documents do not wait for each other. */
export const GATEWAY_CONTRACT_OTHER_DOCUMENT: LiveDocumentKey = {
  projectId: PROJECT,
  yjsStateId: YjsStateId.create('550e8400-e29b-41d4-a716-446655440032'),
};

const PERSON: ChangeAttribution = { userId: UserId.create('550e8400-e29b-41d4-a716-446655440033'), grantId: null, agentName: null };

/** A gateway under test and how to put text in its documents. */
export interface GatewayUnderTest {
  /** The adapter. */
  readonly gateway: LiveDocumentGateway;
  /**
   * Gives a document its text before the test, as a stored file would.
   *
   * @param document - One of the contract's document keys.
   * @param text - Its text.
   * @returns Once the document holds the text.
   */
  seed(document: LiveDocumentKey, text: string): Promise<void>;
  /**
   * Frees what the adapter holds.
   *
   * @returns Once everything is closed.
   */
  close(): Promise<void>;
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

/**
 * Registers the contract's tests.
 *
 * @param makeGateway - Builds a gateway with no document loaded; called before every test.
 */
export function describeLiveDocumentGatewayContract(makeGateway: () => Promise<GatewayUnderTest>): void {
  describe('LiveDocumentGateway contract', () => {
    let subject: GatewayUnderTest;

    beforeEach(async () => {
      subject = await makeGateway();
    });

    afterEach(async () => {
      await subject.close();
    });

    it('reads the text of a dormant document by loading it', async () => {
      await subject.seed(GATEWAY_CONTRACT_DOCUMENT, 'line one\nline two\n');
      const text = await subject.gateway.transact(GATEWAY_CONTRACT_DOCUMENT, null, (live) => live.text());
      expect(text).toBe('line one\nline two\n');
    });

    it('lands every replace of one transaction, each on the text left by the one before', async () => {
      await subject.seed(GATEWAY_CONTRACT_DOCUMENT, 'alpha beta gamma');
      await subject.gateway.transact(GATEWAY_CONTRACT_DOCUMENT, PERSON, (live) => {
        live.replace({ from: 11, to: 16 }, 'GAMMA');
        live.replace({ from: 0, to: 5 }, 'A');
      });
      expect(await subject.gateway.transact(GATEWAY_CONTRACT_DOCUMENT, null, (live) => live.text())).toBe('A beta GAMMA');
    });

    it('makes anchors that follow their range through later edits, across transactions', async () => {
      await subject.seed(GATEWAY_CONTRACT_DOCUMENT, 'one two three');
      const anchor = await subject.gateway.transact(GATEWAY_CONTRACT_DOCUMENT, null, (live) => live.anchorFor({ from: 4, to: 7 }));
      await subject.gateway.transact(GATEWAY_CONTRACT_DOCUMENT, PERSON, (live) => live.replace({ from: 0, to: 0 }, '>> '));
      const found = await subject.gateway.transact(GATEWAY_CONTRACT_DOCUMENT, null, (live) => {
        const range = live.resolve(anchor);
        return range === null ? null : live.text().slice(range.from, range.to);
      });
      expect(found).toBe('two');
    });

    it('answers null for an anchor that does not resolve', async () => {
      await subject.seed(GATEWAY_CONTRACT_DOCUMENT, 'text');
      const range = await subject.gateway.transact(GATEWAY_CONTRACT_DOCUMENT, null, (live) => live.resolve(new Uint8Array([1, 2, 3])));
      expect(range).toBeNull();
    });

    it('never runs two exclusive works on one document at the same time', async () => {
      await subject.seed(GATEWAY_CONTRACT_DOCUMENT, '');
      let running = 0;
      let most = 0;
      const work = async (): Promise<void> => {
        running += 1;
        most = Math.max(most, running);
        await tick();
        await tick();
        running -= 1;
      };
      await Promise.all(Array.from({ length: 6 }, () => subject.gateway.exclusive(GATEWAY_CONTRACT_DOCUMENT, work)));
      expect(most).toBe(1);
    });

    it('runs exclusive works on one document in the order they came', async () => {
      const order: number[] = [];
      await Promise.all(
        [1, 2, 3].map((n) =>
          subject.gateway.exclusive(GATEWAY_CONTRACT_DOCUMENT, async () => {
            await tick();
            order.push(n);
          }),
        ),
      );
      expect(order).toEqual([1, 2, 3]);
    });

    it('lets exclusive works on two documents overlap', async () => {
      let running = 0;
      let most = 0;
      const work = async (): Promise<void> => {
        running += 1;
        most = Math.max(most, running);
        await tick();
        running -= 1;
      };
      await Promise.all([
        subject.gateway.exclusive(GATEWAY_CONTRACT_DOCUMENT, work),
        subject.gateway.exclusive(GATEWAY_CONTRACT_OTHER_DOCUMENT, work),
      ]);
      expect(most).toBe(2);
    });

    it('frees a document after exclusive work fails and passes the failure on', async () => {
      await expect(
        subject.gateway.exclusive(GATEWAY_CONTRACT_DOCUMENT, async () => {
          throw new Error('work failed');
        }),
      ).rejects.toThrow('work failed');
      await expect(subject.gateway.exclusive(GATEWAY_CONTRACT_DOCUMENT, async () => 'next')).resolves.toBe('next');
    });

    it('lets a transaction run inside exclusive work on the same document', async () => {
      await subject.seed(GATEWAY_CONTRACT_DOCUMENT, 'abc');
      const text = await subject.gateway.exclusive(GATEWAY_CONTRACT_DOCUMENT, () =>
        subject.gateway.transact(GATEWAY_CONTRACT_DOCUMENT, null, (live) => live.text()),
      );
      expect(text).toBe('abc');
    });
  });
}
