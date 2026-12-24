/**
 * @file Behaviour every `AgentConsentDecisions` adapter must show, run against the in-memory fake here and
 * against the Prisma adapter in `packages/infrastructure`.
 */
import type { AgentConsentDecisions } from '../../../src/ports/agent/agent-consent-decisions';

const EARLY = new Date('2026-12-20T12:00:00.000Z');
const LATE = new Date('2026-12-20T12:10:00.000Z');

/**
 * Registers the contract's tests.
 *
 * @param makeDecisions - Builds the store over an empty table, or several handles on one shared table
 *   (one per API process); called before every test.
 */
export function describeAgentConsentDecisionsContract(makeDecisions: () => Promise<readonly AgentConsentDecisions[]>): void {
  describe('AgentConsentDecisions contract', () => {
    let handles: readonly AgentConsentDecisions[];
    let decisions: AgentConsentDecisions;

    beforeEach(async () => {
      handles = await makeDecisions();
      const [first] = handles;
      if (first === undefined) throw new Error('no store');
      decisions = first;
    });

    it('records a request as decided the first time and refuses the second', async () => {
      expect(await decisions.decideOnce('request-1', LATE)).toBe(true);
      expect(await decisions.decideOnce('request-1', LATE)).toBe(false);
    });

    it('decides each request on its own', async () => {
      expect(await decisions.decideOnce('request-1', LATE)).toBe(true);
      expect(await decisions.decideOnce('request-2', LATE)).toBe(true);
    });

    it('lets exactly one of many racing decisions of a request through, whichever process takes them', async () => {
      const answers = await Promise.all(
        Array.from({ length: 20 }, (_, index) => handles[index % handles.length]?.decideOnce('request-race', LATE) ?? Promise.resolve(false)),
      );
      expect(answers.filter(Boolean)).toHaveLength(1);
    });

    it('forgets only the decisions whose request expired', async () => {
      await decisions.decideOnce('request-old', EARLY);
      await decisions.decideOnce('request-new', LATE);
      expect(await decisions.expireBefore(EARLY)).toBe(1);
      expect(await decisions.expireBefore(EARLY)).toBe(0);
      expect(await decisions.decideOnce('request-new', LATE)).toBe(false);
    });
  });
}
