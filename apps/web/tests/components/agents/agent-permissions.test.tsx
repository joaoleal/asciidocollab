import { fireEvent, render, screen, within } from '@testing-library/react';
import { PermissionChoices, PermissionOverview, SCOPE_WORDS, accessLevel } from '@/components/agents/agent-permissions';

describe('agent permissions', () => {
  it.each([
    [['projects:read', 'git:read'], 'Only reads'],
    [['files:read', 'review:write'], 'Reads and suggests'],
    [['files:read', 'review:write', 'files:write'], 'Makes changes itself'],
    [['files:read', 'git:commit'], 'Makes changes itself'],
    [['files:read', 'something:new'], 'Makes changes itself'],
  ])('says how far %j goes', (scopes, words) => {
    expect(accessLevel(scopes)).toBe(words);
  });

  it('shows every permission there is, and says in words which are not allowed', () => {
    render(<PermissionOverview scopes={['files:read']} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(Object.keys(SCOPE_WORDS).length);
    expect(screen.getByText('Read files').closest('li')).toHaveTextContent('Read files');
    expect(screen.getByText('Read files').closest('li')).not.toHaveTextContent('Not allowed');
    expect(screen.getByText('Edit files directly').closest('li')).toHaveTextContent('Not allowed:Edit files directly');
  });

  it('shows a permission it has no words for among those that change something', () => {
    render(<PermissionOverview scopes={['something:new']} />);
    expect(within(screen.getByRole('list', { name: 'Change permissions' })).getByText('something:new')).toBeInTheDocument();
  });

  it('offers only what was asked for, and reports a tick with its permission', () => {
    const onToggle = jest.fn();
    render(<PermissionChoices offered={['files:read', 'files:write']} chosen={new Set(['files:read'])} onToggle={onToggle} />);
    expect(screen.getAllByRole('checkbox')).toHaveLength(2);
    expect(screen.getByRole('checkbox', { name: 'Read files' })).toBeChecked();
    fireEvent.click(within(screen.getByRole('group', { name: 'Change' })).getByRole('checkbox', { name: 'Edit files directly' }));
    expect(onToggle).toHaveBeenCalledWith('files:write', true);
  });

  it('leaves out a group nothing was asked for in', () => {
    render(<PermissionChoices offered={['files:read']} chosen={new Set()} onToggle={jest.fn()} />);
    expect(screen.queryByRole('group', { name: 'Change' })).not.toBeInTheDocument();
  });
});
