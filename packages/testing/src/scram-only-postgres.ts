import { createServer, type Socket } from 'node:net';

/** A listening stand-in for PostgreSQL and how to reach and stop it. */
export interface ScramOnlyPostgres {
  /** A connection URL for it with no password, which is what it exists to refuse. */
  url: string;
  /**
   * Closes every connection and stops listening.
   *
   * @returns Once the server has stopped.
   */
  close(): Promise<void>;
}

/**
 * Builds an authentication request message: `R`, its length, the request code and its body.
 *
 * @param code - 10 asks for SASL with the listed mechanisms, 11 continues the exchange.
 * @param body - What follows the code.
 * @returns The message bytes.
 */
function authenticationMessage(code: number, body: string): Buffer {
  const payload = Buffer.from(body, 'utf8');
  const header = Buffer.alloc(9);
  header.write('R', 0);
  header.writeInt32BE(8 + payload.length, 1);
  header.writeInt32BE(code, 5);
  return Buffer.concat([header, payload]);
}

/**
 * Starts a TCP server that answers a PostgreSQL client the way a server with SCRAM authentication
 * does, up to the point where the client must prove it knows the password. That is the point where
 * the pg driver fails when it has none, so a test can reach that failure without a database.
 *
 * @returns The server's password-less URL and how to stop it.
 */
export async function startScramOnlyPostgres(): Promise<ScramOnlyPostgres> {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    let messagesSeen = 0;
    socket.on('data', () => {
      messagesSeen += 1;
      // The startup message, then the client's first SCRAM message.
      if (messagesSeen === 1) socket.write(authenticationMessage(10, 'SCRAM-SHA-256\0\0'));
      if (messagesSeen === 2) socket.write(authenticationMessage(11, 'r=client-and-server-nonce,s=c2FsdA==,i=4096'));
    });
    socket.on('error', () => socket.destroy());
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return {
    url: `postgresql://nobody@127.0.0.1:${port}/nothing`,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
