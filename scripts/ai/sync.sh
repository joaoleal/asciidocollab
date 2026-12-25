#!/usr/bin/env bash
# Regenerates every generated AI-tooling file from the versions pinned in scripts/ai/versions.env:
# the Spec Kit skills and commands for Claude Code and OpenCode, the Spec Kit scripts and templates,
# and the git, github, agent-context, architecture-guard and security-review extensions. It also installs the
# third-party skills pinned in skills-lock.json, which git ignores, and links every skill in .agents/skills into
# .claude/skills, then records and checks the result (scripts/ci/ai-tooling.mjs).
#
# Usage: scripts/ai/sync.sh [--force] [--skills]
#   --force   regenerate everything from the pins, replacing any hand edit to a generated file
#   --skills  reinstall every pinned third-party skill, not only the missing ones
#
# Only what changed is reinstalled, because a reinstall rewrites timestamps and reorders hooks. Never
# pass --force to a `specify` command by hand: it overwrites customized files. Customizations belong in
# .specify/templates/overrides/ and in authored skills under .agents/skills/, which this script never touches.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
# shellcheck source=versions.env
source scripts/ai/versions.env

FORCE=0
RESTORE_SKILLS=0
for argument in "$@"; do
  case "$argument" in
    --force) FORCE=1 ;;
    --skills) RESTORE_SKILLS=1 ;;
    -h | --help) sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "sync.sh: unknown argument '$argument' (try --help)" >&2; exit 2 ;;
  esac
done

step() { printf '\033[1;34m[ai-sync]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[ai-sync]\033[0m %s\n' "$*" >&2; exit 1; }

command -v uvx >/dev/null || die "uvx not found. Install uv: https://docs.astral.sh/uv/"
command -v node >/dev/null || die "node not found."

# The pinned CLI runs through uvx, so nothing is installed globally and no other version can be picked up.
export COLUMNS=160
specify() { uvx --quiet --from "git+https://github.com/github/spec-kit.git@${SPECIFY_COMMIT}" specify "$@"; }
json_field() { node -e 'const [file, ...path] = process.argv.slice(1); let value = JSON.parse(require("fs").readFileSync(file, "utf8")); for (const key of path) value = value?.[key]; process.stdout.write(String(value ?? ""));' "$@"; }

# Set when this run regenerated files from the pins; only then may it record them as generated.
REGENERATED=0

installed_speckit="$(json_field .specify/integration.json version)"
if [[ $FORCE == 1 || $installed_speckit != "$SPECIFY_VERSION" ]]; then
  step "Spec Kit ${installed_speckit:-none} → ${SPECIFY_VERSION}: integrations and bundled extensions"
  REGENERATED=1
  # --force: everything these write is generated (customizations live in templates/overrides), so a
  # file that differs is a hand edit to replace, not a customization to keep.
  specify integration upgrade opencode --force </dev/null
  specify integration upgrade claude --force </dev/null
  # Bundled extensions ship inside the CLI, so this installs the versions that belong to the pin.
  # `--force` here replaces the extension's files but keeps its *-config.yml.
  for extension in git github agent-context; do
    specify extension add "$extension" --force </dev/null
  done
else
  step "Spec Kit ${SPECIFY_VERSION} already installed"
fi

installed_guard="$(json_field .specify/extensions/.registry extensions architecture-guard version)"
if [[ $FORCE == 1 || $installed_guard != "$ARCHITECTURE_GUARD_VERSION" ]]; then
  step "Architecture Guard ${installed_guard:-none} → ${ARCHITECTURE_GUARD_VERSION}"
  REGENERATED=1
  # Not in the configured catalog, so `extension update` cannot reach it. The CLI asks to confirm a
  # source outside the catalog; the commit pinned in versions.env is that confirmation. Fed by process
  # substitution, not a pipe: under pipefail, `yes` dying of SIGPIPE would fail the whole step.
  specify extension add architecture-guard --force \
    --from "https://github.com/DyanGalih/architecture-guard/archive/${ARCHITECTURE_GUARD_COMMIT}.zip" < <(yes)
else
  step "Architecture Guard ${ARCHITECTURE_GUARD_VERSION} already installed"
fi

installed_review="$(json_field .specify/extensions/.registry extensions security-review version)"
if [[ $FORCE == 1 || $installed_review != "$SECURITY_REVIEW_VERSION" ]]; then
  step "Security Review ${installed_review:-none} → ${SECURITY_REVIEW_VERSION}"
  REGENERATED=1
  # Installed from the pinned commit like Architecture Guard, for the same reasons.
  specify extension add security-review --force \
    --from "https://github.com/DyanGalih/security-review/archive/${SECURITY_REVIEW_COMMIT}.zip" < <(yes)
else
  step "Security Review ${SECURITY_REVIEW_VERSION} already installed"
fi

# The extensions ship their upstream npm manifests, but nothing here installs or builds them: the agents
# read their prompts, and their CLIs need a dist/ that is never built. Left in place, those manifests put
# the extensions' dev dependencies in the repository's dependency graph, so Dependabot opens security PRs
# against files this script owns, and every such PR fails the generated-files check. Dependabot's
# `exclude-paths` does not help: it covers version updates only, not security updates.
step "Removing the extensions' npm manifests"
find .specify/extensions -mindepth 2 -maxdepth 2 -type f \
  \( -name package.json -o -name package-lock.json -o -name npm-shrinkwrap.json -o -name pnpm-lock.yaml \
     -o -name pnpm-workspace.yaml -o -name yarn.lock -o -name bun.lock -o -name bun.lockb \) -delete

# An extension registers its commands only for the default integration. Making each one the default
# in turn registers every extension command for both agents; Claude stays the default.
step "Registering extension commands for OpenCode and Claude Code"
specify integration use opencode </dev/null >/dev/null
specify integration use claude </dev/null >/dev/null

# Left empty, agent-context writes CLAUDE.md, which this project never has.
config=.specify/extensions/agent-context/agent-context-config.yml
if grep -q '^context_file: ""' "$config"; then
  sed -i 's/^context_file: ""/context_file: AGENTS.md/' "$config"
fi

# A skill's files are checked against the hash in the lock, so a changed upstream fails here. The skills
# are reinstalled when one is missing or the lock differs from the one they were installed from, so a
# pin bump arrives with the next run.
INSTALLED_LOCK=.agents/.skills-lock.installed.json
cmp -s skills-lock.json "$INSTALLED_LOCK" || RESTORE_SKILLS=1
while read -r name; do
  [[ -f ".agents/skills/$name/SKILL.md" ]] || RESTORE_SKILLS=1
done < <(node -p 'Object.keys(JSON.parse(require("fs").readFileSync("skills-lock.json", "utf8")).skills).join("\n")')
if [[ $RESTORE_SKILLS == 1 ]]; then
  step "Installing the third-party skills from skills-lock.json (skills ${SKILLS_CLI_VERSION})"
  DISABLE_TELEMETRY=1 DO_NOT_TRACK=1 npx -y "skills@${SKILLS_CLI_VERSION}" install --frozen-lockfile -a claude-code </dev/null
  cp skills-lock.json "$INSTALLED_LOCK"
fi

step "Linking .agents/skills into .claude/skills"
mkdir -p .claude/skills
for skill_directory in .agents/skills/*/; do
  name="$(basename "$skill_directory")"
  link=".claude/skills/$name"
  target="../../.agents/skills/$name"
  if [[ -L $link ]]; then
    [[ "$(readlink "$link")" == "$target" ]] || ln -sfn "$target" "$link"
  elif [[ -e $link ]]; then
    die "$link is a real directory. Authored skills live in .agents/skills/$name; move it there."
  else
    ln -s "$target" "$link"
  fi
done
# A link whose skill was removed from .agents/skills.
for link in .claude/skills/*; do
  if [[ -L $link && ! -e $link ]]; then rm "$link"; fi
done

# Recording is only honest after a regeneration: otherwise it would accept a hand edit as generated.
if [[ $REGENERATED == 1 ]]; then
  step "Recording the generated files"
  node scripts/ci/ai-tooling.mjs --write-lock
fi
node scripts/ci/ai-tooling.mjs || die "Check failed. A hand edit to a generated file: move it to its authored place (AGENTS.md → AI tooling), then run scripts/ai/sync.sh --force to regenerate."
git status --short -- .claude .agents .opencode .specify scripts/ai AGENTS.md
