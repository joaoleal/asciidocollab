import { ApplyOutcomeUnknownError, CollaborativeDocumentUnavailableError, ProjectId, TextChangedError, YjsStateId } from '@asciidocollab/domain';
import {
  HttpCollaborativeContentEditor,
  COLLAB_APPLY_EDITS_PATH,
  COLLAB_READ_CONTENT_PATH,
  COLLAB_APPLY_FULL_CONTENT_PATH,
  COLLAB_CLOSE_PROJECT_PATH,
  COLLAB_FLUSH_WRITEBACKS_PATH,
  COLLAB_FLUSH_WRITEBACKS_TIMEOUT_MS,
} from '../../src/services/http-collaborative-content-editor';

describe('HttpCollaborativeContentEditor', () => {
  const projectId = ProjectId.create('770e8400-e29b-41d4-a716-446655440003');
  const yjsStateId = YjsStateId.create('11111111-e29b-41d4-a716-446655440111');
  const edits = { baseVersion: 'sha256:abc', edits: [{ from: 9, to: 14, insert: 'overview' }] };

  it('POSTs the edits to the collab apply-edits endpoint and answers applied on 200', async () => {
    const fetchMock = jest.fn().mockResolvedValue(Response.json({ ok: true, leftOut: 0 }, { status: 200 }));
    const editor = new HttpCollaborativeContentEditor({
      baseUrl: 'http://127.0.0.1:4003/',
      secret: 's3cret',
      fetch: fetchMock as unknown as typeof globalThis.fetch,
    });

    const result = await editor.applyEdits(projectId, yjsStateId, edits);

    expect(result).toEqual({ success: true, value: { kind: 'applied', leftOut: 0 } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    // Trailing slash on baseUrl is normalised so the path is not doubled.
    expect(url).toBe(`http://127.0.0.1:4003${COLLAB_APPLY_EDITS_PATH}`);
    expect(init.method).toBe('POST');
    expect(init.headers['content-type']).toBe('application/json');
    expect(init.headers['x-collab-internal-secret']).toBe('s3cret');
    expect(JSON.parse(init.body)).toEqual({
      projectId: projectId.value,
      yjsStateId: yjsStateId.value,
      ...edits,
    });
  });

  it('sends the text along when the edits may be moved, and tells how many were left out', async () => {
    const fetchMock = jest.fn().mockResolvedValue(Response.json({ ok: true, leftOut: 1 }, { status: 200 }));
    const editor = new HttpCollaborativeContentEditor({ baseUrl: 'http://127.0.0.1:4003', fetch: fetchMock });

    expect(await editor.applyEdits(projectId, yjsStateId, { ...edits, baseText: 'text' })).toEqual({ success: true, value: { kind: 'applied', leftOut: 1 } });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ ...edits, baseText: 'text' });
  });

  it('hands back the text of a document that moved on from the version the edits are for', async () => {
    const fetchMock = jest.fn().mockResolvedValue(Response.json({ changed: true, text: 'live' }, { status: 200 }));
    const editor = new HttpCollaborativeContentEditor({ baseUrl: 'http://127.0.0.1:4003', fetch: fetchMock });

    expect(await editor.applyEdits(projectId, yjsStateId, edits)).toEqual({ success: true, value: { kind: 'changed', text: 'live' } });
  });

  it('omits the secret header when none is configured', async () => {
    const fetchMock = jest.fn().mockResolvedValue(Response.json({ ok: true, leftOut: 0 }, { status: 200 }));
    const editor = new HttpCollaborativeContentEditor({
      baseUrl: 'http://127.0.0.1:4003',
      fetch: fetchMock as unknown as typeof globalThis.fetch,
    });

    await editor.applyEdits(projectId, yjsStateId, edits);
    expect(fetchMock.mock.calls[0][1].headers['x-collab-internal-secret']).toBeUndefined();
  });

  it('returns an error result on a non-2xx response', async () => {
    const fetchMock = jest.fn().mockResolvedValue(new Response(null, { status: 503 }));
    const editor = new HttpCollaborativeContentEditor({
      baseUrl: 'http://127.0.0.1:4003',
      fetch: fetchMock as unknown as typeof globalThis.fetch,
    });

    const result = await editor.applyEdits(projectId, yjsStateId, edits);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.message).toContain('503');
  });

  it('returns an error result (never throws) when the request fails', async () => {
    const fetchMock = jest.fn().mockRejectedValue(new Error('ECONNREFUSED'));
    const editor = new HttpCollaborativeContentEditor({
      baseUrl: 'http://127.0.0.1:4003',
      fetch: fetchMock as unknown as typeof globalThis.fetch,
    });

    const result = await editor.applyEdits(projectId, yjsStateId, edits);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.message).toContain('ECONNREFUSED');
  });

  it('makes no request when there are no edits', async () => {
    const fetchMock = jest.fn();
    const editor = new HttpCollaborativeContentEditor({
      baseUrl: 'http://127.0.0.1:4003',
      fetch: fetchMock as unknown as typeof globalThis.fetch,
    });

    const result = await editor.applyEdits(projectId, yjsStateId, { ...edits, edits: [] });
    expect(result).toEqual({ success: true, value: { kind: 'applied', leftOut: 0 } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns an error when apply-edits responds 200 with a malformed body', async () => {
    const fetchMock = jest.fn().mockResolvedValue(Response.json({ applied: 1 }, { status: 200 }));
    const editor = new HttpCollaborativeContentEditor({
      baseUrl: 'http://127.0.0.1:4003',
      fetch: fetchMock as unknown as typeof globalThis.fetch,
    });
    const result = await editor.applyEdits(projectId, yjsStateId, edits);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.message).toContain('malformed');
  });

  it('returns an error (never throws) when the answer of apply-edits breaks off', async () => {
    const editor = new HttpCollaborativeContentEditor({
      baseUrl: 'http://127.0.0.1:4003',
      fetch: jest.fn().mockResolvedValue(new Response('{"changed":true,"text":"= Bo', { status: 200 })),
    });
    const result = await editor.applyEdits(projectId, yjsStateId, edits);
    expect(result.success).toBe(false);
  });

  it('constructs an mTLS fetch when tls is provided and no explicit fetch', () => {
    expect(
      () =>
        new HttpCollaborativeContentEditor({
          baseUrl: 'https://collab.internal:4003',
          tls: { cert: Buffer.from('cert'), key: Buffer.from('key'), ca: Buffer.from('ca') },
        }),
    ).not.toThrow();
  });

  it('prefers an injected fetch over tls', async () => {
    const fetchMock = jest.fn().mockResolvedValue(Response.json({ ok: true, leftOut: 0 }, { status: 200 }));
    const editor = new HttpCollaborativeContentEditor({
      baseUrl: 'https://collab.internal:4003',
      tls: { cert: Buffer.from('cert'), key: Buffer.from('key'), ca: Buffer.from('ca') },
      fetch: fetchMock as unknown as typeof globalThis.fetch,
    });
    await editor.applyEdits(projectId, yjsStateId, edits);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('POSTs to the read-content endpoint and returns the live content on 200', async () => {
    const fetchMock = jest.fn().mockResolvedValue(Response.json({ content: '= Doc\n\n:folder2: value\n' }, { status: 200 }));
    const editor = new HttpCollaborativeContentEditor({
      baseUrl: 'http://127.0.0.1:4003/',
      secret: 's3cret',
      fetch: fetchMock as unknown as typeof globalThis.fetch,
    });

    const result = await editor.readContent(projectId, yjsStateId);

    expect(result.success).toBe(true);
    if (result.success) expect(result.value).toBe('= Doc\n\n:folder2: value\n');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`http://127.0.0.1:4003${COLLAB_READ_CONTENT_PATH}`);
    expect(init.method).toBe('POST');
    expect(init.headers['x-collab-internal-secret']).toBe('s3cret');
    expect(JSON.parse(init.body)).toEqual({ projectId: projectId.value, yjsStateId: yjsStateId.value });
  });

  it('returns an error result for a non-2xx or malformed read-content response', async () => {
    const notOk = new HttpCollaborativeContentEditor({
      baseUrl: 'http://127.0.0.1:4003',
      fetch: jest.fn().mockResolvedValue(new Response(null, { status: 500 })) as unknown as typeof globalThis.fetch,
    });
    const r1 = await notOk.readContent(projectId, yjsStateId);
    expect(r1.success).toBe(false);

    const malformed = new HttpCollaborativeContentEditor({
      baseUrl: 'http://127.0.0.1:4003',
      fetch: jest.fn().mockResolvedValue(Response.json({ nope: true }, { status: 200 })) as unknown as typeof globalThis.fetch,
    });
    const r2 = await malformed.readContent(projectId, yjsStateId);
    expect(r2.success).toBe(false);
    if (!r2.success) expect(r2.error.message).toContain('malformed');
  });

  it('returns a null value when read-content reports no live source for the document', async () => {
    const editor = new HttpCollaborativeContentEditor({
      baseUrl: 'http://127.0.0.1:4003',
      fetch: jest.fn().mockResolvedValue(Response.json({ content: null }, { status: 200 })) as unknown as typeof globalThis.fetch,
    });
    const result = await editor.readContent(projectId, yjsStateId);
    expect(result.success).toBe(true);
    if (result.success) expect(result.value).toBeNull();
  });

  describe('replaceContent', () => {
    const targetContent = '= Doc\n\nreplaced body\n';

    it('POSTs to the apply-full-content endpoint and returns ok(undefined) on 200', async () => {
      const fetchMock = jest.fn().mockResolvedValue(Response.json({ ok: true }, { status: 200 }));
      const editor = new HttpCollaborativeContentEditor({
        baseUrl: 'http://127.0.0.1:4003/',
        secret: 's3cret',
        fetch: fetchMock as unknown as typeof globalThis.fetch,
      });

      const result = await editor.replaceContent(projectId, yjsStateId, targetContent);

      expect(result.success).toBe(true);
      if (result.success) expect(result.value).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe(`http://127.0.0.1:4003${COLLAB_APPLY_FULL_CONTENT_PATH}`);
      expect(init.method).toBe('POST');
      expect(init.headers['content-type']).toBe('application/json');
      expect(init.headers['x-collab-internal-secret']).toBe('s3cret');
      expect(JSON.parse(init.body)).toEqual({
        projectId: projectId.value,
        yjsStateId: yjsStateId.value,
        content: targetContent,
      });
    });

    it('sends the content git worked from along, so that what was typed since can be kept', async () => {
      const fetchMock = jest.fn().mockResolvedValue(Response.json({ ok: true }, { status: 200 }));
      const editor = new HttpCollaborativeContentEditor({ baseUrl: 'http://127.0.0.1:4003', fetch: fetchMock });

      await editor.replaceContent(projectId, yjsStateId, targetContent, '');

      expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ content: targetContent, base: '' });
    });

    it('omits the secret header when none is configured', async () => {
      const fetchMock = jest.fn().mockResolvedValue(Response.json({ ok: true }, { status: 200 }));
      const editor = new HttpCollaborativeContentEditor({
        baseUrl: 'http://127.0.0.1:4003',
        fetch: fetchMock as unknown as typeof globalThis.fetch,
      });

      await editor.replaceContent(projectId, yjsStateId, targetContent);
      expect(fetchMock.mock.calls[0][1].headers['x-collab-internal-secret']).toBeUndefined();
    });

    it('returns an error result (never throws) on a non-2xx response, without leaking the secret', async () => {
      const fetchMock = jest.fn().mockResolvedValue(new Response(null, { status: 500 }));
      const editor = new HttpCollaborativeContentEditor({
        baseUrl: 'http://127.0.0.1:4003',
        secret: 's3cret',
        fetch: fetchMock as unknown as typeof globalThis.fetch,
      });

      const result = await editor.replaceContent(projectId, yjsStateId, targetContent);
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.message).toContain('500');
        expect(result.error.message).not.toContain('s3cret');
      }
    });

    it('returns an error result (never throws) when the request fails, without leaking the secret', async () => {
      const fetchMock = jest.fn().mockRejectedValue(new Error('ECONNREFUSED'));
      const editor = new HttpCollaborativeContentEditor({
        baseUrl: 'http://127.0.0.1:4003',
        secret: 's3cret',
        fetch: fetchMock as unknown as typeof globalThis.fetch,
      });

      const result = await editor.replaceContent(projectId, yjsStateId, targetContent);
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.message).toContain('ECONNREFUSED');
        expect(result.error.message).not.toContain('s3cret');
      }
    });
  });

  describe('saveContent', () => {
    const saved = '= Doc\r\n\r\nsaved body\r\n';

    it('asks the collaboration server to land the save and write its file, sending the bytes as they are to be stored', async () => {
      const fetchMock = jest.fn().mockResolvedValue(Response.json({ ok: true }, { status: 200 }));
      const editor = new HttpCollaborativeContentEditor({ baseUrl: 'http://127.0.0.1:4003/', secret: 's3cret', fetch: fetchMock });

      const result = await editor.saveContent(projectId, yjsStateId, saved);

      expect(result.success).toBe(true);
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe(`http://127.0.0.1:4003${COLLAB_APPLY_FULL_CONTENT_PATH}`);
      expect(init.headers['x-collab-internal-secret']).toBe('s3cret');
      expect(JSON.parse(init.body)).toEqual({ projectId: projectId.value, yjsStateId: yjsStateId.value, content: saved, saved: true });
    });

    it('sends the version the save was made against, when there is one', async () => {
      const fetchMock = jest.fn().mockResolvedValue(Response.json({ ok: true }, { status: 200 }));
      const editor = new HttpCollaborativeContentEditor({ baseUrl: 'http://127.0.0.1:4003', fetch: fetchMock });

      const result = await editor.saveContent(projectId, yjsStateId, saved, 'sha256:loaded');

      expect(result.success).toBe(true);
      const [, init] = fetchMock.mock.calls[0];
      expect(JSON.parse(init.body)).toEqual({ projectId: projectId.value, yjsStateId: yjsStateId.value, content: saved, saved: true, baseVersion: 'sha256:loaded' });
    });

    it('reports a live text that moved on from that version, with the version it is at, nothing written', async () => {
      const fetchMock = jest.fn().mockResolvedValue(Response.json({ changed: true, version: 'sha256:agent' }, { status: 200 }));
      const editor = new HttpCollaborativeContentEditor({ baseUrl: 'http://127.0.0.1:4003', fetch: fetchMock });

      const result = await editor.saveContent(projectId, yjsStateId, saved, 'sha256:loaded');

      expect(result).toEqual({ success: false, error: new TextChangedError('sha256:agent') });
      if (!result.success && result.error instanceof TextChangedError) expect(result.error.currentVersion).toBe('sha256:agent');
    });

    it.each([
      ['a 503', () => Promise.resolve(new Response(null, { status: 503 }))],
      ['a 400', () => Promise.resolve(Response.json({ error: 'Invalid body' }, { status: 400 }))],
      ['a connection never made', () => Promise.reject(new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } }))],
    ])('reports %s as unavailable, nothing written, and never throws', async (_case, answer) => {
      const editor = new HttpCollaborativeContentEditor({ baseUrl: 'http://127.0.0.1:4003', fetch: jest.fn(answer) });
      const result = await editor.saveContent(projectId, yjsStateId, saved);
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBeInstanceOf(CollaborativeDocumentUnavailableError);
    });

    it.each([
      ['a timeout', () => Promise.reject(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))],
      ['a broken connection', () => Promise.reject(new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } }))],
      ['a 500 after it began', () => Promise.resolve(Response.json({ error: 'apply-full-content failed' }, { status: 500 }))],
    ])('reports %s as an outcome unknown, since the save may have landed', async (_case, answer) => {
      const editor = new HttpCollaborativeContentEditor({ baseUrl: 'http://127.0.0.1:4003', fetch: jest.fn(answer) });
      const result = await editor.saveContent(projectId, yjsStateId, saved);
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBeInstanceOf(ApplyOutcomeUnknownError);
    });
  });

  describe('closeProject', () => {
    it('POSTs the project id to the close-project endpoint with the secret', async () => {
      const fetchMock = jest.fn().mockResolvedValue(Response.json({ closed: 2 }));
      const editor = new HttpCollaborativeContentEditor({ baseUrl: 'http://127.0.0.1:4003/', secret: 's3cret', fetch: fetchMock });

      expect(await editor.closeProject(projectId)).toEqual({ success: true, value: undefined });

      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe(`http://127.0.0.1:4003${COLLAB_CLOSE_PROJECT_PATH}`);
      expect(init.method).toBe('POST');
      expect(init.headers['x-collab-internal-secret']).toBe('s3cret');
      expect(JSON.parse(init.body)).toEqual({ projectId: projectId.value });
    });

    it.each([
      ['refuses', () => jest.fn().mockResolvedValue(new Response(null, { status: 401 })), 'close-project failed with status 401'],
      ['is down', () => jest.fn().mockRejectedValue(new Error('ECONNREFUSED')), 'ECONNREFUSED'],
    ])('answers with an error when the collaboration server %s', async (_name, fetchMock, message) => {
      const editor = new HttpCollaborativeContentEditor({ baseUrl: 'http://127.0.0.1:4003', fetch: fetchMock() });
      expect(await editor.closeProject(projectId)).toEqual({ success: false, error: new Error(message) });
    });
  });

  describe('flushPendingWritebacks', () => {
    it('POSTs the project id to the flush-writebacks endpoint with the secret, returning ok on 200', async () => {
      const fetchMock = jest.fn().mockResolvedValue(Response.json({ flushed: 1 }, { status: 200 }));
      const editor = new HttpCollaborativeContentEditor({
        baseUrl: 'http://127.0.0.1:4003/',
        secret: 's3cret',
        fetch: fetchMock as unknown as typeof globalThis.fetch,
      });

      const result = await editor.flushPendingWritebacks(projectId);

      expect(result).toEqual({ success: true, value: undefined });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe(`http://127.0.0.1:4003${COLLAB_FLUSH_WRITEBACKS_PATH}`);
      expect(init.method).toBe('POST');
      expect(init.headers['x-collab-internal-secret']).toBe('s3cret');
      expect(JSON.parse(init.body)).toEqual({ projectId: projectId.value });
    });

    it('says when the caller is the git action that holds the project', async () => {
      const fetchMock = jest.fn().mockResolvedValue(Response.json({ flushed: 1 }, { status: 200 }));
      const editor = new HttpCollaborativeContentEditor({ baseUrl: 'http://127.0.0.1:4003', fetch: fetchMock });

      await editor.flushPendingWritebacks(projectId, { forRunningGitAction: true });

      expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ projectId: projectId.value, forRunningGitAction: true });
    });

    // Git status waits on this flush on every poll, so it must give up well before the adapter's
    // general timeout: a stalled collaboration server may cost status a moment, never seconds.
    it('bounds the request with the short flush timeout rather than the general one', async () => {
      const timeout = jest.spyOn(AbortSignal, 'timeout');
      try {
        const editor = new HttpCollaborativeContentEditor({
          baseUrl: 'http://127.0.0.1:4003',
          timeoutMs: 30_000,
          fetch: jest.fn().mockResolvedValue(Response.json({ flushed: 0 })) as unknown as typeof globalThis.fetch,
        });

        await editor.flushPendingWritebacks(projectId);

        expect(timeout).toHaveBeenCalledWith(COLLAB_FLUSH_WRITEBACKS_TIMEOUT_MS);
        expect(COLLAB_FLUSH_WRITEBACKS_TIMEOUT_MS).toBeLessThan(5000);
      } finally {
        timeout.mockRestore();
      }
    });

    it('returns an error result (never throws) on a non-2xx response or a failed request', async () => {
      const notOk = new HttpCollaborativeContentEditor({
        baseUrl: 'http://127.0.0.1:4003',
        secret: 's3cret',
        fetch: jest.fn().mockResolvedValue(new Response(null, { status: 503 })) as unknown as typeof globalThis.fetch,
      });
      const refused = new HttpCollaborativeContentEditor({
        baseUrl: 'http://127.0.0.1:4003',
        fetch: jest.fn().mockRejectedValue(new Error('ECONNREFUSED')) as unknown as typeof globalThis.fetch,
      });

      const failedStatus = await notOk.flushPendingWritebacks(projectId);
      const failedRequest = await refused.flushPendingWritebacks(projectId);

      expect(failedStatus.success).toBe(false);
      if (!failedStatus.success) {
        expect(failedStatus.error.message).toContain('503');
        expect(failedStatus.error.message).not.toContain('s3cret');
      }
      expect(failedRequest.success).toBe(false);
      if (!failedRequest.success) expect(failedRequest.error.message).toContain('ECONNREFUSED');
    });
  });
});
