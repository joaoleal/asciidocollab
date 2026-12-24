import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { connect } from 'node:net';
import type { Socket } from 'node:net';
import { watchAnswer } from '../src/answers.js';

const PACE = { stallMs: 150, minBytesPerSecond: 50_000_000 };

/** Waits for a time. */
async function pause(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

describe('the watch on an answer', () => {
  let server: Server;
  let client: Socket;
  let ended: string[];

  /** Serves each request with `answer`, watched, and sends the paths given at once on one connection. */
  async function serve(paths: readonly string[], answer: (request: IncomingMessage, response: ServerResponse) => boolean): Promise<void> {
    ended = [];
    server = createServer((request, response) => {
      let quiet = false;
      watchAnswer(request, response, { pace: PACE, listens: request.url === '/stream', mayBeQuiet: () => quiet, ended: () => ended.push(request.url ?? '') });
      quiet = answer(request, response);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    client = connect(address !== null && typeof address === 'object' ? address.port : 0, '127.0.0.1');
    client.on('error', () => undefined);
    client.resume();
    client.write(paths.map((path) => `GET ${path} HTTP/1.1\r\nhost: localhost\r\n\r\n`).join(''));
  }

  afterEach(async () => {
    client.destroy();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  it('leaves one alone that may be quiet, and tells of its end once', async () => {
    await serve(['/quiet'], (_request, response) => {
      response.flushHeaders();
      return true;
    });
    await pause(500);
    const before = [...ended];
    client.destroy();
    await pause(50);

    expect([before, ended]).toEqual([[], ['/quiet']]);
  });

  it('closes one that nothing is being done for, however often a sign of life is written on it', async () => {
    await serve(['/orphan'], (_request, response) => {
      response.flushHeaders();
      const alive = setInterval(() => response.write(': keepalive\n\n'), 40);
      response.once('close', () => clearInterval(alive));
      return false;
    });
    await pause(600);

    expect(ended).toEqual(['/orphan']);
  });

  it('leaves one alone that waits behind an answer still going out, until that has ended', async () => {
    await serve(['/long', '/behind'], (request, response) => {
      if (request.url === '/behind') {
        response.end('x'.repeat(100_000));
        return true;
      }
      const more = setInterval(() => response.write('part of an answer'), 40);
      setTimeout(() => {
        clearInterval(more);
        response.end();
      }, 700);
      return true;
    });
    let received = 0;
    client.on('data', (bytes: Buffer) => {
      received += bytes.length;
    });
    await pause(600);
    const before = [...ended];
    await pause(300);

    expect(before).toEqual([]);
    expect(received).toBeGreaterThan(100_000);
    expect(ended).toEqual(['/long', '/behind']);
  });

  it('closes one waiting behind a stream that goes on, whatever is read of that stream', async () => {
    await serve(['/stream', '/behind'], (request, response) => {
      if (request.url === '/behind') {
        response.end('an answer');
        return false;
      }
      response.flushHeaders();
      const alive = setInterval(() => response.write(': keepalive\n\n'), 40);
      response.once('close', () => clearInterval(alive));
      return true;
    });
    await pause(600);

    expect(ended.toSorted()).toEqual(['/behind', '/stream']);
  });
});
