import { createServer } from 'node:http';

/** How the stand-in answers the next requests. */
export type TokenEndpointMode = 'renews' | 'refuses' | 'fails';

/**
 * A local token endpoint that behaves as GitLab's and Bitbucket Cloud's are documented to: a refresh
 * token works once, and using it ends the access token it came with.
 */
export class StandInTokenEndpoint {
  /** The form fields of every request received. */
  readonly requests: URLSearchParams[] = [];
  /** How requests are answered. */
  mode: TokenEndpointMode = 'renews';
  /** How long an access token works, in seconds. */
  expiresIn = 7200;
  /** How long it takes to answer, in milliseconds. */
  delayMs = 0;
  private validRefreshToken: string;
  private issued = 0;
  private readonly server = createServer((request, response) => {
    let raw = '';
    request.on('data', (chunk: Buffer) => {
      raw += chunk.toString();
    });
    request.on('end', () => {
      const form = new URLSearchParams(raw);
      this.requests.push(form);
      const { status, body } = this.answer(form);
      setTimeout(() => {
        response.writeHead(status, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify(body));
      }, this.delayMs);
    });
  });

  /** @param refreshToken - The refresh token it accepts first. */
  constructor(refreshToken: string) {
    this.validRefreshToken = refreshToken;
  }

  /** Starts listening. Resolves to the endpoint's URL. */
  async listen(): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    const address = this.server.address();
    if (address === null || typeof address === 'string') throw new Error('unexpected server address');
    return `http://127.0.0.1:${address.port}/oauth/token`;
  }

  /** Stops listening. */
  async close(): Promise<void> {
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
    });
  }

  private answer(form: URLSearchParams): { status: number; body: unknown } {
    if (this.mode === 'fails') return { status: 503, body: { message: 'down for maintenance' } };
    const accepted = form.get('grant_type') === 'refresh_token' && form.get('refresh_token') === this.validRefreshToken;
    if (this.mode === 'refuses' || !accepted) {
      return { status: 400, body: { error: 'invalid_grant', error_description: 'The grant is expired or revoked' } };
    }
    this.issued += 1;
    this.validRefreshToken = `refresh-token-${this.issued}`;
    return {
      status: 200,
      body: {
        access_token: `access-token-${this.issued}`,
        refresh_token: this.validRefreshToken,
        token_type: 'bearer',
        expires_in: this.expiresIn,
      },
    };
  }
}
