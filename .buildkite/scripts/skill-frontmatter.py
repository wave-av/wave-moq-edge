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
    # Messages name the line and never its text, because build logs can be public.
    seen = set()
    for number, line in enumerate(block.group(1).split("\n"), 1):
        key = re.match(r"^([A-Za-z_][\w-]*):", line)
        if key:
            if key.group(1) in seen:
                found.append(f"duplicate key in frontmatter line {number}")
            seen.add(key.group(1))
    try:
        data = yaml.safe_load(block.group(1)) or {}
    except Exception as error:  # also ValueError and RecursionError, for example from "!!int text"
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
