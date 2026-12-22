import { act, renderHook } from '@testing-library/react';
import type { ActiveProjectAgentDto, AgentFileWriteEventDto } from '@asciidocollab/shared';
import { useAgentFileNotice } from '@/hooks/use-agent-file-notice';
import type { ProjectEventHandlers } from '@/hooks/use-file-tree-events';

let eventHandlers: ProjectEventHandlers = {};
jest.mock('@/hooks/use-file-tree-events', () => ({
  useFileTreeEvents: (_projectId: string, handlers: ProjectEventHandlers) => {
    eventHandlers = handlers;
  },
}));

const WRITER: ActiveProjectAgentDto = {
  grantId: 'g1',
  agentName: 'Writer',
  userName: 'Eddie',
  own: false,
  state: 'ACTIVE',
  activity: 'EDITING',
  files: [],
  lastActivityAt: '2026-12-20T10:00:00.000Z',
  activeUntil: '2026-12-20T10:05:00.000Z',
  allowedActions: [],
};

/**
 * Builds an agent's file write.
 *
 * @param overrides - What differs from an unapproved deletion of `f1` by `g1`.
 * @returns The event.
 */
function written(overrides: Partial<AgentFileWriteEventDto> = {}): AgentFileWriteEventDto {
  return { type: 'agent-file-changed', change: 'deleted', fileNodeId: 'f1', grantId: 'g1', approved: false, ...overrides };
}

/** Delivers an event to the hook. */
function deliver(event: AgentFileWriteEventDto): void {
  act(() => eventHandlers.onAgentFileChanged?.(event));
}

describe('useAgentFileNotice', () => {
  it.each(['deleted', 'moved'] as const)('tells that an agent %s the open file without approval, naming the agent', (change) => {
    const { result } = renderHook(() => useAgentFileNotice('p1', 'f1', [WRITER]));
    expect(result.current.notice).toBeNull();
    deliver(written({ change }));
    expect(result.current.notice).toEqual({ agentName: 'Writer', change });
  });

  it('says nothing about another file, an approved change, or a new or replaced file', () => {
    const { result } = renderHook(() => useAgentFileNotice('p1', 'f1', [WRITER]));
    deliver(written({ fileNodeId: 'f2' }));
    deliver(written({ approved: true }));
    deliver(written({ change: 'created' }));
    deliver(written({ change: 'replaced' }));
    expect(result.current.notice).toBeNull();
  });

  it('names the agent once the list of active agents knows it', () => {
    const { result, rerender } = renderHook(({ agents }) => useAgentFileNotice('p1', 'f1', agents), {
      initialProps: { agents: [] as ActiveProjectAgentDto[] },
    });
    deliver(written());
    expect(result.current.notice).toEqual({ agentName: null, change: 'deleted' });
    rerender({ agents: [WRITER] });
    expect(result.current.notice).toEqual({ agentName: 'Writer', change: 'deleted' });
  });

  it('goes away when dismissed, and when another file is opened', () => {
    const { result, rerender } = renderHook(({ file }) => useAgentFileNotice('p1', file, [WRITER]), { initialProps: { file: 'f1' } });
    deliver(written());
    act(() => result.current.dismiss());
    expect(result.current.notice).toBeNull();
    deliver(written());
    rerender({ file: 'f2' });
    expect(result.current.notice).toBeNull();
  });
});
