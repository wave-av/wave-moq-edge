# Buildkite checks

These checks do the work of the three GitHub checks that `main` requires. They hold no secret, and
they deploy nothing.

| Required GitHub check | Buildkite step | What it runs |
|---|---|---|
| `gate / checks` | `foundation-checks` | `scripts/foundation-checks.sh`: key patterns, and no code file over 800 lines |
| `gate / skill-validate` | `skill-frontmatter` | `scripts/skill-frontmatter.sh`: frontmatter of the `SKILL.md` files |
| `Secrets + content policy` | `guard-gitleaks` | gitleaks 8.30.1 with `.gitleaks.toml`, from the pinned CI kit |
| | `guard-content-policy` | the content policy, from the pinned CI kit |
| | `guard-selftests` | the body policy test, and the two scripts above with and without planted faults |

`pipeline.yml` and `wave-ci.sh` are fixed files of the CI kit. Edit only `wave-ci.json` and `scripts/`.

Differences from the GitHub checks:

- The content policy runs without the list of private repository names, because a public build gets
  no confidential list. Every other rule runs.
- A new entry in `.gitleaks.toml` or `.guardignore`, or a new `# guard:allow` line, counts only after it
  is on the base branch. Other exceptions count at once, as on GitHub.
- The content policy also reads binary files, UTF-16 text and files that `.ignore` hides.
- A pull request from a fork needs the label `ci:approved`, and its build has no
  `guard-content-policy` step. The merge queue build has it. So require that step by its own name,
  never only the result of the whole build. A change from a fork can then merge only through a
  branch of this repository.
- The logs never show the text of a finding. gitleaks shows only how many findings there are.

Not covered: `gate / verify-routes` and `Body content policy`. `main` does not require them.

Run a check on your own computer:

```bash
.buildkite/scripts/foundation-checks.sh
.buildkite/scripts/skill-frontmatter.sh
.buildkite/scripts/guard-selftests.sh   # needs ripgrep
```

To move the checks to another repository, copy this folder and change `repo` and `pipeline` in
`wave-ci.json`. gitleaks also needs `.gitleaks.toml`, and the body policy test needs
`scripts/public-repo-guard/`.
