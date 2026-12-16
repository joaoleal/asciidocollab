import { act, renderHook } from '@testing-library/react';
import { useGitProviderSelection } from '@/hooks/use-git-provider-selection';

describe('useGitProviderSelection', () => {
  it('starts on GitHub', () => {
    const { result } = renderHook(() => useGitProviderSelection());
    expect(result.current.provider).toBe('github');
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
});
