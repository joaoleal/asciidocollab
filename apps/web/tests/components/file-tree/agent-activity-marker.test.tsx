import { render, screen } from '@testing-library/react';
import type { ActiveProjectAgentDto } from '@asciidocollab/shared';
import { AgentActivityMarker, agentsByFile } from '@/components/file-tree/agent-activity-marker';

/**
 * Builds an active agent row.
 *
 * @param overrides - The fields that differ from an agent reading one file.
 * @returns The row.
 */
function agent(overrides: Partial<ActiveProjectAgentDto> = {}): ActiveProjectAgentDto {
  return {
    grantId: 'g1',
    agentName: 'Writer',
    userName: 'Eddie',
    own: false,
    state: 'ACTIVE',
    activity: 'READING',
    files: [{ fileNodeId: 'f1', path: 'install.adoc' }],
    lastActivityAt: '2026-12-20T12:00:00.000Z',
    activeUntil: '2026-12-20T12:10:00.000Z',
    allowedActions: [],
    ...overrides,
  };
}

describe('AgentActivityMarker', () => {
  it('renders nothing when no agent works in the file', () => {
    const { container } = render(<AgentActivityMarker agents={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('names each agent, its member and what it does, in the accessible name and on hover', () => {
    render(<AgentActivityMarker agents={[agent(), agent({ grantId: 'g2', agentName: 'Editor', userName: 'Ana', activity: 'EDITING' })]} />);
    const marker = screen.getByRole('img', { name: 'AI agents working here: Writer for Eddie (reading), Editor for Ana (editing)' });
    expect(marker).toHaveAttribute('title', 'Writer for Eddie (reading), Editor for Ana (editing)');
    expect(marker).toHaveAttribute('tabindex', '0');
    expect(marker.className).toContain('var(--agent)');
  });

  it('says one agent in the singular', () => {
    render(<AgentActivityMarker agents={[agent()]} />);
    expect(screen.getByRole('img', { name: 'AI agent working here: Writer for Eddie (reading)' })).toBeInTheDocument();
  });
});

describe('agentsByFile', () => {
  it('groups agents under every file they used, each agent once per file', () => {
    const writer = agent({ files: [{ fileNodeId: 'f1', path: 'a.adoc' }, { fileNodeId: 'f2', path: 'b.adoc' }] });
    const editor = agent({ grantId: 'g2', files: [{ fileNodeId: 'f1', path: 'a.adoc' }] });
    const byFile = agentsByFile([writer, editor]);
    expect(byFile.get('f1')).toEqual([writer, editor]);
    expect(byFile.get('f2')).toEqual([writer]);
    expect(byFile.get('f3')).toBeUndefined();
  });
});
