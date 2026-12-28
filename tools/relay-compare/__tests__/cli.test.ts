import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const cli = fileURLToPath(new URL('../cli.ts', import.meta.url));

it('does not repeat an address typed without --relay, which may hold a token', () => {
  const r = spawnSync(process.execPath, ['--experimental-transform-types', cli, 'https://relay.example/example-token', '--allow-remote'], {
    encoding: 'utf8',
  });
  expect(r.status).toBe(2);
  expect(r.stderr).toContain('--relay <address>');
  expect(r.stdout + r.stderr).not.toContain('example-token');
});
