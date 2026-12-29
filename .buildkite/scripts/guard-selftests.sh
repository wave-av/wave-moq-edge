#!/usr/bin/env bash
# Tests of the checks themselves.
#   1. scripts/public-repo-guard/tests/body-policy.test.sh, the last step of the GitHub job
#      "Secrets + content policy".
#   2. foundation-checks.sh and skill-frontmatter.sh, each with and without a planted fault, in a
#      temporary repository. Key-like text is put together at run time, so this file has none.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$here/../.."
command -v rg >/dev/null || { echo "guard-selftests: ripgrep (rg) is missing" >&2; exit 2; }

result="$(bash scripts/public-repo-guard/tests/body-policy.test.sh)" || { printf '%s\n' "$result"; exit 1; }
printf '%s\n' "$result"
[[ "$result" =~ \ [1-9][0-9]*\ passed,\ 0\ failed$ ]] || { echo "guard-selftests: the body policy test ran no cases" >&2; exit 1; }

work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
failures=0
total=0

# expect <exit> <check> <name> [text the log must contain]
expect() {
  local want="$1" check="$2" name="$3" text="${4:-}" got=0 out
  git -C "$repo" add -A
  out="$("$here/$check.sh" "$repo" 2>&1)" || got=$?
  total=$((total + 1))
  if [[ "$got" != "$want" || "$out" != *"$text"* ]]; then
    failures=$((failures + 1))
    printf '  FAIL %s: %s (want exit %s, got %s)\n%s\n' "$check" "$name" "$want" "$got" "$out"
  elif [[ -n "${planted:-}" && "$out" == *"$planted"* ]]; then
    failures=$((failures + 1))
    printf '  FAIL %s: %s (the log shows the planted key)\n' "$check" "$name"
  else
    printf '  ok   %s: %s\n' "$check" "$name"
  fi
  planted=""
}
fresh() {
  repo="$work/$total"
  git init -q "$repo"
  mkdir -p "$repo/.github"
  echo 'export const ok = true;' >"$repo/index.ts"
}
lines() { yes '//' | head -n "$1" || true; }
# skill <folder> <frontmatter line...>
skill() {
  mkdir -p "$repo/skills/$1"
  printf '%s\n' '---' "${@:2}" '---' 'Text' >"$repo/skills/$1/SKILL.md"
}

echo "foundation-checks and skill-frontmatter"
filler="0123456789abcdef0123456789abcdef01234567"
upper="0123456789ABCDEF"

fresh; expect 0 foundation-checks 'clean files'
for planted_key in "sk""-$filler" "sk_""live_$filler" "sk_""test_$filler" "npm""_$filler" "sbp""_$filler" \
  "github_""pat_$filler" "AK""IA$upper" "ghp""_$filler" "AIza""Sy$filler" "xai""-$filler" "xoxb""-$filler" \
  "-----BEGIN RSA ""PRIVATE KEY"; do
  fresh; planted="$planted_key"; echo "const key = '$planted';" >"$repo/key.ts"
  expect 1 foundation-checks "a planted key that starts with ${planted_key:0:4}"
done
key_line="const key = 'ghp""_$filler';"
fresh; mkdir "$repo/src"; printf '%s\n' '' "$key_line" >"$repo/src/key.ts"
expect 1 foundation-checks 'the log shows the place of a key in a folder' './src/key.ts:2'
fresh; echo "$key_line" >"$repo/key.ts"; echo './key.ts:1:' >"$repo/.github/.secret-allowlist"
expect 0 foundation-checks 'a key at a place in the exception list'
fresh; echo "$key_line" >"$repo/key.ts"; echo './other.ts:1:' >"$repo/.github/.secret-allowlist"
expect 1 foundation-checks 'a key at another place than the exception list' './key.ts:1'
fresh; mkdir "$work/tools"; printf '%s\n' '#!/bin/sh' 'exit 2' >"$work/tools/grep"; chmod 755 "$work/tools/grep"
PATH="$work/tools:$PATH" expect 2 foundation-checks 'an error of grep' 'grep failed with exit 2'
fresh; lines 801 >"$repo/long.ts"; mkdir "$work/broken"
printf '%s\n' '#!/bin/sh' 'case "$*" in *ls-files*) exit 128 ;; esac' "exec '$(command -v git)' \"\$@\"" >"$work/broken/git"
chmod 755 "$work/broken/git"
PATH="$work/broken:$PATH" expect 128 foundation-checks 'an error of git'
fresh; echo "const key = 'ghp""_$filler'; // pragma: allowlist secret" >"$repo/key.ts"
expect 0 foundation-checks 'the same key on a line marked as an exception'
fresh; lines 800 >"$repo/long.ts"; expect 0 foundation-checks 'a file of 800 lines'
for name in long.ts long.tsx long.js long.py 'long name.ts'; do
  fresh; lines 801 >"$repo/$name"; expect 1 foundation-checks "801 lines in $name"
done
fresh; lines 801 >"$repo/long.d.ts"; expect 0 foundation-checks '801 lines in a type file'
fresh; lines 801 >"$repo/long.ts"; echo long.ts >"$repo/.github/.filesize-allowlist"
expect 0 foundation-checks '801 lines in a listed exception'

fresh; expect 0 skill-frontmatter 'no SKILL.md'
fresh; skill good 'name: good' 'description: Shows it'
expect 0 skill-frontmatter 'a correct SKILL.md' '1 SKILL.md files checked, 0 problems'
# One run for all faults, because each run may install PyYAML. The log must name each fault once.
skill block 'name: block'; echo 'Text' >"$repo/skills/block/SKILL.md"
skill name 'name: other' 'description: Shows it'
skill nothing 'name: nothing'
skill twice 'name: twice' 'name: twice' 'description: Shows it'
skill yaml 'name: yaml' 'description: [open'
skill list '- list'
skill hooks 'name: hooks' 'description: Shows it' 'hooks:'
skill tools 'name: tools' 'description: Shows it' 'allowed-tools: []'
planted="ghp""_$filler"
skill value 'name: value' 'description: Shows it' "other: !!int $planted"
mkdir -p "$repo/skills/good/references/old"; echo 'Text' >"$repo/skills/good/references/old/SKILL.md"
mkdir -p "$repo/.agent/skills/hidden"; echo 'Text' >"$repo/.agent/skills/hidden/SKILL.md"
mkdir -p "$repo/.claude/skills/hidden"; echo 'Text' >"$repo/.claude/skills/hidden/SKILL.md"
expect 1 skill-frontmatter 'eleven faulty SKILL.md files' "FAIL .agent/skills/hidden/SKILL.md: no frontmatter block
FAIL .claude/skills/hidden/SKILL.md: no frontmatter block
FAIL skills/block/SKILL.md: no frontmatter block
FAIL skills/hooks/SKILL.md: hooks is present but empty
FAIL skills/list/SKILL.md: frontmatter is not a mapping
FAIL skills/name/SKILL.md: name is not the folder name
FAIL skills/nothing/SKILL.md: missing or empty description
FAIL skills/tools/SKILL.md: allowed-tools is present but empty
FAIL skills/twice/SKILL.md: duplicate key in frontmatter line 2
FAIL skills/value/SKILL.md: invalid YAML
FAIL skills/yaml/SKILL.md: invalid YAML in frontmatter line 2
12 SKILL.md files checked, 11 problems"

echo "  $((total - failures)) passed, $failures failed"
((failures == 0))
