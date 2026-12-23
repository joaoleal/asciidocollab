// The client address server rendering passes on to the api, so per-address limits count each
// visitor rather than the one web server every rendered request comes from.

jest.mock('next/headers', () => ({
  headers: jest.fn(),
}));

import { headers } from 'next/headers';
import { clientAddressHeader, forwardedClientHeaders } from '@/lib/api/forwarded-client';

const headersMock = jest.mocked(headers);

/**
 * Makes the incoming request carry the given forwarded-for value.
 *
 * @param value - The header value, or null for no header.
 */
function arriving(value: string | null): void {
  headersMock.mockResolvedValue(new Headers(value === null ? {} : { 'x-forwarded-for': value }));
}

describe('clientAddressHeader', () => {
  test('passes on the single address the edge proxy named', () => {
    expect(clientAddressHeader('203.0.113.7')).toEqual({ 'X-Forwarded-For': '203.0.113.7' });
    expect(clientAddressHeader(' 2001:db8::1 ')).toEqual({ 'X-Forwarded-For': '2001:db8::1' });
  });

  test('passes on nothing when there is no address', () => {
    expect(clientAddressHeader(null)).toEqual({});
    expect(clientAddressHeader('')).toEqual({});
  });

  test('passes on nothing the edge proxy could not have sent', () => {
    // The edge proxy replaces the header with exactly one address, so a list or a name means the
    // request did not come through it and the value is the caller's own invention.
    expect(clientAddressHeader('198.51.100.1, 203.0.113.7')).toEqual({});
    expect(clientAddressHeader('attacker.example')).toEqual({});
    expect(clientAddressHeader('unknown')).toEqual({});
  });
});

describe('forwardedClientHeaders', () => {
  afterEach(() => {
    headersMock.mockReset();
  });

  test('reads the address from the request being rendered', async () => {
    arriving('203.0.113.7');
    await expect(forwardedClientHeaders()).resolves.toEqual({ 'X-Forwarded-For': '203.0.113.7' });
  });

  test('is empty when the request being rendered named no address', async () => {
    arriving(null);
    await expect(forwardedClientHeaders()).resolves.toEqual({});
  });
});
