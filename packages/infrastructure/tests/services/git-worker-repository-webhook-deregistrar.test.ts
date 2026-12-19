import { ProjectId } from '@asciidocollab/domain';
import {
  GIT_WORKER_WEBHOOK_DEREGISTER_PATH,
  GitWorkerTransportError,
  HttpGitWorkerClient,
} from '../../src/services/http-git-worker-client';
import { GitWorkerRepositoryWebhookDeregistrar } from '../../src/services/git-worker-repository-webhook-deregistrar';

const PROJECT_ID = '770e8400-e29b-41d4-a716-446655440003';

interface RecordedCall {
  url: string;
  body: unknown;
}

/** A fetch double that answers every request with `envelope` and records what was sent. */
function fakeWorker(envelope: unknown): { fetch: typeof globalThis.fetch; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), body: JSON.parse(String(init?.body)) });
    return Response.json(envelope, { status: 200 });
  };
  return { fetch, calls };
}

describe('HttpGitWorkerClient.deregisterWebhook', () => {
  it('POSTs the project id to the webhook-deregister endpoint and returns the outcome', async () => {
    const worker = fakeWorker({ ok: true, data: { deregistered: true } });
    const client = new HttpGitWorkerClient({ baseUrl: 'http://127.0.0.1:4010', fetch: worker.fetch });

    const result = await client.deregisterWebhook({ projectId: PROJECT_ID });

    expect(result).toEqual({ ok: true, data: { deregistered: true } });
    expect(worker.calls).toEqual([
      { url: `http://127.0.0.1:4010${GIT_WORKER_WEBHOOK_DEREGISTER_PATH}`, body: { projectId: PROJECT_ID } },
    ]);
  });

  it('matches the path the git-worker serves', () => {
    expect(GIT_WORKER_WEBHOOK_DEREGISTER_PATH).toBe('/internal/git/webhook/deregister');
  });
});

describe('GitWorkerRepositoryWebhookDeregistrar', () => {
  it('asks the worker to deregister the project webhook', async () => {
    const worker = fakeWorker({ ok: true, data: { deregistered: false } });
    const deregistrar = new GitWorkerRepositoryWebhookDeregistrar(
      new HttpGitWorkerClient({ baseUrl: 'http://127.0.0.1:4010', fetch: worker.fetch }),
    );

    await deregistrar.deregister(ProjectId.create(PROJECT_ID));

    expect(worker.calls).toHaveLength(1);
    expect(worker.calls[0]?.body).toEqual({ projectId: PROJECT_ID });
  });

  it('throws when the worker refuses, so the disconnect can log that the hook may be left behind', async () => {
    const worker = fakeWorker({ ok: false, error: 'ValidationError' });
    const deregistrar = new GitWorkerRepositoryWebhookDeregistrar(
      new HttpGitWorkerClient({ baseUrl: 'http://127.0.0.1:4010', fetch: worker.fetch }),
    );

    await expect(deregistrar.deregister(ProjectId.create(PROJECT_ID))).rejects.toBeInstanceOf(
      GitWorkerTransportError,
    );
  });
});
