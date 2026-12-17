import { fireEvent, render, screen } from '@testing-library/react';
import { GitProviderPicker, TokenTypeField } from '@/components/git/provider-picker';

describe('GitProviderPicker', () => {
  it('offers both Bitbucket products by name, beside GitHub and GitLab, as one labelled select', () => {
    render(<GitProviderPicker id="p" value="github" onChange={jest.fn()} disabled={false} availability={{}} />);

    const select = screen.getByRole('combobox', { name: 'Provider' });
    expect(select.tagName).toBe('SELECT');
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'GitHub',
      'GitLab',
      'Bitbucket Cloud',
      'Bitbucket Data Center',
    ]);
  });

  it('shows the current provider and reports a pick', () => {
    const onChange = jest.fn();
    render(<GitProviderPicker id="p" value="bitbucket" onChange={onChange} disabled={false} availability={{}} />);

    const select = screen.getByRole('combobox', { name: 'Provider' });
    expect(select).toHaveValue('bitbucket');
    fireEvent.change(select, { target: { value: 'bitbucket-datacenter' } });
    expect(onChange).toHaveBeenCalledWith('bitbucket-datacenter');
  });

  it('cannot be changed while disabled', () => {
    render(<GitProviderPicker id="p" value="github" onChange={jest.fn()} disabled availability={{}} />);
    expect(screen.getByRole('combobox', { name: 'Provider' })).toBeDisabled();
  });

  it('offers a provider this server turned off only as a disabled option saying why, so nothing can be typed for it', () => {
    render(
      <GitProviderPicker
        id="p"
        value="github"
        onChange={jest.fn()}
        disabled={false}
        availability={{ 'bitbucket-datacenter': { provider: 'bitbucket-datacenter', available: false, reason: 'datacenter_servers_disabled' } }}
      />,
    );

    const option = screen.getByRole('option', { name: /Bitbucket Data Center/ });
    expect(option).toBeDisabled();
    expect(option).toHaveTextContent('Bitbucket Data Center (turned off on this server)');
  });

  it('says, once chosen, that only approved Data Center servers can be reached', () => {
    render(
      <GitProviderPicker
        id="p"
        value="bitbucket-datacenter"
        onChange={jest.fn()}
        disabled={false}
        availability={{
          'bitbucket-datacenter': { provider: 'bitbucket-datacenter', available: true, reason: 'datacenter_approved_servers_only' },
        }}
      />,
    );

    expect(screen.getByRole('option', { name: 'Bitbucket Data Center' })).toBeEnabled();
    expect(screen.getByRole('combobox', { name: 'Provider' })).toHaveAccessibleDescription(
      'This server reaches only the Bitbucket Data Center servers an administrator has approved.',
    );
  });

  it('adds no note for a provider offered without restriction', () => {
    render(<GitProviderPicker id="p" value="github" onChange={jest.fn()} disabled={false} availability={{}} />);
    expect(screen.getByRole('combobox', { name: 'Provider' })).not.toHaveAccessibleDescription();
  });
});

describe('TokenTypeField', () => {
  const baseProperties = {
    idBase: 'connect',
    accountUsername: '',
    onTokenKindChange: jest.fn(),
    onAccountUsernameChange: jest.fn(),
    disabled: false,
  };

  it('renders nothing for a provider whose tokens all sign in the same way', () => {
    const { container } = render(<TokenTypeField {...baseProperties} provider="bitbucket" tokenKind="" />);
    expect(container).toBeEmptyDOMElement();
  });

  it('asks a Data Center user which token they hold, as one labelled radio group', () => {
    const onTokenKindChange = jest.fn();
    render(
      <TokenTypeField {...baseProperties} provider="bitbucket-datacenter" tokenKind="personal" onTokenKindChange={onTokenKindChange} />,
    );

    const group = screen.getByRole('group', { name: 'Token type' });
    expect(group).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Personal token (mine)' })).toBeChecked();
    fireEvent.click(screen.getByRole('radio', { name: 'Project or repository token' }));
    expect(onTokenKindChange).toHaveBeenCalledWith('project');
  });

  it('reveals a required username field for a personal token', () => {
    const onAccountUsernameChange = jest.fn();
    render(
      <TokenTypeField
        {...baseProperties}
        provider="bitbucket-datacenter"
        tokenKind="personal"
        onAccountUsernameChange={onAccountUsernameChange}
      />,
    );

    const input = screen.getByRole('textbox', { name: 'Your Bitbucket username' });
    expect(input).toBeRequired();
    expect(input).toHaveAttribute('autocomplete', 'off');
    fireEvent.change(input, { target: { value: 'jsmith' } });
    expect(onAccountUsernameChange).toHaveBeenCalledWith('jsmith');
  });

  it('asks for no username for a project or repository token', () => {
    render(<TokenTypeField {...baseProperties} provider="bitbucket-datacenter" tokenKind="project" />);
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('is locked while disabled', () => {
    render(<TokenTypeField {...baseProperties} provider="bitbucket-datacenter" tokenKind="personal" disabled />);
    for (const radio of screen.getAllByRole('radio')) expect(radio).toBeDisabled();
    expect(screen.getByRole('textbox', { name: 'Your Bitbucket username' })).toBeDisabled();
  });
});
