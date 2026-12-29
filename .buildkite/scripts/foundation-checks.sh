#!/usr/bin/env bash
# Secret patterns and file size. Does the work of the GitHub job "gate / checks"
# (.github/workflows/_checks.yml) with the same patterns, exceptions and limit.
# Differences: a hit is reported as path and line only, because build logs can be public,
# and an error while reading fails the check.
# Usage: foundation-checks.sh [folder of a git checkout]   (default: this repository)
set -euo pipefail
export LC_ALL=C

cd "${1:-$(dirname "${BASH_SOURCE[0]}")/../..}"
git rev-parse --is-inside-work-tree >/dev/null
max_lines=800
failed=0

# File names come from the pull request, so control characters never reach the log.
printable() { tr -d '\000-\010\013-\037\177'; }

# --- secret patterns ----------------------------------------------------------
patterns='(sk-[A-Za-z0-9]{20}|sk_(live|test)_[A-Za-z0-9]{20}|npm_[A-Za-z0-9]{30}|sbp_[a-f0-9]{40}|github_pat_[A-Za-z0-9_]{40}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{30}|AIzaSy[A-Za-z0-9_-]{20}|xai-[A-Za-z0-9]{40}|xoxb-[A-Za-z0-9-]+|-----BEGIN [A-Z ]*PRIVATE KEY)'

# grep answers 1 for "nothing found". Anything above 1 is an error.
search() {
  local result=0
  grep "$@" || result=$?
  if ((result > 1)); then
    echo "foundation-checks: grep failed with exit $result" >&2
    return "$result"
  fi
}

hits="$(search -rIEn "$patterns" --exclude-dir=.git --exclude-dir=node_modules --exclude-dir=dist .)"
hits="$(search -v 'allowlist secret' <<<"$hits")"
if [[ -f .github/.secret-allowlist ]]; then
  hits="$(search -vFf .github/.secret-allowlist <<<"$hits")"
fi
if [[ -n "$hits" ]]; then
  echo "FAIL secret-like pattern found. Do not commit credentials:"
  # Keep "path:line" and drop the text of the line.
  sed -E 's/^([^:]*:[0-9]+):.*$/  \1/; s/^([^ ]).*$/  (a file whose name has a colon or line break)/' <<<"$hits" | printable
  failed=1
else
  echo "ok   no secret-like pattern"
fi

# --- file size ----------------------------------------------------------------
too_long=0
checked=0
list="$(mktemp)"
trap 'rm -f -- "$list"' EXIT
# Through a file, so that an error of git ends the check instead of leaving an empty list.
git ls-files -z -- '*.ts' '*.tsx' '*.js' '*.py' >"$list"
while IFS= read -r -d '' file; do
  case "$file" in *.types.ts | *.d.ts) continue ;; esac
  if [[ -f .github/.filesize-allowlist ]] && grep -qxF -- "$file" .github/.filesize-allowlist; then continue; fi
  lines="$(wc -l <"$file")"
  checked=$((checked + 1))
  if ((lines > max_lines)); then
    printf 'FAIL %s has %d lines (more than %d)\n' "$file" "$lines" "$max_lines" | printable
    too_long=1
  fi
done <"$list"
if ((too_long)); then failed=1; else echo "ok   $checked files have at most $max_lines lines"; fi

exit "$failed"
