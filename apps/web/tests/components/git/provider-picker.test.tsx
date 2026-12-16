import { fireEvent, render, screen } from '@testing-library/react';
import { AccountUsernameField, GitProviderPicker, ServerUrlField } from '@/components/git/provider-picker';

describe('GitProviderPicker', () => {
  it('offers both Bitbucket products by name, beside GitHub and GitLab', () => {
    render(<GitProviderPicker value="github" onChange={jest.fn()} disabled={false} />);

    expect(screen.getAllByRole('radio').map((radio) => radio.textContent)).toEqual([
      'GitHub',
      'GitLab',
      'Bitbucket Cloud',
      'Bitbucket Data Center',
    ]);
  });

  it('marks the current provider and reports a pick', () => {
    const onChange = jest.fn();
    render(<GitProviderPicker value="bitbucket" onChange={onChange} disabled={false} />);

    expect(screen.getByRole('radio', { name: 'Bitbucket Cloud' })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(screen.getByRole('radio', { name: 'Bitbucket Data Center' }));
    expect(onChange).toHaveBeenCalledWith('bitbucket-datacenter');
  });

  it('cannot be changed while disabled', () => {
    render(<GitProviderPicker value="github" onChange={jest.fn()} disabled />);
    for (const radio of screen.getAllByRole('radio')) expect(radio).toBeDisabled();
  });
});

describe('AccountUsernameField', () => {
  it('renders nothing for a provider that takes no username', () => {
    const { container } = render(
      <AccountUsernameField id="u" provider="bitbucket" value="" onChange={jest.fn()} disabled={false} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('asks Bitbucket Data Center for the username behind a personal token, saying when to leave it blank', () => {
    const onChange = jest.fn();
    render(<AccountUsernameField id="u" provider="bitbucket-datacenter" value="" onChange={onChange} disabled={false} />);

    const input = screen.getByLabelText(/username/i);
    expect(input).toHaveAccessibleDescription(/leave blank for a project or repository token/i);
    expect(input).toHaveAttribute('autocomplete', 'off');
    fireEvent.change(input, { target: { value: 'jsmith' } });
    expect(onChange).toHaveBeenCalledWith('jsmith');
  });
});

describe('ServerUrlField', () => {
  it('renders nothing for a provider whose server is fixed', () => {
    const { container } = render(
      <ServerUrlField id="server" provider="bitbucket" value="" onChange={jest.fn()} disabled={false} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('asks Bitbucket Data Center for its server URL and reports edits', () => {
    const onChange = jest.fn();
    render(
      <ServerUrlField
        id="server"
        provider="bitbucket-datacenter"
        value="https://bitbucket.corp.example"
        onChange={onChange}
        disabled={false}
      />,
    );

    const field = screen.getByLabelText('Data Center server URL');
    expect(field).toHaveValue('https://bitbucket.corp.example');
    expect(field).toHaveAccessibleDescription(/repository URL must sit under it/);
    fireEvent.change(field, { target: { value: 'https://git.corp.example' } });
    expect(onChange).toHaveBeenCalledWith('https://git.corp.example');
  });

  it('is locked while disabled', () => {
    render(<ServerUrlField id="server" provider="bitbucket-datacenter" value="" onChange={jest.fn()} disabled />);
    expect(screen.getByLabelText('Data Center server URL')).toBeDisabled();
  });
});
