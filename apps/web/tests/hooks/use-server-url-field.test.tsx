import { act, renderHook } from '@testing-library/react';
import type { GitProvider } from '@asciidocollab/shared';
import { useServerUrlField } from '@/hooks/use-server-url-field';

const CLONE_URL = 'https://bitbucket.corp.example:7990/bitbucket/scm/DOCS/handbook.git';

function render(initial: { provider: GitProvider; remoteUrl: string }) {
  return renderHook(({ provider, remoteUrl }) => useServerUrlField(provider, remoteUrl), { initialProps: initial });
}

describe('useServerUrlField', () => {
  it('pre-fills the server base from a pasted Data Center clone URL', () => {
    const { result } = render({ provider: 'bitbucket-datacenter', remoteUrl: CLONE_URL });
    expect(result.current.serverUrl).toBe('https://bitbucket.corp.example:7990/bitbucket');
  });

  it('follows the clone URL as it is edited, while the user has not typed a server', () => {
    const { result, rerender } = render({ provider: 'bitbucket-datacenter', remoteUrl: CLONE_URL });
    rerender({ provider: 'bitbucket-datacenter', remoteUrl: 'https://git.corp.example/scm/OPS/runbook.git' });
    expect(result.current.serverUrl).toBe('https://git.corp.example');
  });

  it('stays empty for a URL that implies no server', () => {
    const { result } = render({ provider: 'bitbucket-datacenter', remoteUrl: 'https://bitb' });
    expect(result.current.serverUrl).toBe('');
  });

  it('stays empty for a provider that names no server', () => {
    const { result } = render({ provider: 'github', remoteUrl: CLONE_URL });
    expect(result.current.serverUrl).toBe('');
  });

  it('keeps what the user typed, even when the clone URL changes afterwards', () => {
    const { result, rerender } = render({ provider: 'bitbucket-datacenter', remoteUrl: CLONE_URL });
    act(() => result.current.setServerUrl('https://bitbucket.corp.example:7990'));
    rerender({ provider: 'bitbucket-datacenter', remoteUrl: 'https://git.corp.example/scm/OPS/runbook.git' });
    expect(result.current.serverUrl).toBe('https://bitbucket.corp.example:7990');
  });

  it('keeps a field the user cleared empty rather than refilling it', () => {
    const { result } = render({ provider: 'bitbucket-datacenter', remoteUrl: CLONE_URL });
    act(() => result.current.setServerUrl(''));
    expect(result.current.serverUrl).toBe('');
  });
});
