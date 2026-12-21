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

# Accept an empty directory, or one a previous run produced (marked by .git/sample-project).
if [[ -n "$(ls -A "$TARGET")" ]]; then
  if [[ -f "$TARGET/.git/sample-project" ]]; then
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
touch "$TARGET/.git/sample-project"

# --- Week 1 -----------------------------------------------------------------------------------------

put _attributes.adoc
reword _attributes.adoc ":reading-speed: 200" ":reading-speed: 230"
put images/logo.svg
put_until chapters/01-introduction.adoc "[[conventions]]"
put_guide
reword guide.adoc ":revdate: 2026-11-30" ":revdate: 2026-11-02"
commit ana "2026-11-02T09:14:00+00:00" "Start the guide: main file, attributes and introduction"

put_until chapters/01-introduction.adoc "[[getting-help]]"
commit ana "2026-11-03T10:02:00+00:00" "Introduction: conventions and the five kinds of note"

put images/document-parts.svg
put_until chapters/02-first-document.adoc "[[emphasis]]"
put_guide
reword guide.adoc ":revdate: 2026-11-30" ":revdate: 2026-11-02"
commit ana "2026-11-04T14:37:00+00:00" "First document: header, sections and paragraphs"

put_until chapters/03-from-source-to-page.adoc "[[running-converter]]"
reword chapters/03-from-source-to-page.adoc \
  "The parser does not know which one, so a new format needs a new converter and nothing else." \
  "The parser does not know which one."
put_guide
reword guide.adoc ":revdate: 2026-11-30" ":revdate: 2026-11-02"
commit ana "2026-11-05T16:20:00+00:00" "From source to page: the path of a document, and each step"

put_until chapters/02-first-document.adoc "[[comments]]"
commit ana "2026-11-06T11:45:00+00:00" "First document: emphasis, links and lists"

# --- Week 2 -----------------------------------------------------------------------------------------

put_until chapters/03-from-source-to-page.adoc "[[extensions]]"
reword chapters/03-from-source-to-page.adoc \
  "The parser does not know which one, so a new format needs a new converter and nothing else." \
  "The parser does not know which one."
commit peter "2026-11-09T09:31:00+00:00" "From source to page: running a converter, and themes"

put images/table-parts.svg
put_until chapters/04-building-blocks.adoc "[[code]]"
put_guide
reword guide.adoc ":revdate: 2026-11-30" ":revdate: 2026-11-02"
commit peter "2026-11-10T13:08:00+00:00" "Building blocks: lists and tables"

put chapters/01-introduction.adoc
commit ana "2026-11-11T09:12:00+00:00" "Introduction: where to find more"

put themes/guide-theme.yml
put themes/IBMPlexSans-Regular.ttf
put themes/IBMPlexSans-Bold.ttf
put themes/IBMPlexSans-Italic.ttf
put themes/IBMPlexSans-BoldItalic.ttf
put themes/OFL.txt
commit ana "2026-11-11T15:52:00+00:00" "PDF theme with IBM Plex Sans headings"

put chapters/03-from-source-to-page.adoc
reword chapters/03-from-source-to-page.adoc \
  "The parser does not know which one, so a new format needs a new converter and nothing else." \
  "The parser does not know which one."
commit peter "2026-11-12T10:15:00+00:00" "From source to page: extensions, and what to check when a page looks wrong"

put_until chapters/04-building-blocks.adoc "[[footnotes]]"
reword chapters/04-building-blocks.adoc \
  "Use it for icons and small symbols." \
  "Use it for icons."
commit peter "2026-11-13T17:40:00+00:00" "Building blocks: code, images, notes and quotes"

# --- Week 3 -----------------------------------------------------------------------------------------

put chapters/02-first-document.adoc
commit ana "2026-11-16T09:05:00+00:00" "First document: comments, and the whole page"

put _attributes.adoc
put chapters/04-building-blocks.adoc
reword chapters/04-building-blocks.adoc \
  "Use it for icons and small symbols." \
  "Use it for icons."
commit peter "2026-11-17T11:22:00+00:00" "Building blocks: footnotes; reading speed lowered to 200 words"

put references.bib
put_until chapters/05-formulas.adoc "[[formula-example]]"
put_guide
reword guide.adoc ":revdate: 2026-11-30" ":revdate: 2026-11-02"
commit ana "2026-11-18T14:10:00+00:00" "Formulas: inline, block, and the parts of a formula"

put images/file-layout.svg
put_until chapters/06-long-documents.adoc "[[working-in-a-team]]"
put_guide
reword guide.adoc ":revdate: 2026-11-30" ":revdate: 2026-11-02"
commit ana "2026-11-19T16:33:00+00:00" "Long documents: splitting files, attributes and references"

put chapters/05-formulas.adoc
commit ana "2026-11-20T10:48:00+00:00" "Formulas: a worked example and a checklist"

# --- Week 4 -----------------------------------------------------------------------------------------

put chapters/appendix-a-quick-reference.adoc
put_guide
reword guide.adoc ":revdate: 2026-11-30" ":revdate: 2026-11-02"
commit ana "2026-11-23T09:27:00+00:00" "Quick reference appendix"

put chapters/06-long-documents.adoc
commit ana "2026-11-24T15:02:00+00:00" "Long documents: working in a team and publishing"

put chapters/03-from-source-to-page.adoc
commit ana "2026-11-25T11:18:00+00:00" "From source to page: say what a new format needs"

put images/formula-parts.svg
commit ana "2026-11-26T14:44:00+00:00" "Add an illustration of a formula"

put chapters/04-building-blocks.adoc
commit peter "2026-11-27T10:03:00+00:00" "Building blocks: inline images suit small symbols"

put guide.adoc
commit ana "2026-11-30T09:00:00+00:00" "Set the revision date for version 1.4"

# The last commit must leave exactly the files in this directory.
if ! diff -r --exclude=.git --exclude="$SCRIPT_NAME" "$SOURCE_DIR" "$TARGET" > /dev/null; then
  echo "$SCRIPT_NAME: the final commit differs from $SOURCE_DIR" >&2
  diff -r --exclude=.git --exclude="$SCRIPT_NAME" "$SOURCE_DIR" "$TARGET" >&2 || true
  exit 1
fi

echo "Built $(git_in rev-list --count HEAD) commits in $TARGET"
