import { DeadlineExceededError, ReportAgentSessionsUseCase } from '../../../src';
import type { SessionToReport } from '../../../src';
import { ALICE, DOCUMENT, PROJECT } from './live-world';
import { presenceWorld, SECOND, WRITER } from './presence-world';

const MINUTE = 60_000;

async function world() {
  const live = await presenceWorld();
  const session = (sessionId: string): SessionToReport => ({
    projectId: PROJECT,
    sessionId,
    presence: WRITER,
    mayClaim: true,
    seen: [...live.starts].map(([{ yjsStateId }, version]) => ({ yjsStateId, version })),
  });
  return { ...live, session, report: new ReportAgentSessionsUseCase(live), soon: () => new Date(live.clock.now().getTime() + 1000) };
}

describe('ReportAgentSessionsUseCase', () => {
  it('renews each session with its claims and tells what others changed in its documents', async () => {
    const live = await world();
    await live.show('s1', WRITER, [live.lines(2, 2)]);
    await live.write(ALICE, 5, 5, 'x');
    live.clock.advance(4 * MINUTE);
    const result = await live.report.execute([live.session('s1')], live.soon());
    expect(result).toMatchObject({
      success: true,
      value: [
        { sessionId: 's1', yjsStateId: DOCUMENT.yjsStateId, changes: { kind: 'changes', changes: [{ by: ALICE, lines: { from: 2, to: 2 }, text: null, overlapsClaim: true }] } },
        { sessionId: 's1', yjsStateId: SECOND.yjsStateId, changes: { kind: 'changes', changes: [] } },
      ],
    });
    live.clock.advance(4 * MINUTE);
    expect(await live.claims.liveFor(DOCUMENT, live.clock.now())).toHaveLength(1);
  });

  it('gives up the claims of a session whose agent may not claim any more', async () => {
    const live = await world();
    await live.show('s1', WRITER, [live.lines(2, 2)]);
    await live.write(ALICE, 5, 5, 'x');
    const result = await live.report.execute([{ ...live.session('s1'), mayClaim: false }], live.soon());
    expect(result).toMatchObject({ success: true, value: [{ changes: { changes: [{ overlapsClaim: false }] } }, {}] });
    expect(await live.claims.liveFor(DOCUMENT, live.clock.now())).toEqual([]);
    expect(await live.publisher.entries()).toMatchObject([{ sessionId: 's1', claims: [] }]);
  });

  it('shows a session again that was lost with a restart', async () => {
    const live = await world();
    await live.report.execute([live.session('s1')], live.soon());
    const entries = await live.publisher.entries();
    expect(entries.map(({ sessionId }) => sessionId)).toEqual(['s1']);
  });

  it('does nothing past its deadline', async () => {
    const live = await world();
    const deadline = live.soon();
    live.clock.advance(1001);
    const result = await live.report.execute([live.session('s1')], deadline);
    expect(!result.success && result.error).toBeInstanceOf(DeadlineExceededError);
    expect(await live.publisher.entries()).toEqual([]);
  });
});
