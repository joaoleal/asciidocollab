import { render, screen } from '@testing-library/react';
import { AgentBadge } from '@/components/agents/agent-badge';

describe('AgentBadge', () => {
  it('names the agent and the member it acts for in text, and says it is an AI agent', () => {
    render(<AgentBadge agentName="Writer" userName="Eddie" />);
    const badge = screen.getByTestId('agent-badge');
    expect(badge).toHaveTextContent('Writer for Eddie');
    expect(badge).toHaveAccessibleName('AI agent Writer for Eddie');
  });

  it('draws in the agent colour', () => {
    render(<AgentBadge agentName="Writer" userName="Eddie" />);
    expect(screen.getByTestId('agent-badge').className).toContain('var(--agent)');
  });

  it('renders an agent name as plain text, never as markup', () => {
    render(<AgentBadge agentName="<b>Writer</b>" userName="Eddie" />);
    expect(screen.getByTestId('agent-badge')).toHaveTextContent('<b>Writer</b> for Eddie');
    expect(screen.getByTestId('agent-badge').querySelector('b')).toBeNull();
  });
});
