#!/usr/bin/env node
// Local development git remote: a tiny smart-HTTP git server so git sync can be exercised (and
// demonstrated) without a GitHub/GitLab/Bitbucket account.
//
// - Serves bare repositories under ASCIIDOCOLLAB_DEV_GIT_REMOTE_ROOT (default .local/dev/git-remotes/)
//   at http://127.0.0.1:<port>/<name>.git through `git http-backend`, so clone/fetch/push behave
//   exactly as against a real provider.
// - Requires HTTP Basic auth whose password is the dev token (the git worker always presents it
//   as the password); any username is accepted.
// - Creates a missing <name>.git on first contact, so "Initialize & publish" can target a fresh
//   empty repository by just naming it.
// - Seeds `handbook.git` with a small multi-file AsciiDoc project for the import flow.
//
// The git worker refuses loopback remotes unless ASCIIDOCOLLAB_GIT_DEV_LOOPBACK_REMOTE_HOSTS lists
// the host — scripts/dev.sh sets that for 127.0.0.1. Never expose this server beyond loopback.

import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(process.env.ASCIIDOCOLLAB_DEV_GIT_REMOTE_ROOT ?? path.join(ROOT, '.local', 'dev', 'git-remotes'));
const PORT = Number(process.env.ASCIIDOCOLLAB_DEV_GIT_REMOTE_PORT ?? 4020);
const TOKEN = process.env.ASCIIDOCOLLAB_DEV_GIT_REMOTE_TOKEN ?? 'dev-git-token';
const REPO_NAME = /^\/([A-Za-z0-9][A-Za-z0-9._-]{0,99})\.git(\/|$)/;

const log = (message) => process.stdout.write(`[dev-git-remote] ${message}\n`);

function git(args, options = {}) {
  return execFileSync('git', args, { stdio: ['ignore', 'pipe', 'pipe'], ...options }).toString();
}

function ensureBareRepository(name) {
  const dir = path.join(REPO_ROOT, `${name}.git`);
  if (!existsSync(dir)) {
    git(['init', '--bare', '--initial-branch=main', dir]);
    git(['-C', dir, 'config', 'http.receivepack', 'true']);
    log(`created empty repository ${name}.git`);
  }
  return dir;
}

const HANDBOOK = {
  'handbook.adoc': `= Team Handbook
:toc:
:imagesdir: images

How we onboard new people and ship releases. Each chapter lives in its own file.

include::chapters/onboarding.adoc[]

include::chapters/release-process.adoc[]
`,
  'chapters/onboarding.adoc': `== Onboarding

. Request repository access.
. Read the <<release-process,release process>>.
. Pair with a teammate on your first change.
`,
  'chapters/release-process.adoc': `[[release-process]]
== Release Process

We cut a release every second Tuesday.

* Freeze the main branch at noon.
* Run the full test suite.
* Tag the release and publish the notes.
`,
  'README.md': '# Team Handbook\n\nAsciiDoc sources for the team handbook.\n',
};

function seedHandbook() {
  const bare = path.join(REPO_ROOT, 'handbook.git');
  if (existsSync(bare)) return;
  ensureBareRepository('handbook');
  const work = mkdtempSync(path.join(tmpdir(), 'adc-handbook-'));
  try {
    for (const [file, content] of Object.entries(HANDBOOK)) {
      mkdirSync(path.dirname(path.join(work, file)), { recursive: true });
      writeFileSync(path.join(work, file), content);
    }
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: 'Handbook Maintainer',
      GIT_AUTHOR_EMAIL: 'maintainer@example.com',
      GIT_COMMITTER_NAME: 'Handbook Maintainer',
      GIT_COMMITTER_EMAIL: 'maintainer@example.com',
    };
    git(['init', '--initial-branch=main', work]);
    git(['-C', work, 'add', '.'], { env });
    git(['-C', work, '-c', 'commit.gpgsign=false', 'commit', '-m', 'Add the team handbook'], { env });
    git(['-C', work, 'push', bare, 'main'], { env });
    log('seeded handbook.git');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function authorized(request) {
  const header = request.headers.authorization ?? '';
  if (!header.startsWith('Basic ')) return false;
  const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
  const password = decoded.slice(decoded.indexOf(':') + 1);
  return decoded.includes(':') && password === TOKEN;
}

function serveGit(request, response, name) {
  ensureBareRepository(name);
  const url = new URL(request.url, `http://127.0.0.1:${PORT}`);
  const backend = spawn('git', ['http-backend'], {
    env: {
      PATH: process.env.PATH,
      GIT_PROJECT_ROOT: REPO_ROOT,
      GIT_HTTP_EXPORT_ALL: '1',
      REMOTE_USER: 'dev',
      REMOTE_ADDR: request.socket.remoteAddress ?? '127.0.0.1',
      REQUEST_METHOD: request.method,
      PATH_INFO: decodeURIComponent(url.pathname),
      QUERY_STRING: url.search.slice(1),
      CONTENT_TYPE: request.headers['content-type'] ?? '',
      ...(request.headers['content-length'] ? { CONTENT_LENGTH: request.headers['content-length'] } : {}),
      ...(request.headers['content-encoding'] ? { HTTP_CONTENT_ENCODING: request.headers['content-encoding'] } : {}),
      ...(request.headers['git-protocol'] ? { GIT_PROTOCOL: request.headers['git-protocol'] } : {}),
    },
  });
  request.pipe(backend.stdin);

  // CGI output: headers, a blank line, then the body.
  let buffered = Buffer.alloc(0);
  let headersSent = false;
  backend.stdout.on('data', (chunk) => {
    if (headersSent) {
      response.write(chunk);
      return;
    }
    buffered = Buffer.concat([buffered, chunk]);
    const end = buffered.indexOf('\r\n\r\n');
    const endLf = buffered.indexOf('\n\n');
    const split = end !== -1 ? [end, 4] : endLf !== -1 ? [endLf, 2] : null;
    if (!split) return;
    let status = 200;
    for (const line of buffered.subarray(0, split[0]).toString().split(/\r?\n/)) {
      const colon = line.indexOf(':');
      if (colon === -1) continue;
      const key = line.slice(0, colon).trim();
      const value = line.slice(colon + 1).trim();
      if (key.toLowerCase() === 'status') status = Number.parseInt(value, 10);
      else response.setHeader(key, value);
    }
    response.writeHead(status);
    headersSent = true;
    response.write(buffered.subarray(split[0] + split[1]));
  });
  backend.stderr.on('data', (chunk) => log(chunk.toString().trim()));
  backend.on('close', () => {
    if (!headersSent) response.writeHead(500);
    response.end();
  });
}

mkdirSync(REPO_ROOT, { recursive: true });
seedHandbook();

createServer((request, response) => {
  const url = new URL(request.url, `http://127.0.0.1:${PORT}`);
  const match = REPO_NAME.exec(url.pathname);
  if (!match) {
    response.writeHead(404).end('Not a repository path. Use /<name>.git\n');
    return;
  }
  if (!authorized(request)) {
    response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="dev-git-remote"' }).end();
    return;
  }
  log(`${request.method} ${url.pathname}${url.search}`);
  serveGit(request, response, match[1]);
}).listen(PORT, '127.0.0.1', () => {
  log(`serving ${REPO_ROOT} at http://127.0.0.1:${PORT}/<name>.git (token: ${TOKEN})`);
});
