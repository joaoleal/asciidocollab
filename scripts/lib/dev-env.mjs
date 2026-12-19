#!/usr/bin/env node
// Makes sure the dev env file exists and holds every secret the stack needs, generating any that is
// missing. Creates the file from .env.example on first run. A secret already set is kept: the session
// keys sign live sessions, and the git credential key decrypts every token saved with it.
//
// Usage: node scripts/lib/dev-env.mjs <.env.example> <.env.local>
// Prints the names of the secrets it generated, one per line.

import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const SECRETS = [
  'ASCIIDOCOLLAB_AUTH_SESSION_SECRET',
  'ASCIIDOCOLLAB_AUTH_SESSION_ENCRYPTION_KEY',
  'ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY',
];

const [examplePath, envPath] = process.argv.slice(2);
let env = existsSync(envPath) ? readFileSync(envPath, 'utf8') : readFileSync(examplePath, 'utf8');
const generated = [];

for (const name of SECRETS) {
  const set = new RegExp(`^${name}=(?!CHANGE_ME$)\\S+$`, 'm');
  if (set.test(env)) continue;
  const line = `${name}=${randomBytes(32).toString('base64')}`;
  // An unset placeholder, live or commented out, is replaced where it stands; otherwise appended.
  const placeholder = new RegExp(`^#?\\s*${name}=.*$`, 'm');
  env = placeholder.test(env) ? env.replace(placeholder, line) : `${env.trimEnd()}\n${line}\n`;
  generated.push(name);
}

if (generated.length > 0 || !existsSync(envPath)) writeFileSync(envPath, env, { mode: 0o600 });
for (const name of generated) process.stdout.write(`${name}\n`);
