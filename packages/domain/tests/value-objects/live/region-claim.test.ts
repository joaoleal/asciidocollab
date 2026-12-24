import { AgentGrantId } from '../../../src/value-objects/ids/agent-grant-id';
import { REGION_CLAIM_LIFETIME_MS, RegionClaim } from '../../../src/value-objects/live/region-claim';

const GRANT = AgentGrantId.create('550e8400-e29b-41d4-a716-446655440060');
const OTHER_GRANT = AgentGrantId.create('550e8400-e29b-41d4-a716-446655440061');
const NOW = new Date('2026-12-21T10:00:00.000Z');
const later = (ms: number): Date => new Date(NOW.getTime() + ms);

const claimOver = (from: number, to: number): RegionClaim =>
  RegionClaim.create({
    id: 'claim-1',
    sessionId: 'session-1',
    grantId: GRANT,
    holder: { agentName: 'Claude', onBehalfOf: 'Alice' },
    anchor: new Uint8Array([1, 2, 3]),
    range: { from, to },
    lastRequestAt: NOW,
  });

describe('RegionClaim', () => {
  it('lives five minutes after its agent\'s last request', () => {
    const claim = claimOver(10, 20);
    expect(REGION_CLAIM_LIFETIME_MS).toBe(300_000);
    expect(claim.expiresAt).toEqual(later(300_000));
    expect(claim.isLive(later(299_999))).toBe(true);
    expect(claim.isLive(later(300_000))).toBe(false);
  });

  it('does not change when the date it was made with does', () => {
    const lastRequestAt = new Date(NOW);
    const claim = RegionClaim.create({
      id: 'claim-1', sessionId: 'session-1', grantId: GRANT, holder: { agentName: 'Claude', onBehalfOf: 'Alice' }, anchor: new Uint8Array(), range: { from: 0, to: 1 }, lastRequestAt,
    });
    lastRequestAt.setFullYear(1999);
    expect(claim.expiresAt).toEqual(later(300_000));
  });

  it('starts its five minutes again when its agent makes another request', () => {
    const renewed = claimOver(10, 20).renewed(later(60_000));
    expect(renewed.expiresAt).toEqual(later(360_000));
    expect(renewed.range).toEqual({ from: 10, to: 20 });
    expect(renewed.renewed(NOW).expiresAt).toEqual(later(360_000));
  });

  it('keeps everything but its place when the text around it moves', () => {
    const moved = claimOver(10, 20).movedTo({ from: 15, to: 30 });
    expect(moved.range).toEqual({ from: 15, to: 30 });
    expect(moved.expiresAt).toEqual(later(300_000));
    expect(moved.sessionId).toBe('session-1');
  });

  it.each([
    [{ from: 0, to: 10 }, false],
    [{ from: 0, to: 11 }, true],
    [{ from: 12, to: 14 }, true],
    [{ from: 19, to: 40 }, true],
    [{ from: 20, to: 40 }, false],
    [{ from: 15, to: 15 }, true],
    [{ from: 10, to: 10 }, false],
    [{ from: 20, to: 20 }, false],
  ])('covers %j: %s', (range, covered) => {
    expect(claimOver(10, 20).overlaps(range)).toBe(covered);
  });

  it('overlaps another claim of the same empty place', () => {
    expect(claimOver(10, 10).overlaps({ from: 10, to: 10 })).toBe(true);
    expect(claimOver(10, 10).overlaps({ from: 11, to: 11 })).toBe(false);
  });

  it('refuses other grants only', () => {
    const claim = claimOver(10, 20);
    expect(claim.isHeldBy(GRANT)).toBe(true);
    expect(claim.isHeldBy(OTHER_GRANT)).toBe(false);
    expect(claim.isHeldBy(null)).toBe(false);
  });

  it.each([{ from: -1, to: 2 }, { from: 3, to: 2 }, { from: 0.5, to: 2 }, { from: 0, to: 2.5 }])('refuses the malformed range %j', (range) => {
    expect(() => claimOver(range.from, range.to)).toThrow('range');
  });
});
