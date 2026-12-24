/**
 * @file Behaviour every `LiveDocumentGateway` adapter must show, run against the in-memory fake here and
 * against the Yjs adapter in `apps/collab`.
 */
import type { LiveTextDocument } from '../../../src/ports/live/live-document-gateway';
import type { DocumentKeyOf, LiveContractFixtures } from './live-contract-fixtures';

/** A change attribution over the caller's id classes. */
export interface AttributionOf<U, G> {
  /** The person. */
  readonly userId: U;
  /** The agent's grant, or null. */
  readonly grantId: G | null;
  /** The agent's name, or null. */
  readonly agentName: string | null;
}

/** The gateway's shape over the caller's id classes. */
export interface GatewayLike<K, A> {
  exclusive<T>(document: K, work: () => Promise<T>): Promise<T>;
  transact<T>(document: K, attribution: A | null, work: (live: LiveTextDocument) => T): Promise<T>;
  isLoaded(document: K): Promise<boolean>;
}

/** A gateway under test and how to put text in its documents. */
export interface GatewayUnderTest<K, A> {
  /** The adapter. */
  readonly gateway: GatewayLike<K, A>;
  /**
   * Gives a document its text before the test, as a stored file would.
   *
   * @param document - One of the fixtures' document keys.
   * @param text - Its text.
   * @returns Once the document holds the text.
   */
  seed(document: K, text: string): Promise<void>;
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
 * @param fixtures - Keys and the person built from the caller's id classes.
 * @param makeGateway - Builds a gateway with no document loaded; called before every test.
 */
export function describeLiveDocumentGatewayContract<P, Y, U, G, F>(
  fixtures: LiveContractFixtures<P, Y, U, G, F>,
  makeGateway: () => Promise<GatewayUnderTest<DocumentKeyOf<P, Y>, AttributionOf<U, G>>>,
): void {
  const GATEWAY_CONTRACT_DOCUMENT = fixtures.document;
  const GATEWAY_CONTRACT_OTHER_DOCUMENT = fixtures.otherDocument;
  const PERSON: AttributionOf<U, G> = { userId: fixtures.person, grantId: null, agentName: null };

  describe('LiveDocumentGateway contract', () => {
    let subject: GatewayUnderTest<DocumentKeyOf<P, Y>, AttributionOf<U, G>>;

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

    it('refuses a replace in a read', async () => {
      await subject.seed(GATEWAY_CONTRACT_DOCUMENT, 'text');
      await expect(subject.gateway.transact(GATEWAY_CONTRACT_DOCUMENT, null, (live) => live.replace({ from: 0, to: 1 }, 'T'))).rejects.toThrow();
      expect(await subject.gateway.transact(GATEWAY_CONTRACT_DOCUMENT, null, (live) => live.text())).toBe('text');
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

    it('makes anchors that keep covering their range when it is typed into or partly removed', async () => {
      await subject.seed(GATEWAY_CONTRACT_DOCUMENT, 'one two three');
      const anchor = await subject.gateway.transact(GATEWAY_CONTRACT_DOCUMENT, null, (live) => live.anchorFor({ from: 4, to: 7 }));
      const covered = () =>
        subject.gateway.transact(GATEWAY_CONTRACT_DOCUMENT, null, (live) => {
          const range = live.resolve(anchor);
          return range === null ? null : live.text().slice(range.from, range.to);
        });
      await subject.gateway.transact(GATEWAY_CONTRACT_DOCUMENT, PERSON, (live) => live.replace({ from: 5, to: 5 }, 'ypedin'));
      expect(await covered()).toBe('typedinwo');
      await subject.gateway.transact(GATEWAY_CONTRACT_DOCUMENT, PERSON, (live) => live.replace({ from: 5, to: 11 }, ''));
      expect(await covered()).toBe('two');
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
