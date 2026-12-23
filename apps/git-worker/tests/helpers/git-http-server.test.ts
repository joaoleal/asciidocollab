import path from 'node:path';
import { startGitHttpServer, type GitHttpServer } from './git-http-server.js';
import { createTemporaryReadOnlyBareRemote } from './temporary-git-repo.js';

/** Larger than any local socket buffer, so the backend cannot have taken the whole body before it exits. */
const BODY_LARGER_THAN_A_SOCKET_BUFFER = Buffer.alloc(8 * 1024 * 1024, 0x30);

describe('the test git smart-HTTP server', () => {
  let server: GitHttpServer | undefined;

  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  it('answers with the backend’s own refusal when the backend exits without reading the request body', async () => {
    const readOnlyRemote = await createTemporaryReadOnlyBareRemote();
    server = await startGitHttpServer({ projectRoot: path.join(readOnlyRemote, '..') });

    const response = await fetch(`${server.url}/${path.basename(readOnlyRemote)}/git-receive-pack`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-git-receive-pack-request' },
      body: BODY_LARGER_THAN_A_SOCKET_BUFFER,
    });

    expect(response.status).toBe(403);
    await response.arrayBuffer();
  });
});
