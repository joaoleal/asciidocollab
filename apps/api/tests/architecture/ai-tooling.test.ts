import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * Tests the AI tooling check (`scripts/ci/ai-tooling.mjs`).
 *
 * The check exists because an edit to a generated skill was silently lost when Spec Kit regenerated it. A
 * check that cannot fail would repeat that loss while reporting a pass, so every failure it promises is
 * asserted here against a fixture, alongside the edits it must allow.
 *
 * The check derives its root from its own location, so copying it into `<fixture>/scripts/ci/` points it
 * at the fixture with no test-only switch in the script.
 */
const CHECK = path.resolve(__dirname, '../../../../scripts/ci/ai-tooling.mjs');

/**
 * Writes a file under the fixture root, creating its directories.
 *
 * @param root - Fixture root.
 * @param file - Path relative to the root.
 * @param contents - Text to write.
 */
function put(root: string, file: string, contents: string): void {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), contents);
}

/**
 * Builds a fixture shaped like this repository's AI tooling, as `sync.sh` leaves it.
 *
 * @returns The fixture root, with the generated-files lock already written.
 */
function buildFixture(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'ai-tooling-'));
  mkdirSync(path.join(root, 'scripts', 'ci'), { recursive: true });
  copyFileSync(CHECK, path.join(root, 'scripts', 'ci', 'ai-tooling.mjs'));
  put(root, 'scripts/ai/versions.env', 'SPECIFY_VERSION=1.5.1\nARCHITECTURE_GUARD_VERSION=3.15.1\nSECURITY_REVIEW_VERSION=2.2.1\n');
  put(
    root,
    '.specify/integration.json',
    JSON.stringify({ version: '1.5.1', installed_integrations: ['opencode', 'claude'], default_integration: 'claude' }),
  );
  put(root, '.specify/init-options.json', JSON.stringify({ speckit_version: '1.5.1' }));
  put(root, '.specify/extensions/.registry', JSON.stringify({ extensions: { 'architecture-guard': { version: '3.15.1' }, 'security-review': { version: '2.2.1' } } }));
  put(root, '.specify/extensions/agent-context/agent-context-config.yml', 'context_file: AGENTS.md\n');
  put(root, '.specify/extensions.yml', 'hooks: {}\n');
  put(root, '.specify/scripts/bash/common.sh', '# generated\n');
  put(root, '.specify/templates/tasks-template.md', '# generated\n');
  put(root, '.specify/templates/overrides/tasks-template.md', '# customized\n');
  put(root, '.specify/memory/constitution.md', '# constitution\n');
  put(root, '.claude/skills/speckit-plan/SKILL.md', '# plan\n');
  put(root, '.opencode/commands/speckit.plan.md', '# plan\n');
  put(root, '.claude/skills/speckit-git-commit/SKILL.md', '# commit\n');
  put(root, '.opencode/commands/speckit.git.commit.md', '# commit\n');
  put(root, '.agents/skills/authored/SKILL.md', '# authored\n');
  symlinkSync('../../.agents/skills/authored', path.join(root, '.claude/skills/authored'));
  put(root, 'skills-lock.json', JSON.stringify({ skills: {} }));
  execFileSync('node', [path.join(root, 'scripts', 'ci', 'ai-tooling.mjs'), '--write-lock']);
  return root;
}

/**
 * Runs the check over a fixture.
 *
 * @param root - Fixture root.
 * @returns The check's exit code and combined output.
 */
function runCheck(root: string): { code: number; output: string } {
  try {
    const output = execFileSync('node', [path.join(root, 'scripts', 'ci', 'ai-tooling.mjs')], {
      encoding: 'utf8',
      stdio: 'pipe',
    });
    return { code: 0, output };
  } catch (error: unknown) {
    const failure: { status?: number; stdout?: string; stderr?: string } =
      typeof error === 'object' && error !== null ? error : {};
    return { code: failure.status ?? 1, output: `${failure.stdout ?? ''}${failure.stderr ?? ''}` };
  }
}

let root = '';

beforeEach(() => {
  root = buildFixture();
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('the AI tooling check', () => {
  it('passes on tooling exactly as the sync left it', () => {
    expect(runCheck(root)).toMatchObject({ code: 0 });
  });

  it.each([
    ['the constitutions', '.specify/memory/constitution.md'],
    ['a template override', '.specify/templates/overrides/tasks-template.md'],
    ['the extension hooks', '.specify/extensions.yml'],
    ['an authored skill', '.agents/skills/authored/SKILL.md'],
  ])('allows editing %s', (_label, file) => {
    appendFileSync(path.join(root, file), 'edited\n');
    expect(runCheck(root)).toMatchObject({ code: 0 });
  });

  it('allows context_files that name only AGENTS.md', () => {
    put(root, '.specify/extensions/agent-context/agent-context-config.yml', 'context_file: AGENTS.md\ncontext_files: [AGENTS.md]\n');
    expect(runCheck(root)).toMatchObject({ code: 0 });
  });

  it('ignores a file git ignores inside a generated folder', () => {
    execFileSync('git', ['init', '-q'], { cwd: root });
    put(root, '.gitignore', '*.swp\n');
    put(root, '.specify/templates/.tasks-template.md.swp', 'editor litter\n');
    expect(runCheck(root)).toMatchObject({ code: 0 });
  });

  it('allows a pinned skill that is not installed', () => {
    put(root, 'skills-lock.json', JSON.stringify({ skills: { pinned: {} } }));
    expect(runCheck(root)).toMatchObject({ code: 0 });
  });

  it.each([
    ['ignores it', '/.agents/skills/pinned\n/.claude/skills/pinned\n', 0],
    ['does not ignore it', '/.claude/skills/pinned\n', 1],
  ])('checks the ignore lines of a pinned skill that is not installed, when git %s', (_label, ignored, expected) => {
    execFileSync('git', ['init', '-q'], { cwd: root });
    put(root, 'skills-lock.json', JSON.stringify({ skills: { pinned: {} } }));
    put(root, '.gitignore', ignored);
    expect(runCheck(root)).toMatchObject({ code: expected });
  });

  describe('with a pinned skill installed', () => {
    beforeEach(() => {
      execFileSync('git', ['init', '-q'], { cwd: root });
      put(root, 'skills-lock.json', JSON.stringify({ skills: { pinned: {} } }));
      put(root, '.agents/skills/pinned/SKILL.md', '# pinned\n');
      symlinkSync('../../.agents/skills/pinned', path.join(root, '.claude/skills/pinned'));
    });

    it('passes when git ignores the skill and its link', () => {
      put(root, '.gitignore', '/.agents/skills/pinned\n/.claude/skills/pinned\n');
      expect(runCheck(root)).toMatchObject({ code: 0 });
    });

    it.each([
      ['the skill', '/.claude/skills/pinned\n', /\.agents\/skills\/pinned is installed from skills-lock\.json/],
      ['its link', '/.agents/skills/pinned\n', /\.claude\/skills\/pinned is installed from skills-lock\.json/],
    ])('fails when git does not ignore %s', (_label, ignored, message) => {
      put(root, '.gitignore', ignored);
      const { code, output } = runCheck(root);
      expect(code).toBe(1);
      expect(output).toMatch(message);
    });

    it('fails when the skill is committed despite being ignored', () => {
      put(root, '.gitignore', '/.agents/skills/pinned\n/.claude/skills/pinned\n');
      execFileSync('git', ['add', '-f', '.agents/skills/pinned/SKILL.md'], { cwd: root });
      const { code, output } = runCheck(root);
      expect(code).toBe(1);
      expect(output).toMatch(/\.agents\/skills\/pinned is installed from skills-lock\.json/);
    });
  });

  it('counts an untracked file git does not ignore inside a generated folder', () => {
    execFileSync('git', ['init', '-q'], { cwd: root });
    put(root, '.specify/templates/extra.md', '# extra\n');
    const { code, output } = runCheck(root);
    expect(code).toBe(1);
    expect(output).toMatch(/extra\.md is in the generated set but was not written/);
  });

  it('points a hand edit to a regeneration with --force', () => {
    appendFileSync(path.join(root, '.claude/skills/speckit-plan/SKILL.md'), 'edited\n');
    expect(runCheck(root).output).toMatch(/run scripts\/ai\/sync\.sh --force to regenerate/);
  });

  it.each<[string, () => void, RegExp]>([
    [
      'a hand edit to a generated skill',
      () => appendFileSync(path.join(root, '.claude/skills/speckit-plan/SKILL.md'), 'edited\n'),
      /speckit-plan\/SKILL\.md was edited after/,
    ],
    [
      'a hand edit to a generated template',
      () => appendFileSync(path.join(root, '.specify/templates/tasks-template.md'), 'edited\n'),
      /tasks-template\.md was edited after/,
    ],
    [
      'a generated file the sync did not write',
      () => put(root, '.specify/scripts/bash/extra.sh', '# extra\n'),
      /extra\.sh is in the generated set but was not written/,
    ],
    [
      'a generated file that disappeared',
      () => unlinkSync(path.join(root, '.specify/scripts/bash/common.sh')),
      /common\.sh was generated by scripts\/ai\/sync\.sh but is gone/,
    ],
    [
      'Spec Kit files from another version',
      () => put(root, 'scripts/ai/versions.env', 'SPECIFY_VERSION=1.6.0\nARCHITECTURE_GUARD_VERSION=3.15.1\nSECURITY_REVIEW_VERSION=2.2.1\n'),
      /record 1\.5\.1, but scripts\/ai\/versions\.env pins 1\.6\.0/,
    ],
    [
      'another Architecture Guard version',
      () => put(root, 'scripts/ai/versions.env', 'SPECIFY_VERSION=1.5.1\nARCHITECTURE_GUARD_VERSION=3.16.0\nSECURITY_REVIEW_VERSION=2.2.1\n'),
      /Architecture Guard 3\.15\.1 is installed, but .* pins 3\.16\.0/,
    ],
    [
      'another Security Review version',
      () => put(root, 'scripts/ai/versions.env', 'SPECIFY_VERSION=1.5.1\nARCHITECTURE_GUARD_VERSION=3.15.1\nSECURITY_REVIEW_VERSION=2.3.0\n'),
      /Security Review 2\.2\.1 is installed, but .* pins 2\.3\.0/,
    ],
    [
      'Security Review missing',
      () => put(root, '.specify/extensions/.registry', JSON.stringify({ extensions: { 'architecture-guard': { version: '3.15.1' } } })),
      /Security Review is not installed, but .* pins 2\.2\.1/,
    ],
    [
      'OpenCode as the default agent',
      () =>
        put(
          root,
          '.specify/integration.json',
          JSON.stringify({ version: '1.5.1', installed_integrations: ['opencode', 'claude'], default_integration: 'opencode' }),
        ),
      /default integration is opencode/,
    ],
    [
      'a command OpenCode lacks',
      () => unlinkSync(path.join(root, '.opencode/commands/speckit.git.commit.md')),
      /Claude Code has speckit-git-commit but OpenCode has no matching command/,
    ],
    [
      'an authored skill without a link',
      () => put(root, '.agents/skills/unlinked/SKILL.md', '# unlinked\n'),
      /\.agents\/skills\/unlinked is not linked into \.claude\/skills/,
    ],
    [
      'a broken skill link',
      () => symlinkSync('../../.agents/skills/removed', path.join(root, '.claude/skills/removed')),
      /\.claude\/skills\/removed is a broken link/,
    ],
    [
      'an authored skill kept in .claude/skills',
      () => put(root, '.claude/skills/stray/SKILL.md', '# stray\n'),
      /\.claude\/skills\/stray is a skill kept outside \.agents\/skills/,
    ],
    [
      'an unreadable skills lock',
      () => put(root, 'skills-lock.json', '{'),
      /skills-lock\.json is not valid JSON/,
    ],
    [
      'agent context written anywhere but AGENTS.md',
      () => put(root, '.specify/extensions/agent-context/agent-context-config.yml', 'context_file: ""\n'),
      /context_file to ""/,
    ],
    [
      'a CLAUDE.md listed inline in context_files',
      () =>
        put(
          root,
          '.specify/extensions/agent-context/agent-context-config.yml',
          'context_file: AGENTS.md\ncontext_files: [AGENTS.md, "CLAUDE.md"]\n',
        ),
      /lists "CLAUDE\.md" in context_files/,
    ],
    [
      'a CLAUDE.md listed as a block in context_files',
      () =>
        put(
          root,
          '.specify/extensions/agent-context/agent-context-config.yml',
          'context_file: AGENTS.md\ncontext_files:\n  - AGENTS.md\n  - CLAUDE.md\n',
        ),
      /lists "CLAUDE\.md" in context_files/,
    ],
    [
      'a CLAUDE.md',
      () => put(root, 'apps/example/CLAUDE.md', '# guidance\n'),
      /apps\/example\/CLAUDE\.md exists/,
    ],
  ])('fails on %s', (_label, mutate, message) => {
    mutate();
    const { code, output } = runCheck(root);
    expect(code).toBe(1);
    expect(output).toMatch(message);
  });
});
