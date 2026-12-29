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
- A pull request build uses the `.gitleaks.toml` of the base branch.
- Logs show the place of a finding and never its text.

Not covered: `gate / verify-routes` and `Body content policy`. `main` does not require them.

Run a check on your own computer:

```bash
.buildkite/scripts/foundation-checks.sh
.buildkite/scripts/skill-frontmatter.sh
.buildkite/scripts/guard-selftests.sh   # needs ripgrep
```

To move the checks to another repository, copy this folder and change `repo` and `pipeline` in
`wave-ci.json`. The body policy test also needs `scripts/public-repo-guard/`.
