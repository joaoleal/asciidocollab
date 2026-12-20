#!/usr/bin/env bash
# Build the sample project's Git repository, with a few weeks of history by two authors.
#
# Usage: make-history.sh <target-directory>
#
# The target must be empty or missing. A directory this script filled before is also accepted, and
# is rebuilt from scratch, so running the script twice gives the same repository. Authors, dates and
# messages are fixed, and nothing is signed, so the commit hashes are the same on every run.
#
# The files in this directory are the final state. Earlier states are derived from them: a chapter
# cut off before a section, or a sentence with its earlier wording. Each derivation checks that the
# text it changes is really there, so an edit to a chapter that breaks the history fails loudly.

set -euo pipefail

SOURCE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT_NAME="$(basename "${BASH_SOURCE[0]}")"

if [[ $# -ne 1 ]]; then
  echo "usage: $SCRIPT_NAME <target-directory>" >&2
  exit 2
fi

TARGET="$1"
mkdir -p "$TARGET"
TARGET="$(cd "$TARGET" && pwd)"

if [[ "$TARGET" == "$SOURCE_DIR" || "$TARGET" == "$SOURCE_DIR"/* ]]; then
  echo "$SCRIPT_NAME: the target must be outside $SOURCE_DIR" >&2
  exit 2
fi

# Accept an empty directory, or one a previous run produced (marked by .git/tidewater-sample).
if [[ -n "$(ls -A "$TARGET")" ]]; then
  if [[ -f "$TARGET/.git/tidewater-sample" ]]; then
    find "$TARGET" -mindepth 1 -maxdepth 1 -exec rm -rf {} +
  else
    echo "$SCRIPT_NAME: $TARGET is not empty and was not made by this script" >&2
    exit 1
  fi
fi

# Keep the user's own Git configuration, hooks and templates out of the result.
export GIT_CONFIG_GLOBAL=/dev/null
export GIT_CONFIG_NOSYSTEM=1
export TZ=UTC

ANA_NAME="Ana Rita"
ANA_EMAIL="ana.rita@example.com"
PETER_NAME="Peter"
PETER_EMAIL="peter@example.com"

git_in() {
  git -C "$TARGET" -c commit.gpgsign=false -c tag.gpgsign=false -c core.hooksPath=/dev/null "$@"
}

# commit <ana|peter> <ISO date> <message>
commit() {
  local who="$1" when="$2" message="$3" name email
  case "$who" in
    ana) name="$ANA_NAME"; email="$ANA_EMAIL" ;;
    peter) name="$PETER_NAME"; email="$PETER_EMAIL" ;;
    *) echo "unknown author: $who" >&2; exit 1 ;;
  esac
  git_in add --all
  GIT_AUTHOR_NAME="$name" GIT_AUTHOR_EMAIL="$email" GIT_AUTHOR_DATE="$when" \
  GIT_COMMITTER_NAME="$name" GIT_COMMITTER_EMAIL="$email" GIT_COMMITTER_DATE="$when" \
    git_in commit --quiet --no-verify -m "$message"
}

# put <path>: copy the final version of a file.
put() {
  mkdir -p "$TARGET/$(dirname "$1")"
  cp "$SOURCE_DIR/$1" "$TARGET/$1"
  chmod 644 "$TARGET/$1"
}

# put_until <path> <line>: copy the final version up to, not including, the first line equal to <line>.
put_until() {
  local path="$1" stop="$2"
  grep -qxF -- "$stop" "$SOURCE_DIR/$path" || { echo "put_until: '$stop' not in $path" >&2; exit 1; }
  mkdir -p "$TARGET/$(dirname "$path")"
  STOP="$stop" awk '$0 == ENVIRON["STOP"] { exit } { print }' "$SOURCE_DIR/$path" \
    | sed -e ':a' -e '/^\n*$/{$d;N;ba' -e '}' > "$TARGET/$path"
  chmod 644 "$TARGET/$path"
}

# reword <path> <final text> <earlier text>: replace text in the copy in the target, once.
reword() {
  local path="$1"
  FROM="$2" TO="$3" perl -0pi -e '$n = s/\Q$ENV{FROM}\E/$ENV{TO}/; END { exit($n ? 0 : 1) }' "$TARGET/$path" \
    || { echo "reword: text not found in $path: $2" >&2; exit 1; }
}

# drop_sidebar <path> <title line>: delete a titled sidebar block (title, `****` ... `****`) and the blank line after it.
drop_sidebar() {
  local path="$1"
  grep -qxF -- "$2" "$TARGET/$path" || { echo "drop_sidebar: '$2' not in $path" >&2; exit 1; }
  TITLE="$2" awk '
    state == 0 && $0 == ENVIRON["TITLE"] { state = 1; next }
    state == 1 { if ($0 == "****") state = 2; next }
    state == 2 { if ($0 == "****") state = 3; next }
    state == 3 { state = 4; if ($0 == "") next }
    { print }
  ' "$TARGET/$path" > "$TARGET/$path.tmp"
  mv "$TARGET/$path.tmp" "$TARGET/$path"
}

# put_guide: the main file, including only the chapters that exist so far,
# and the reference list only once references.bib exists.
put_guide() {
  local have_refs=0
  [[ -f "$TARGET/references.bib" ]] && have_refs=1
  TARGET_DIR="$TARGET" HAVE_REFS="$have_refs" awk '
    /^:sectnums!:$/ && ENVIRON["HAVE_REFS"] == "0" { exit }
    /^include::chapters\// {
      file = $0; sub(/^include::/, "", file); sub(/\[.*$/, "", file)
      if ((getline line < (ENVIRON["TARGET_DIR"] "/" file)) <= 0) { getline; next }
      close(ENVIRON["TARGET_DIR"] "/" file)
    }
    { print }
  ' "$SOURCE_DIR/guide.adoc" | sed -e ':a' -e '/^\n*$/{$d;N;ba' -e '}' > "$TARGET/guide.adoc"
  chmod 644 "$TARGET/guide.adoc"
}

git_in init --quiet --initial-branch=main
touch "$TARGET/.git/tidewater-sample"

# --- Week 1 -----------------------------------------------------------------------------------------

put _attributes.adoc
reword _attributes.adoc ":retention-days: 14" ":retention-days: 7"
put images/logo.svg
put_until chapters/01-introduction.adoc "[[conventions]]"
put_guide
reword guide.adoc ":revdate: 2026-11-30" ":revdate: 2026-11-02"
commit ana "2026-11-02T09:14:00+00:00" "Start the operator's guide: main file, attributes and introduction"

put_until chapters/01-introduction.adoc "[[getting-help]]"
commit ana "2026-11-03T10:02:00+00:00" "Introduction: typographic conventions and the five admonitions"

put_until chapters/02-installation.adoc "[[certificates]]"
put_guide
reword guide.adoc ":revdate: 2026-11-30" ":revdate: 2026-11-02"
commit ana "2026-11-04T14:37:00+00:00" "Installation: requirements, ports and package install"

put images/journal-segments.svg
put_until chapters/03-architecture.adoc "[[flows]]"
drop_sidebar chapters/03-architecture.adoc ".Delivery guarantees"
reword chapters/03-architecture.adoc \
  $'After a sink confirms a batch, the worker records how far that sink has got in the partition.\nThis record is the sink\'s _checkpoint_.\nEach sink has its own, so a slow archive does not hold back a fast database.\nIf a worker stops, another worker picks up the partition from the last checkpoints.' \
  $'After a sink confirms a batch, the worker records its position in the journal.\nThis record is the flow\'s _checkpoint_.\nIf a worker stops, another worker picks up the partition from the last checkpoint.'
reword chapters/03-architecture.adoc "the worker does not move that sink's checkpoint, so" "the worker does not move the checkpoint, so"
reword chapters/03-architecture.adoc "and every sink of the flow has moved past it." "and every flow that reads the partition has moved past it."
reword chapters/03-architecture.adoc \
  "This is how a {product} cluster absorbs a slow database or an hour-long outage of an object store without dropping events." \
  "This is how {product} survives a slow database or an object store outage without losing events."
put_guide
reword guide.adoc ":revdate: 2026-11-30" ":revdate: 2026-11-02"
commit ana "2026-11-05T16:20:00+00:00" "Architecture: data flow diagram and the four roles"

put images/console-overview.svg
put_until chapters/02-installation.adoc "[[single-host]]"
commit ana "2026-11-06T11:45:00+00:00" "Installation: certificates, first configuration, start-up checks and the console"

# --- Week 2 -----------------------------------------------------------------------------------------

put_until chapters/03-architecture.adoc "[[observability]]"
drop_sidebar chapters/03-architecture.adoc ".Delivery guarantees"
reword chapters/03-architecture.adoc \
  $'After a sink confirms a batch, the worker records how far that sink has got in the partition.\nThis record is the sink\'s _checkpoint_.\nEach sink has its own, so a slow archive does not hold back a fast database.\nIf a worker stops, another worker picks up the partition from the last checkpoints.' \
  $'After a sink confirms a batch, the worker records its position in the journal.\nThis record is the flow\'s _checkpoint_.\nIf a worker stops, another worker picks up the partition from the last checkpoint.'
reword chapters/03-architecture.adoc "the worker does not move that sink's checkpoint, so" "the worker does not move the checkpoint, so"
reword chapters/03-architecture.adoc "and every sink of the flow has moved past it." "and every flow that reads the partition has moved past it."
reword chapters/03-architecture.adoc \
  "This is how a {product} cluster absorbs a slow database or an hour-long outage of an object store without dropping events." \
  "This is how {product} survives a slow database or an object store outage without losing events."
reword chapters/03-architecture.adoc \
  $'Workers are interchangeable.\nPut them wherever there is spare CPU close to the journal hosts.' \
  $'Workers are interchangeable.\nPut them wherever there is spare CPU.'
commit peter "2026-11-09T09:31:00+00:00" "Architecture: flows, deployment layout and host failures"

put_until chapters/04-configuration.adoc "[[secrets]]"
put_guide
reword guide.adoc ":revdate: 2026-11-30" ":revdate: 2026-11-02"
commit peter "2026-11-10T13:08:00+00:00" "Configuration: where settings come from, the file, and the settings table"

put chapters/01-introduction.adoc
commit ana "2026-11-11T09:12:00+00:00" "Introduction: getting help and reporting errors in the guide"

put themes/tidewater-theme.yml
put themes/IBMPlexSans-Regular.ttf
put themes/IBMPlexSans-Bold.ttf
put themes/IBMPlexSans-Italic.ttf
put themes/IBMPlexSans-BoldItalic.ttf
put themes/OFL.txt
commit ana "2026-11-11T15:52:00+00:00" "PDF theme with the brand colours and IBM Plex Sans headings"

put chapters/03-architecture.adoc
reword chapters/03-architecture.adoc \
  "This is how a {product} cluster absorbs a slow database or an hour-long outage of an object store without dropping events." \
  "This is how {product} survives a slow database or an object store outage without losing events."
reword chapters/03-architecture.adoc \
  $'Workers are interchangeable.\nPut them wherever there is spare CPU close to the journal hosts.' \
  $'Workers are interchangeable.\nPut them wherever there is spare CPU.'
commit peter "2026-11-12T10:15:00+00:00" "Architecture: delivery guarantees, one checkpoint per sink, and the metrics to watch"

put_until chapters/04-configuration.adoc "[[applying-changes]]"
commit peter "2026-11-13T17:40:00+00:00" "Configuration: worker threads and secrets"

# --- Week 3 -----------------------------------------------------------------------------------------

put chapters/02-installation.adoc
commit ana "2026-11-16T09:05:00+00:00" "Installation: single-host setup, upgrades and removal"

put _attributes.adoc
put chapters/04-configuration.adoc
reword chapters/04-configuration.adoc \
  $'Settings that need a restart are the ones that change the identity of a host or the ports it listens on.footnote:[In {product} {product-previous-version}, `worker.threads` also needed a restart. That changed in {product-version}.]' \
  $'Settings that need a restart are the ones that change the identity of a host or the ports it listens on.'
commit peter "2026-11-17T11:22:00+00:00" "Configuration: applying changes; retention default raised to 14 days"

put references.bib
put_until chapters/05-capacity-planning.adoc "[[headroom]]"
put_guide
reword guide.adoc ":revdate: 2026-11-30" ":revdate: 2026-11-02"
commit ana "2026-11-18T14:10:00+00:00" "Capacity planning: formulas, bursts, disk sizing and a worked example"

put_until chapters/06-troubleshooting.adoc "[[after-incident]]"
put_guide
reword guide.adoc ":revdate: 2026-11-30" ":revdate: 2026-11-02"
commit ana "2026-11-19T16:33:00+00:00" "Troubleshooting: first steps, reading logs and common problems"

put chapters/05-capacity-planning.adoc
commit ana "2026-11-20T10:48:00+00:00" "Capacity planning: headroom, growth and a checklist"

# --- Week 4 -----------------------------------------------------------------------------------------

put chapters/appendix-a-glossary.adoc
put_guide
reword guide.adoc ":revdate: 2026-11-30" ":revdate: 2026-11-02"
commit ana "2026-11-23T09:27:00+00:00" "Glossary appendix"

put chapters/06-troubleshooting.adoc
commit ana "2026-11-24T15:02:00+00:00" "Troubleshooting: after an incident and reporting a bug"

put chapters/03-architecture.adoc
commit ana "2026-11-25T11:18:00+00:00" "Architecture: copy edits"

put images/backpressure.svg
put images/scaling-workers.svg
commit ana "2026-11-26T14:44:00+00:00" "Add illustrations of a burst and of workers scaling out"

put chapters/04-configuration.adoc
commit peter "2026-11-27T10:03:00+00:00" "Configuration: note that worker.threads no longer needs a restart"

put guide.adoc
commit ana "2026-11-30T09:00:00+00:00" "Set the revision date for the 3.2 guide"

# The last commit must leave exactly the files in this directory.
if ! diff -r --exclude=.git --exclude="$SCRIPT_NAME" "$SOURCE_DIR" "$TARGET" > /dev/null; then
  echo "$SCRIPT_NAME: the final commit differs from $SOURCE_DIR" >&2
  diff -r --exclude=.git --exclude="$SCRIPT_NAME" "$SOURCE_DIR" "$TARGET" >&2 || true
  exit 1
fi

echo "Built $(git_in rev-list --count HEAD) commits in $TARGET"
