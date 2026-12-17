import { execFile as execFileCallback } from 'node:child_process';
import { isIP } from 'node:net';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { createTestTemporaryDirectory } from './temporary-directory.js';

const execFile = promisify(execFileCallback);

/** A throwaway private CA and one server certificate it signed. */
export interface TestCertificateAuthority {
  /** Path of the CA certificate (PEM) — what `ASCIIDOCOLLAB_GIT_CA_BUNDLE_PATH` would point at. */
  readonly caPath: string;
  /** The server's private key (PEM). */
  readonly serverKey: string;
  /** The server's certificate (PEM), valid for the requested host name only. */
  readonly serverCertificate: string;
}

/**
 * Creates a private CA and a server certificate for `hostName` with `openssl`, the way an internal
 * company CA signs a Bitbucket Data Center server — so tests exercise real TLS verification against
 * a CA the system store does not hold.
 *
 * @param hostName - The DNS name or IP address the server certificate is issued for.
 * @returns The CA path and the server's key and certificate.
 */
export async function createTestCertificateAuthority(hostName: string): Promise<TestCertificateAuthority> {
  const directory = await createTestTemporaryDirectory('git-worker-test-ca-');
  const file = (name: string): string => path.join(directory, name);
  const run = (opensslArguments: readonly string[]) => execFile('openssl', [...opensslArguments], { cwd: directory });

  await run(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=AsciiDoCollab Test CA',
    '-keyout', file('ca.key'), '-out', file('ca.pem')]);
  await run(['req', '-newkey', 'rsa:2048', '-nodes', '-subj', `/CN=${hostName}`,
    '-keyout', file('server.key'), '-out', file('server.csr')]);
  await writeFile(file('server.ext'), `subjectAltName=${isIP(hostName) === 0 ? 'DNS' : 'IP'}:${hostName}\nextendedKeyUsage=serverAuth\n`);
  await run(['x509', '-req', '-in', file('server.csr'), '-CA', file('ca.pem'), '-CAkey', file('ca.key'),
    '-CAcreateserial', '-days', '2', '-extfile', file('server.ext'), '-out', file('server.pem')]);

  return {
    caPath: file('ca.pem'),
    serverKey: await readFile(file('server.key'), 'utf8'),
    serverCertificate: await readFile(file('server.pem'), 'utf8'),
  };
}
