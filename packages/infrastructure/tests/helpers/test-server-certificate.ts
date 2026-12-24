import { execFile as execFileCallback } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFile = promisify(execFileCallback);

/** A server certificate signed by a private authority no platform trusts. */
export interface TestServerCertificate {
  /** The authority's certificate (PEM). */
  readonly authority: string;
  /** The server's private key (PEM). */
  readonly key: string;
  /** The server's certificate (PEM), valid for the requested host only. */
  readonly cert: string;
}

/**
 * Creates a private authority and has it sign a server certificate, with `openssl`, so a test meets real TLS checks.
 *
 * @param host - The DNS name the certificate is for.
 * @returns The authority and the server's key and certificate.
 */
export async function createServerCertificate(host: string): Promise<TestServerCertificate> {
  const directory = await mkdtemp(path.join(tmpdir(), 'asciidocollab-test-tls-'));
  const read = (name: string) => readFile(path.join(directory, name), 'utf8');
  const openssl = (...options: string[]) => execFile('openssl', options, { cwd: directory });
  try {
    await openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=Test authority', '-keyout', 'ca.key', '-out', 'ca.pem');
    await openssl('req', '-newkey', 'rsa:2048', '-nodes', '-subj', `/CN=${host}`, '-keyout', 'server.key', '-out', 'server.csr');
    await writeFile(path.join(directory, 'server.ext'), `subjectAltName=DNS:${host}\nextendedKeyUsage=serverAuth\n`);
    const signedBy = ['-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial'];
    await openssl('x509', '-req', '-in', 'server.csr', ...signedBy, '-days', '2', '-extfile', 'server.ext', '-out', 'server.pem');
    return { authority: await read('ca.pem'), key: await read('server.key'), cert: await read('server.pem') };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
