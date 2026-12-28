# Vendored private packages

These are the exact `@wave-av` package files this site installs. They are committed because the private registry does not
hold `spoke-chassis` 0.20.9 yet. wave-trust-edge, wave-docs-www, wave-sdk-www, wave-agents-www and wave-blog-www do the same.

| File | Where it comes from |
|---|---|
| `wave-av-spoke-chassis-0.20.9.tgz` | The same file as in wave-trust-edge. Its source is `packages/spoke-chassis` 0.20.9 in wave-foundation |
| `wave-av-messaging-0.2.1.tgz`, `wave-av-observability-0.2.3.tgz` | The same files as in wave-developer |

`test/vendor.test.ts` checks each file against its hash in `package-lock.json`. Nothing updates these files automatically.
To move to a new version:

1. Put the new `.tgz` here and delete the old one.
2. Change the `file:vendor/...` paths in `package.json`, under `dependencies` and `overrides`.
3. Run `npm install --package-lock-only` and commit all of it together.

When the registry holds the version, compare its hash with `npm view @wave-av/spoke-chassis@<version> dist.integrity`.
