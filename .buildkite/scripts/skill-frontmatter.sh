#!/usr/bin/env bash
# Frontmatter of the SKILL.md files. Does the work of the GitHub job "gate / skill-validate"
# (.github/workflows/_checks.yml). A repository without SKILL.md files passes.
# Usage: skill-frontmatter.sh [folder of a git checkout]   (default: this repository)
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "${1:-$here/../..}"
git rev-parse --is-inside-work-tree >/dev/null

skills="$(git ls-files -- '*SKILL.md')"
if [[ -z "$skills" ]]; then
  echo "ok   no SKILL.md files, nothing to check"
  exit 0
fi

# -I keeps files of this checkout off Python's import path.
# Exit 1 means a faulty SKILL.md, exit 2 means that the check itself could not run.
python=python3
if ! python3 -I -c 'import yaml' 2>/dev/null; then
  work="$(mktemp -d)"
  trap 'rm -rf -- "$work"' EXIT
  python="$work/venv/bin/python"
  if ! { python3 -I -m venv "$work/venv" &&
    "$python" -I -m pip install --quiet --disable-pip-version-check --only-binary :all: --require-hashes \
      -r "$here/skill-frontmatter.requirements.txt"; }; then
    echo "skill-frontmatter: could not install PyYAML" >&2
    exit 2
  fi
fi
"$python" -I "$here/skill-frontmatter.py"
