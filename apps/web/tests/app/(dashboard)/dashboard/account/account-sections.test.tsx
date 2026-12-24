import { fireEvent, render, screen } from '@testing-library/react';
import { AccountSections } from '@/app/(dashboard)/dashboard/account/account-sections';
import { resolveAccountSection } from '@/app/(dashboard)/dashboard/account/account-section-registry';

const PANELS = {
  profile: <p>Profile panel</p>,
  password: <p>Password panel</p>,
  email: <p>Email panel</p>,
  agents: <p>Agents panel</p>,
};

describe('AccountSections', () => {
  it('offers profile, password, email and connected agents, showing only the selected one', () => {
    render(<AccountSections initial="password" panels={PANELS} />);
    const nav = screen.getByRole('navigation', { name: 'Account sections' });
    expect(nav).toBeInTheDocument();
    for (const name of ['Profile', 'Password', 'Email', 'Connected agents']) {
      expect(screen.getByRole('link', { name })).toBeInTheDocument();
    }
    expect(screen.getByText('Password panel')).toBeInTheDocument();
    expect(screen.queryByText('Profile panel')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Password' })).toHaveAttribute('aria-current', 'page');
  });

  it('switches section in place and records it in the address', () => {
    globalThis.history.replaceState(null, '', '/dashboard/account?confirmed=email');
    render(<AccountSections initial="profile" panels={PANELS} />);
    fireEvent.click(screen.getByRole('link', { name: 'Connected agents' }));
    expect(screen.getByText('Agents panel')).toBeInTheDocument();
    expect(screen.queryByText('Profile panel')).not.toBeInTheDocument();
    expect(globalThis.location.search).toBe('?section=agents');
  });

  it('links each section for a new tab', () => {
    render(<AccountSections initial="profile" panels={PANELS} />);
    expect(screen.getByRole('link', { name: 'Email' })).toHaveAttribute('href', '/dashboard/account?section=email');
  });
});

describe('resolveAccountSection', () => {
  it('accepts a known section and falls back to the profile', () => {
    expect(resolveAccountSection('agents')).toBe('agents');
    expect(resolveAccountSection('nope')).toBe('profile');
    expect(resolveAccountSection(undefined)).toBe('profile');
  });
});
