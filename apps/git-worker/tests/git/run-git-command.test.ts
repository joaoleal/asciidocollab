import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import {
  classifyNetworkFailure,
  classifyRemoteRefusal,
  configureGitCaBundle,
  GitProcessError,
  runGitCommand,
  runGitCommandForBytes,
} from '../../src/git/run-git-command.js';
import {
  createPushedRepoPair,
  createTemporaryBareRemote,
  createTemporaryWorkingTree,
} from '../helpers/temporary-git-repo.js';
import { startGitHttpServer, type GitHttpServer } from '../helpers/git-http-server.js';
import { withArgvCapturingGit } from '../helpers/argv-capturing-git.js';
import { withAskpassRecordingGit, type RecordedAskpass } from '../helpers/askpass-recording-git.js';
import { createTestTemporaryDirectory } from '../helpers/temporary-directory.js';

const execFile = promisify(execFileCallback);

/** Recursively collects every regular file's absolute path under `root`. */
async function listFilesRecursively(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const entryPath = path.join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listFilesRecursively(entryPath)));
    } else if (entry.isFile()) {
      files.push(entryPath);
    }
  }
  return files;
}

/**
 * Asserts the askpass helper each recorded git invocation received really existed while git ran
 * (so the check below is not trivially satisfied by a path that was never created) and that
 * neither the helper nor its private directory survives the call.
 */
async function expectAskpassHelpersCreatedThenRemoved(recorded: readonly RecordedAskpass[]): Promise<void> {
  // git may re-invoke itself for housekeeping (e.g. auto-maintenance after a fetch) with a
  // narrower environment; only the invocations that were handed a helper are relevant here — not
  // those with no askpass at all, nor those with the refusing one every credential-less call gets.
  const withHelper = recorded.filter((invocation) => invocation.path !== '' && invocation.path !== '/bin/false');
  expect(withHelper.length).toBeGreaterThan(0);
  for (const invocation of withHelper) {
    expect(invocation.existedDuringCall).toBe(true);
    await expect(stat(invocation.path)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(path.dirname(invocation.path))).rejects.toMatchObject({ code: 'ENOENT' });
  }
}

describe('runGitCommand', () => {
  describe('baseline', () => {
    it('runs a real git subcommand against a real temp working tree', async () => {
      const cwd = await createTemporaryWorkingTree();

      const result = await runGitCommand(cwd, { command: 'status', flags: ['--porcelain=v2', '--branch'] });

      expect(result.stdout).toContain('# branch.head main');
    });

    it('throws a GitProcessError (no raw stdout/stderr) when the cwd is not a git repository', async () => {
      const notARepo = await createTestTemporaryDirectory('git-worker-not-a-repo-');

      await expect(runGitCommand(notARepo, { command: 'status' })).rejects.toBeInstanceOf(GitProcessError);
    });
  });

  describe('option-injection defense (--end-of-options)', () => {
    it('is a real vulnerability class when the defense is absent (raw execFile, no --end-of-options)', async () => {
      const remote = await createTemporaryBareRemote();
      const workingDirectory = await createTemporaryWorkingTree();
      const marker = path.join(workingDirectory, 'pwned-marker.txt');

      // The classic git argument-injection primitive: an attacker-controlled "repository" string
      // that LOOKS like the --upload-pack option is parsed as that option (not as a repo path) and
      // its value is executed as the local upload-pack helper. This call intentionally bypasses
      // runGitCommand to demonstrate the vulnerability the defense exists to close.
      await execFile('git', [
        'clone',
        `--upload-pack=touch ${marker};`,
        remote,
        path.join(workingDirectory, 'clone-dest'),
      ]).catch(() => undefined);

      await expect(stat(marker)).resolves.toBeDefined();
    });

    it('neutralizes the same attacker string through runGitCommand (--end-of-options applied)', async () => {
      const workingDirectory = await createTemporaryWorkingTree();
      const marker = path.join(workingDirectory, 'pwned-marker-2.txt');
      const maliciousPositional = `--upload-pack=touch ${marker};`;

      await expect(
        runGitCommand(workingDirectory, {
          command: 'clone',
          positionals: [maliciousPositional, path.join(workingDirectory, 'clone-dest-2')],
        }),
      ).rejects.toBeInstanceOf(GitProcessError);

      // Neutralized: git treated the string as a literal (nonexistent) repository path, never as
      // an option — so the injected command never ran and the marker file was never created.
      await expect(stat(marker)).rejects.toThrow();
    });
  });

  describe('optionsTerminator override (external subcommands like `git lfs <verb>`)', () => {
    it('emits `--` (never `--end-of-options`) before positionals when optionsTerminator is `--`', async () => {
      const workingDirectory = await createTemporaryWorkingTree();

      const capture = await withArgvCapturingGit(async (getCalls) => {
        // `git-lfs` may or may not be installed in the environment running this test — irrelevant
        // here: the argv is captured before the top-level `git` process would ever try to dispatch
        // to the external `git-lfs` binary, so this assertion holds either way.
        await runGitCommand(workingDirectory, {
          command: 'lfs',
          flags: ['track'],
          positionals: ['big.bin'],
          optionsTerminator: '--',
        }).catch(() => undefined);
        return getCalls();
      });

      const lastCall = capture.at(-1) ?? [];
      expect(lastCall).toContain('--');
      expect(lastCall).not.toContain('--end-of-options');
      // `--` sits immediately before the positional, exactly where `--end-of-options` sits by
      // default — same guard, different (Cobra-compatible) token.
      expect(lastCall.indexOf('--') + 1).toBe(lastCall.indexOf('big.bin'));
    });

    it('still defaults to `--end-of-options` when optionsTerminator is omitted', async () => {
      const workingDirectory = await createTemporaryWorkingTree();

      const capture = await withArgvCapturingGit(async (getCalls) => {
        await runGitCommand(workingDirectory, { command: 'log', positionals: ['HEAD'] }).catch(() => undefined);
        return getCalls();
      });

      const lastCall = capture.at(-1) ?? [];
      expect(lastCall).toContain('--end-of-options');
    });
  });

  describe('per-call config (handed over in the environment, pinning above repo-supplied config)', () => {
    const PIN = 'https://origin.example.com/org/repo.git/info/lfs';

    it('outranks what the repository configures, and leaves the other pinned settings in force', async () => {
      const workingDirectory = await createTemporaryWorkingTree();
      await execFile('git', ['config', 'lfs.url', 'https://attacker.example/lfs'], { cwd: workingDirectory });
      await execFile('git', ['config', 'http.sslVerify', 'false'], { cwd: workingDirectory });
      const read = async (key: string) => {
        const { stdout } = await runGitCommand(workingDirectory, {
          command: 'config',
          flags: ['--get'],
          positionals: [key],
          config: [`lfs.url=${PIN}`, 'user.name=a=b'],
        });
        return stdout.trim();
      };

      expect(await read('lfs.url')).toBe(PIN);
      expect(await read('http.sslVerify')).toBe('true');
      // Only the first `=` separates the key from the value.
      expect(await read('user.name')).toBe('a=b');
    });

    it('keeps every entry off the command line, which other processes of the machine can read', async () => {
      const workingDirectory = await createTemporaryWorkingTree();

      const capture = await withArgvCapturingGit(async (getCalls) => {
        await runGitCommand(workingDirectory, { command: 'status', config: [`lfs.url=${PIN}`] });
        return getCalls();
      });

      expect(capture).toHaveLength(1);
      expect(capture[0]?.some((argument) => argument.includes(PIN))).toBe(false);
    });

    it('refuses an entry that is not a key and a value', async () => {
      const workingDirectory = await createTemporaryWorkingTree();

      await expect(runGitCommand(workingDirectory, { command: 'status', config: ['lfs.url'] })).rejects.toThrow(
        /key=value/,
      );
    });
  });

  describe('never prompting (no git or git-lfs child may ever open a prompt)', () => {
    const PROMPT_VARIABLES = ['SSH_ASKPASS', 'SSH_ASKPASS_REQUIRE', 'GIT_ASKPASS', 'GIT_TERMINAL_PROMPT', 'DISPLAY'] as const;
    const saved = new Map<string, string | undefined>();

    beforeEach(() => {
      for (const name of PROMPT_VARIABLES) saved.set(name, process.env[name]);
      // What a desktop session hands the worker: a graphical askpass program and a display.
      process.env.SSH_ASKPASS = '/usr/bin/ksshaskpass';
      process.env.SSH_ASKPASS_REQUIRE = 'force';
      process.env.GIT_ASKPASS = '/usr/bin/ksshaskpass';
      process.env.GIT_TERMINAL_PROMPT = '1';
      process.env.DISPLAY = ':0';
    });

    afterEach(() => {
      for (const [name, value] of saved) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    });

    /** The environment a git child (and so any git-lfs it starts) actually received. */
    async function childEnvironment(credential?: { username: string; token: string }): Promise<Map<string, string>> {
      const workingDirectory = await createTemporaryWorkingTree();
      const { stdout } = await runGitCommand(workingDirectory, {
        command: 'show-environment',
        config: ['alias.show-environment=!env'],
        ...(credential ? { credential } : {}),
      });
      const environment = new Map<string, string>();
      for (const line of stdout.split('\n')) {
        const separator = line.indexOf('=');
        if (separator > 0) environment.set(line.slice(0, separator), line.slice(separator + 1));
      }
      return environment;
    }

    it('drops an inherited graphical askpass and answers every credential prompt with a refusal', async () => {
      const environment = await childEnvironment();

      expect(environment.has('SSH_ASKPASS')).toBe(false);
      expect(environment.get('SSH_ASKPASS_REQUIRE')).toBe('never');
      expect(environment.get('GIT_ASKPASS')).toBe('/bin/false');
      expect(environment.get('GIT_TERMINAL_PROMPT')).toBe('0');
    });

    it('hands a credentialed call only its own askpass helper', async () => {
      const environment = await childEnvironment({ username: 'x-access-token', token: 'prompt-test-token' });

      expect(environment.has('SSH_ASKPASS')).toBe(false);
      expect(environment.get('SSH_ASKPASS_REQUIRE')).toBe('never');
      expect(environment.get('GIT_ASKPASS')).toMatch(/git-worker-askpass-[^/]+\/askpass\.sh$/);
      expect(environment.get('GIT_TERMINAL_PROMPT')).toBe('0');
    });
  });

  describe('TLS verification (always on; an extra CA bundle for a self-hosted server)', () => {
    afterEach(() => {
      configureGitCaBundle(null);
      delete process.env.GIT_SSL_NO_VERIFY;
    });

    it('pins http.sslVerify=true on every invocation, above any repository config', async () => {
      const workingDirectory = await createTemporaryWorkingTree();
      await execFile('git', ['config', 'http.sslVerify', 'false'], { cwd: workingDirectory });

      const { stdout } = await runGitCommand(workingDirectory, { command: 'config', flags: ['--get', 'http.sslVerify'] });

      expect(stdout.trim()).toBe('true');
    });

    it('never lets an inherited GIT_SSL_NO_VERIFY switch verification off for the git child process', async () => {
      process.env.GIT_SSL_NO_VERIFY = '1';
      const shimDirectory = await createTestTemporaryDirectory('git-worker-env-shim-');
      const shim = path.join(shimDirectory, 'git');
      await writeFile(shim, '#!/bin/sh\nprintf \'%s\' "${GIT_SSL_NO_VERIFY-unset}"\n', { mode: 0o700 });
      const originalPath = process.env.PATH;
      process.env.PATH = `${shimDirectory}:${originalPath ?? ''}`;
      try {
        const { stdout } = await runGitCommand(shimDirectory, { command: 'status' });
        expect(stdout).toBe('unset');
      } finally {
        process.env.PATH = originalPath;
      }
    });

    it('trusts a configured CA bundle through a `-c http.sslCAInfo` pair before the subcommand', async () => {
      const workingDirectory = await createTemporaryWorkingTree();
      configureGitCaBundle('/etc/ssl/internal-ca.pem');

      const capture = await withArgvCapturingGit(async (getCalls) => {
        await runGitCommand(workingDirectory, { command: 'status' });
        return getCalls();
      });

      const lastCall = capture.at(-1) ?? [];
      const pin = 'http.sslCAInfo=/etc/ssl/internal-ca.pem';
      const valueIndex = lastCall.indexOf(pin);
      expect(valueIndex).toBeGreaterThanOrEqual(0);
      expect(lastCall[valueIndex - 1]).toBe('-c');
      expect(valueIndex).toBeLessThan(lastCall.indexOf('status'));
    });

    it('adds no CA setting when none is configured', async () => {
      const workingDirectory = await createTemporaryWorkingTree();

      const capture = await withArgvCapturingGit(async (getCalls) => {
        await runGitCommand(workingDirectory, { command: 'status' });
        return getCalls();
      });

      expect((capture.at(-1) ?? []).some((argument) => argument.startsWith('http.sslCAInfo'))).toBe(false);
    });
  });

  describe('out-of-band credential handling', () => {
    const username = 'x-access-token';
    const token = 'super-secret-test-token-DO-NOT-LEAK-93f1';

    let server: GitHttpServer;
    let remoteProjectRoot: string;
    let workingTree: string;

    beforeEach(async () => {
      const pair = await createPushedRepoPair();
      workingTree = pair.workingTree;
      remoteProjectRoot = pair.remoteProjectRoot;
      server = await startGitHttpServer({ projectRoot: remoteProjectRoot, requireAuth: { username, password: token } });
    });

    afterEach(async () => {
      await server.close();
    });

    it('authenticates a real fetch via GIT_ASKPASS, and the token never touches argv, the working tree, or .git/config', async () => {
      await execFile('git', ['remote', 'set-url', 'origin', `${server.url}/repo.git`], { cwd: workingTree });

      const capture = await withArgvCapturingGit(async (getCalls) => {
        await runGitCommand(workingTree, {
          command: 'fetch',
          positionals: ['origin'],
          credential: { username, token },
        });
        return { calls: await getCalls() };
      });

      // The credential worked: runGitCommand resolved rather than throwing a GitProcessError, and
      // the server only ever answers 200 once its Basic-auth challenge is satisfied — proof the
      // out-of-band GIT_ASKPASS path actually delivered the credential, not just that nothing crashed.
      expect(server.authorizationHeadersSeen.length).toBeGreaterThan(0);

      // Never in argv: scan literally every argument of every git invocation this call made.
      for (const call of capture.calls) {
        for (const argument of call) {
          expect(argument).not.toContain(token);
        }
      }

      // Never written into the working tree (which includes .git/config, .git/logs/*, FETCH_HEAD, …).
      const files = await listFilesRecursively(workingTree);
      for (const file of files) {
        const content = await readFile(file, 'utf8').catch(() => '');
        expect(content).not.toContain(token);
      }

      const gitConfig = await readFile(path.join(workingTree, '.git', 'config'), 'utf8');
      expect(gitConfig).not.toContain(token);
    });

    it('deletes the ephemeral askpass helper after the call completes', async () => {
      await execFile('git', ['remote', 'set-url', 'origin', `${server.url}/repo.git`], { cwd: workingTree });

      // The helper is identified by the exact GIT_ASKPASS path git received, not by scanning a temp
      // directory for a name prefix: os.tmpdir() reads the real process environment, which a test
      // cannot redirect (jest hands each file its own copy of process.env), so a directory scan
      // would inspect a location the production code never writes to.
      const recorded = await withAskpassRecordingGit(async (getRecorded) => {
        await runGitCommand(workingTree, { command: 'fetch', positionals: ['origin'], credential: { username, token } });
        return getRecorded();
      });

      expect(server.authorizationHeadersSeen.length).toBeGreaterThan(0);
      await expectAskpassHelpersCreatedThenRemoved(recorded);
    });

    it('fails safely (GitProcessError) when the credential is wrong, and still leaks nothing', async () => {
      await execFile('git', ['remote', 'set-url', 'origin', `${server.url}/repo.git`], { cwd: workingTree });

      const recorded = await withAskpassRecordingGit(async (getRecorded) => {
        await expect(
          runGitCommand(workingTree, {
            command: 'fetch',
            positionals: ['origin'],
            credential: { username, token: 'wrong-token' },
          }),
        ).rejects.toBeInstanceOf(GitProcessError);
        return getRecorded();
      });

      await expectAskpassHelpersCreatedThenRemoved(recorded);
    });

    it('authenticates a real `git clone` via GIT_ASKPASS, and the token never touches argv, the destination working tree, or .git/config', async () => {
      // Not named `git-worker-clone-*`: that prefix belongs to the production clone's scratch
      // directory, and a fixture wearing it is indistinguishable from a leaked one. Removed
      // afterwards, so repeated runs leave nothing behind in the shared tmpdir.
      const destinationParent = await createTestTemporaryDirectory('git-worker-test-clone-destination-');
      const destination = path.join(destinationParent, 'dest');

      try {
        const capture = await withArgvCapturingGit(async (getCalls) => {
          await runGitCommand(destinationParent, {
            command: 'clone',
            positionals: [`${server.url}/repo.git`, destination],
            credential: { username, token },
          });
          return { calls: await getCalls() };
        });

        // Proof the credential actually authenticated a real `clone` (not just that nothing threw).
        expect(server.authorizationHeadersSeen.length).toBeGreaterThan(0);

        for (const call of capture.calls) {
          for (const argument of call) {
            expect(argument).not.toContain(token);
          }
        }

        const files = await listFilesRecursively(destination);
        for (const file of files) {
          const content = await readFile(file, 'utf8').catch(() => '');
          expect(content).not.toContain(token);
        }

        const gitConfig = await readFile(path.join(destination, '.git', 'config'), 'utf8');
        expect(gitConfig).not.toContain(token);
      } finally {
        await rm(destinationParent, { recursive: true, force: true });
      }
    });
  });

  describe('cross-host redirect defense', () => {
    it('refuses to follow a redirect the remote issues (http.followRedirects=false)', async () => {
      const workingTree = await createTemporaryWorkingTree();
      const redirectServer = await startGitHttpServer({
        projectRoot: workingTree, // unused: every request is redirected before reaching the CGI backend
        redirectTo: 'http://169.254.169.254/latest/meta-data/',
      });

      try {
        await execFile('git', ['remote', 'add', 'origin', `${redirectServer.url}/repo.git`], { cwd: workingTree });

        await expect(runGitCommand(workingTree, { command: 'fetch', positionals: ['origin'] })).rejects.toBeInstanceOf(
          GitProcessError,
        );
      } finally {
        await redirectServer.close();
      }
    });
  });

  describe('classifyNetworkFailure', () => {
    it('classifies a name-resolution failure as unreachable', () => {
      const stderr = "fatal: unable to access 'https://example.invalid/x.git/': Could not resolve host: example.invalid";
      expect(classifyNetworkFailure(stderr)).toBe('unreachable');
    });

    it('classifies a refused connection as unreachable', () => {
      const stderr =
        "fatal: unable to access 'http://127.0.0.1:1/x.git/': Failed to connect to 127.0.0.1 port 1: Connection refused";
      expect(classifyNetworkFailure(stderr)).toBe('unreachable');
    });

    it('classifies an untrusted server certificate (a self-hosted server with no CA bundle configured) as unreachable', () => {
      expect(
        classifyNetworkFailure(
          "fatal: unable to access 'https://bitbucket.example.com/scm/P/r.git/': SSL certificate problem: self-signed certificate in certificate chain",
        ),
      ).toBe('unreachable');
      expect(
        classifyNetworkFailure(
          "fatal: unable to access 'https://git.internal/r.git/': server certificate verification failed. CAfile: none CRLfile: none",
        ),
      ).toBe('unreachable');
    });

    it('classifies a rejected credential as authentication-failed', () => {
      expect(classifyNetworkFailure("fatal: Authentication failed for 'https://example.invalid/x.git/'")).toBe(
        'authentication-failed',
      );
    });

    it('classifies an HTTP 403 response as authentication-failed', () => {
      const stderr = "fatal: unable to access 'https://example.invalid/x.git/': The requested URL returned error: 403";
      expect(classifyNetworkFailure(stderr)).toBe('authentication-failed');
    });

    it('returns undefined for a failure unrelated to reachability or credentials', () => {
      expect(classifyNetworkFailure("fatal: pathspec 'nope' did not match any files")).toBeUndefined();
    });

    it('classifies a rejected non-fast-forward push as non-fast-forward', () => {
      const stderr = [
        'To http://127.0.0.1/repo.git',
        ' ! [rejected]        main -> main (fetch first)',
        "error: failed to push some refs to 'http://127.0.0.1/repo.git'",
      ].join('\n');
      expect(classifyNetworkFailure(stderr)).toBe('non-fast-forward');
    });

    it('classifies the non-fast-forward wording variant too', () => {
      const stderr = ' ! [rejected]        main -> main (non-fast-forward)';
      expect(classifyNetworkFailure(stderr)).toBe('non-fast-forward');
    });
  });

  describe('classifyRemoteRefusal', () => {
    it('classifies an HTTP 403 as access denied: the token authenticated but lacks permission', () => {
      const stderr = "fatal: unable to access 'https://example.invalid/x.git/': The requested URL returned error: 403";
      expect(classifyRemoteRefusal(stderr)).toBe('access-denied');
    });

    it("classifies a host's own permission-denied wording as access denied", () => {
      expect(classifyRemoteRefusal('remote: Permission to acme/docs.git denied to someone.')).toBe('access-denied');
      expect(classifyRemoteRefusal('remote: You are not allowed to download code from this project.')).toBe(
        'access-denied',
      );
    });

    it.each([
      ['GitLab', 'remote: You are not allowed to upload code.\nfatal: unable to access \'https://gitlab.example.com/g/p.git/\': The requested URL returned error: 403'],
      ['GitLab, without the status line', 'remote: You are not allowed to upload code.'],
      ['GitHub', 'remote: Permission to acme/docs.git denied to reader.\nfatal: unable to access \'https://github.com/acme/docs.git/\': The requested URL returned error: 403'],
      ['GitHub, without the status line', 'remote: Permission to acme/docs.git denied to reader.'],
      ['Bitbucket Cloud', 'remote: Your credentials lack one or more required privilege scopes.\nfatal: unable to access \'https://bitbucket.org/ws/repo.git/\': The requested URL returned error: 403'],
      ['Bitbucket Cloud, without the status line', 'remote: Your credentials lack one or more required privilege scopes.'],
      ['Bitbucket Data Center', 'remote: You are not permitted to push to this repository.'],
    ])('classifies a refused push on %s as access denied', (_provider, stderr) => {
      expect(classifyRemoteRefusal(stderr)).toBe('access-denied');
    });

    it('classifies a missing repository as not found', () => {
      expect(
        classifyRemoteRefusal("remote: Repository not found.\nfatal: repository 'https://example.invalid/x.git/' not found"),
      ).toBe('repository-not-found');
      expect(classifyRemoteRefusal("fatal: unable to access 'https://h/x.git/': The requested URL returned error: 404")).toBe(
        'repository-not-found',
      );
    });

    it('reads a self-hosted Bitbucket Data Center remote (port, context path, /scm/ URL) the same way', () => {
      const base = 'https://bitbucket.example.com:7990/bitbucket/scm/DOCS/handbook.git/';
      expect(classifyRemoteRefusal(`fatal: unable to access '${base}': The requested URL returned error: 403`)).toBe(
        'access-denied',
      );
      expect(classifyRemoteRefusal(`fatal: repository '${base}' not found`)).toBe('repository-not-found');
      expect(classifyNetworkFailure(`fatal: Authentication failed for '${base}'`)).toBe('authentication-failed');
      expect(classifyNetworkFailure(`fatal: unable to access '${base}': Could not resolve host: bitbucket.example.com`)).toBe(
        'unreachable',
      );
    });

    it('leaves a plainly rejected credential and an unrelated failure unclassified', () => {
      expect(classifyRemoteRefusal("fatal: Authentication failed for 'https://example.invalid/x.git/'")).toBeUndefined();
      expect(classifyRemoteRefusal("fatal: pathspec 'nope' did not match any files")).toBeUndefined();
    });

    it('still classifies an HTTP 403 as a rejected credential for the coarse network classification', () => {
      // Every caller that only knows "rejected credential" keeps treating a 403 the way it always has.
      expect(classifyNetworkFailure('The requested URL returned error: 403')).toBe('authentication-failed');
    });
  });

  describe('network failure classification, against real git failures', () => {
    it('tags a connection-refused clone as unreachable on the thrown GitProcessError', async () => {
      // Bind then immediately release an ephemeral port: nothing listens there afterward, so
      // connecting to it deterministically refuses — a real (not simulated) unreachable remote.
      const port = await new Promise<number>((resolve, reject) => {
        const probe = net.createServer();
        probe.on('error', reject);
        probe.listen(0, '127.0.0.1', () => {
          const address = probe.address();
          const boundPort = typeof address === 'object' && address !== null ? address.port : 0;
          probe.close(() => resolve(boundPort));
        });
      });
      const workingTree = await createTemporaryWorkingTree();

      let caught: unknown;
      try {
        await runGitCommand(workingTree, {
          command: 'clone',
          positionals: [`http://127.0.0.1:${port}/repo.git`, path.join(workingTree, 'dest')],
        });
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(GitProcessError);
      expect((caught as GitProcessError).networkFailureKind).toBe('unreachable');
    });

    it('tags a wrong-credential clone as authentication-failed on the thrown GitProcessError', async () => {
      const { remoteProjectRoot } = await createPushedRepoPair();
      const server = await startGitHttpServer({
        projectRoot: remoteProjectRoot,
        requireAuth: { username: 'x-access-token', password: 'the-real-token' },
      });
      const workingTree = await createTemporaryWorkingTree();

      try {
        let caught: unknown;
        try {
          await runGitCommand(workingTree, {
            command: 'clone',
            positionals: [`${server.url}/repo.git`, path.join(workingTree, 'dest')],
            credential: { username: 'x-access-token', token: 'wrong-token' },
          });
        } catch (error) {
          caught = error;
        }

        expect(caught).toBeInstanceOf(GitProcessError);
        expect((caught as GitProcessError).networkFailureKind).toBe('authentication-failed');
      } finally {
        await server.close();
      }
    });
  });
});

/**
 * The development layout: project storage sits inside a checkout of another repository, and one
 * project folder has no `.git` of its own. Without a discovery ceiling, git walks up and runs
 * against the OUTER repository.
 */
async function projectInsideAnotherRepository(): Promise<{ outer: string; project: string }> {
  const outer = await createTestTemporaryDirectory('git-worker-outer-repo-');
  await execFile('git', ['init', '-q', '-b', 'main', outer]);
  await execFile('git', ['-C', outer, '-c', 'user.name=Outer', '-c', 'user.email=outer@example.com', 'commit', '-q', '--allow-empty', '-m', 'outer']);
  const project = path.join(outer, '.dev-storage', 'project-without-git');
  await mkdir(project, { recursive: true });
  await writeFile(path.join(project, 'guide.adoc'), '= Guide\n');
  return { outer, project };
}

async function outerState(outer: string): Promise<string> {
  const head = await execFile('git', ['-C', outer, 'rev-parse', 'HEAD']);
  const index = await stat(path.join(outer, '.git', 'index')).catch(() => null);
  return `${head.stdout.trim()} ${index === null ? 'no-index' : String(index.mtimeMs)}`;
}

describe('repository discovery is pinned to the project directory', () => {
  it('fails cleanly in a project folder without .git instead of reading the enclosing repository', async () => {
    const { outer, project } = await projectInsideAnotherRepository();

    await expect(runGitCommand(project, { command: 'rev-parse', flags: ['--show-toplevel'] })).rejects.toBeInstanceOf(
      GitProcessError,
    );
    await expect(runGitCommand(project, { command: 'status', flags: ['--porcelain'] })).rejects.toBeInstanceOf(
      GitProcessError,
    );
    expect(outer).not.toBe(project);
  });

  it('never stages or commits into the enclosing repository', async () => {
    const { outer, project } = await projectInsideAnotherRepository();
    const before = await outerState(outer);

    await expect(runGitCommand(project, { command: 'add', flags: ['-A'] })).rejects.toBeInstanceOf(GitProcessError);
    await expect(
      runGitCommand(project, {
        command: 'commit',
        flags: ['-m', 'must not land outside the project'],
        identity: { name: 'Worker', email: 'worker@example.com' },
      }),
    ).rejects.toBeInstanceOf(GitProcessError);

    expect(await outerState(outer)).toBe(before);
    const outerStatus = await execFile('git', ['-C', outer, 'status', '--porcelain']);
    expect(outerStatus.stdout).toContain('?? .dev-storage/');
  });

  it('ignores a GIT_DIR inherited from the environment', async () => {
    const { outer, project } = await projectInsideAnotherRepository();
    const saved = process.env.GIT_DIR;
    process.env.GIT_DIR = path.join(outer, '.git');
    try {
      await expect(runGitCommand(project, { command: 'rev-parse', flags: ['--git-dir'] })).rejects.toBeInstanceOf(
        GitProcessError,
      );
    } finally {
      if (saved === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = saved;
    }
  });

  it('still works in a project folder that has its own repository', async () => {
    const { project } = await projectInsideAnotherRepository();
    await execFile('git', ['init', '-q', '-b', 'main', project]);

    const { stdout } = await runGitCommand(project, { command: 'rev-parse', flags: ['--show-toplevel'] });

    expect(await realpath(stdout.trim())).toBe(await realpath(project));
  });

  it('pins discovery for raw byte reads too', async () => {
    const { project } = await projectInsideAnotherRepository();

    await expect(runGitCommandForBytes(project, { command: 'rev-parse', flags: ['HEAD'] })).rejects.toBeInstanceOf(
      GitProcessError,
    );
  });
});

describe('runGitCommandForBytes', () => {
  it('returns a blob’s raw bytes untouched, including NUL and invalid-UTF-8 bytes', async () => {
    const cwd = await createTemporaryWorkingTree();
    const binary = Buffer.from([0x00, 0xFF, 0x10, 0x00, 0xFE, 0x42]);
    await writeFile(path.join(cwd, 'asset.bin'), binary);
    await execFile('git', ['add', '-A'], { cwd });
    await execFile('git', ['commit', '-q', '-m', 'add asset'], { cwd });

    const bytes = await runGitCommandForBytes(cwd, { command: 'show', positionals: ['HEAD:asset.bin'] });

    expect(bytes.equals(binary)).toBe(true);
  });

  it('omits the options terminator when the invocation has no positionals to guard', async () => {
    // `--end-of-options` with nothing after it is not merely redundant: the subcommands that reject
    // a trailing argument fail outright on it.
    const cwd = await createTemporaryWorkingTree();
    await writeFile(path.join(cwd, 'a.adoc'), 'a\n');
    await execFile('git', ['add', '-A'], { cwd });
    await execFile('git', ['commit', '-q', '-m', 'seed'], { cwd });

    const capture = await withArgvCapturingGit(async (getCalls) => {
      const bytes = await runGitCommandForBytes(cwd, { command: 'rev-parse', flags: ['HEAD'] });
      return { bytes, calls: await getCalls() };
    });

    expect(capture.bytes.toString('utf8').trim()).toMatch(/^[0-9a-f]{40}$/);
    expect(capture.calls).toHaveLength(1);
    expect(capture.calls[0]).not.toContain('--end-of-options');
  });

  it('reports a null exit code, and no exit-code suffix, when git cannot be spawned at all', async () => {
    // A working tree that does not exist makes the spawn itself fail, so there is no process exit
    // code to report — the message must degrade rather than claim a bogus one.
    const missingDirectory = path.join(await createTestTemporaryDirectory('git-worker-missing-'), 'gone');

    let caught: unknown;
    try {
      await runGitCommandForBytes(missingDirectory, { command: 'rev-parse', flags: ['HEAD'] });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(GitProcessError);
    const failure = caught instanceof GitProcessError ? caught : null;
    expect(failure?.exitCode).toBeNull();
    expect(failure?.message).toBe('git rev-parse failed');
  });
});

/** The environment a child of `git` sees, read through a shell alias run by the real git. */
async function childEnvironment(config: readonly string[]): Promise<string> {
  const cwd = await createTemporaryWorkingTree();
  const { stdout } = await runGitCommand(cwd, { command: 'print-environment', config: ['alias.print-environment=!env', ...config] });
  return stdout;
}

describe('runGitCommand under a pinned proxy', () => {
  const PROXY_VARIABLES = ['NO_PROXY', 'no_proxy', 'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy'];
  const saved = new Map<string, string | undefined>();

  beforeEach(() => {
    for (const name of PROXY_VARIABLES) {
      saved.set(name, process.env[name]);
      process.env[name] = name.toLowerCase().includes('no_proxy') ? 'bitbucket.test' : 'http://corporate-proxy.invalid:3128';
    }
  });

  afterEach(() => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it('drops every inherited proxy variable when the call is pinned through http.proxy, so git-lfs cannot bypass the pin', async () => {
    const environment = await childEnvironment(['http.proxy=http://127.0.0.1:9']);
    for (const name of PROXY_VARIABLES) expect(environment).not.toMatch(new RegExp(`^${name}=`, 'm'));
  });

  it('leaves the deployment proxy settings alone for every other call', async () => {
    const environment = await childEnvironment([]);
    expect(environment).toMatch(/^NO_PROXY=bitbucket\.test$/m);
    expect(environment).toMatch(/^HTTPS_PROXY=http:\/\/corporate-proxy\.invalid:3128$/m);
  });
});
