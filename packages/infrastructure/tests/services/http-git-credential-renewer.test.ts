import { ProjectId } from '@asciidocollab/domain';
import { HttpGitCredentialRenewer } from '../../src/services/http-git-credential-renewer';

const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440010');

/** A renewer whose API gives a fixed answer, with the requests it was sent. */
function renewerAnswered(status: number, body: string) {
  const requests: { url: string; init: RequestInit | undefined }[] = [];
  const renewer = new HttpGitCredentialRenewer({
    baseUrl: 'http://127.0.0.1:4001',
    fetch: async (input, init) => {
      requests.push({ url: String(input), init });
      return new Response(body, { status });
    },
  });
  return { renewer, requests };
}

describe('HttpGitCredentialRenewer', () => {
  it.each(['usable', 'refused', 'unavailable'])('passes on that the token is %s', async (outcome) => {
    const { renewer, requests } = renewerAnswered(200, JSON.stringify({ outcome }));

    expect(await renewer.renew(PROJECT_ID)).toBe(outcome);
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe('http://127.0.0.1:4001/internal/git/credential-renewal');
    expect(requests[0].init?.body).toBe(JSON.stringify({ projectId: PROJECT_ID.value }));
  });

  it.each([
    ['an error status', 500, '{}'],
    ['an outcome it does not know', 200, '{"outcome":"perhaps"}'],
    ['no outcome', 200, 'null'],
    ['something other than JSON', 200, '<html>'],
  ])('fails on %s', async (_name, status, body) => {
    const { renewer } = renewerAnswered(status, body);

    await expect(renewer.renew(PROJECT_ID)).rejects.toThrow();
  });
});
