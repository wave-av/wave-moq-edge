"""Checks the frontmatter of every tracked SKILL.md. Same rules as .github/workflows/_checks.yml."""
import os
import re
import subprocess
import sys

import yaml

SKIP = ("/references/", "/_external/", "/_consolidated", "/_archived", "/node_modules/", "/dist/")


def problems(path):
    folder = os.path.basename(os.path.dirname(path))
    with open(path, encoding="utf-8", errors="replace") as handle:
        text = handle.read()
    block = re.match(r"^---\s*\n(.*?)\n---", text, re.S)
    if not block:
        return ["no frontmatter block"]
    found = []
    seen, twice = set(), set()
    for line in block.group(1).split("\n"):
        key = re.match(r"^([A-Za-z_][\w-]*):", line)
        if key:
            (twice if key.group(1) in seen else seen).add(key.group(1))
    if twice:
        found.append("duplicate keys: " + ", ".join(sorted(twice)))
    try:
        data = yaml.safe_load(block.group(1)) or {}
    except yaml.YAMLError as error:
        # The position is enough. The text around it could be anything.
        mark = getattr(error, "problem_mark", None)
        return found + ["invalid YAML" + (f" in frontmatter line {mark.line + 1}" if mark else "")]
    if not isinstance(data, dict):
        return found + ["frontmatter is not a mapping"]
    if data.get("name") != folder:
        found.append("name is not the folder name")
    if not str(data.get("description") or "").strip():
        found.append("missing or empty description")
    for key in ("allowed-tools", "hooks"):
        if key in data and (data[key] is None or (isinstance(data[key], (list, dict, str)) and not data[key])):
            found.append(f"{key} is present but empty")
    return found


listed = subprocess.run(["git", "ls-files", "-z", "--", "*SKILL.md"], capture_output=True, check=True).stdout
paths = [os.fsdecode(name) for name in listed.split(b"\0") if name]
paths = [path for path in paths if not any(part in "/" + path for part in SKIP)]
count = 0
for path in paths:
    for problem in problems(path):
        count += 1
        print(ascii(f"FAIL {path}: {problem}")[1:-1])
print(f"{len(paths)} SKILL.md files checked, {count} problems")
sys.exit(1 if count else 0)
