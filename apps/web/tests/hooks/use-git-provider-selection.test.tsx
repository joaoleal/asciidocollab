import { act, renderHook } from '@testing-library/react';
import { useGitProviderSelection } from '@/hooks/use-git-provider-selection';

describe('useGitProviderSelection', () => {
  it('starts with no provider chosen, GitHub standing in, so picking GitHub is a real choice', () => {
    const { result } = renderHook(() => useGitProviderSelection());
    expect(result.current.provider).toBe('github');
    expect(result.current.providerUnchosen).toBe(true);

    act(() => result.current.chooseProvider('github'));
    expect(result.current.providerUnchosen).toBe(false);
  });

  it('counts a provider a URL names as chosen, and keeps it while the URL is still being edited', () => {
    const { result } = renderHook(() => useGitProviderSelection());
    act(() => result.current.noteRemoteUrl('https://github.com/acme/handbook.git'));
    expect(result.current.providerUnchosen).toBe(false);
    act(() => result.current.noteRemoteUrl(''));
    expect(result.current.providerUnchosen).toBe(false);
  });

  it('follows a pasted URL while the user has not picked a provider', () => {
    const { result } = renderHook(() => useGitProviderSelection());

    act(() => result.current.noteRemoteUrl('https://bitbucket.org/workspace/repo.git'));
    expect(result.current.provider).toBe('bitbucket');

    act(() => result.current.noteRemoteUrl('https://bitbucket.example.com/scm/docs/handbook.git'));
    expect(result.current.provider).toBe('bitbucket-datacenter');
  });

  it('keeps the current provider for a URL it cannot place', () => {
    const { result } = renderHook(() => useGitProviderSelection());
    act(() => result.current.noteRemoteUrl('https://gitlab.com/group/project.git'));
    act(() => result.current.noteRemoteUrl('https://git.example.com/docs/handbook.git'));

    expect(result.current.provider).toBe('gitlab');
  });

  it('never overrides a provider the user picked', () => {
    const { result } = renderHook(() => useGitProviderSelection());
    act(() => result.current.chooseProvider('bitbucket-datacenter'));

    act(() => result.current.noteRemoteUrl('https://bitbucket.org/workspace/repo.git'));
    expect(result.current.provider).toBe('bitbucket-datacenter');

    act(() => result.current.noteRemoteUrl('https://github.com/acme/handbook.git'));
    expect(result.current.provider).toBe('bitbucket-datacenter');
  });

  it('never follows a pasted URL to a provider this server has turned off', () => {
    const { result } = renderHook(() =>
      useGitProviderSelection({ 'bitbucket-datacenter': { provider: 'bitbucket-datacenter', available: false, reason: 'datacenter_servers_disabled' } }),
    );

    act(() => result.current.noteRemoteUrl('https://bitbucket.example.com/scm/docs/handbook.git'));
    expect(result.current.provider).toBe('github');
  });

  it('starts each provider on its most common token type, and keeps the one the user picks', () => {
    const { result } = renderHook(() => useGitProviderSelection());
    expect(result.current.tokenKind).toBe('');

    act(() => result.current.chooseProvider('bitbucket-datacenter'));
    expect(result.current.tokenKind).toBe('personal');

    act(() => result.current.chooseTokenKind('project'));
    expect(result.current.tokenKind).toBe('project');

    act(() => result.current.chooseProvider('github'));
    act(() => result.current.chooseProvider('bitbucket-datacenter'));
    expect(result.current.tokenKind).toBe('personal');
  });

  it('starts a URL-suggested provider on its default token type too', () => {
    const { result } = renderHook(() => useGitProviderSelection());
    act(() => result.current.noteRemoteUrl('https://bitbucket.example.com/scm/docs/handbook.git'));
    expect(result.current.tokenKind).toBe('personal');
  });

  it('asks the user to choose for a self-hosted server it cannot place, instead of keeping GitHub', () => {
    const { result } = renderHook(() => useGitProviderSelection());
    act(() => result.current.noteRemoteUrl('https://gitlab.internal/docs/handbook.git'));
    expect(result.current.providerUnchosen).toBe(true);

    act(() => result.current.chooseProvider('gitlab'));
    expect(result.current.providerUnchosen).toBe(false);
    expect(result.current.provider).toBe('gitlab');
  });

  it('stops asking once the URL is a public provider\'s again', () => {
    const { result } = renderHook(() => useGitProviderSelection());
    act(() => result.current.noteRemoteUrl('https://gitlab.internal/docs/handbook.git'));
    act(() => result.current.noteRemoteUrl('https://github.com/acme/handbook.git'));
    expect(result.current.providerUnchosen).toBe(false);
    expect(result.current.provider).toBe('github');
  });

  it('asks the user to choose when the server it recognizes is turned off here', () => {
    const { result } = renderHook(() =>
      useGitProviderSelection({ 'bitbucket-datacenter': { provider: 'bitbucket-datacenter', available: false, reason: 'datacenter_servers_disabled' } }),
    );
    act(() => result.current.noteRemoteUrl('https://bitbucket.example.com/scm/docs/handbook.git'));
    expect(result.current.providerUnchosen).toBe(true);
  });

  it('asks the user to choose when the server turns off a provider a URL named before its answer arrived', () => {
    const { result, rerender } = renderHook(
      ({ availability }: { availability: Parameters<typeof useGitProviderSelection>[0] }) =>
        useGitProviderSelection(availability),
      { initialProps: { availability: {} } },
    );
    act(() => result.current.noteRemoteUrl('https://bitbucket.example.com/scm/docs/handbook.git'));
    expect(result.current.providerUnchosen).toBe(false);

    rerender({
      availability: {
        'bitbucket-datacenter': { provider: 'bitbucket-datacenter', available: false, reason: 'datacenter_servers_disabled' },
      },
    });
    expect(result.current.providerUnchosen).toBe(true);
  });

  it('never asks again after the user picked a provider', () => {
    const { result } = renderHook(() => useGitProviderSelection());
    act(() => result.current.chooseProvider('github'));
    act(() => result.current.noteRemoteUrl('https://github.example.com/acme/handbook.git'));
    expect(result.current.providerUnchosen).toBe(false);
  });
});
