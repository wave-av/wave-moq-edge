// With a warm cache, npm ci installs its cached copy and never reports a changed file in vendor/. This test does.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

const root = new URL('../', import.meta.url);
const lock = JSON.parse(readFileSync(new URL('package-lock.json', root), 'utf8'));
const vendored = Object.entries(lock.packages).filter(([path, entry]) =>
  entry.resolved?.startsWith('file:vendor/'));

test('every package in vendor/ has the hash its lockfile names', () => {
  assert.ok(vendored.length > 0);
  for (const [path, entry] of vendored) {
    const file = `vendor/wave-av-${path.split('node_modules/@wave-av/').pop()}-${entry.version}.tgz`;
    assert.equal(entry.resolved, `file:${file}`, path);
    const hash = createHash('sha512').update(readFileSync(new URL(file, root))).digest('base64');
    assert.equal(entry.integrity, `sha512-${hash}`, file);
  }
});

test('vendor/ holds no package file the lockfile does not use', () => {
  const used = vendored.map(([, entry]) => entry.resolved?.replace('file:vendor/', ''));
  assert.deepEqual(readdirSync(new URL('vendor/', root)).filter((name) => name !== 'README.md').sort(), used.sort());
});
