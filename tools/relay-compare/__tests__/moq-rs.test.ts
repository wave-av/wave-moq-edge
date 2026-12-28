import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { moqRsDriver } from '../src/drivers/moq-rs.ts';
import { MdatReader, fragment, initSegment } from '../src/fmp4.ts';
import { runBenchmark, type RunOptions } from '../src/run.ts';

describe('MdatReader', () => {
  const bodies = [Buffer.from('first'), Buffer.alloc(3000, 7), Buffer.from('')];
  const stream = Buffer.concat([initSegment(), ...bodies.map((b, i) => fragment(i, 30, i === 0, b))]);

  it.each([1, 7, 1000, 1_000_000])('finds every payload when the stream arrives %i bytes at a time', (step) => {
    const seen: Buffer[] = [];
    const reader = new MdatReader((b) => seen.push(Buffer.from(b)));
    for (let i = 0; i < stream.length; i += step) reader.push(stream.subarray(i, i + step));
    expect(seen).toEqual(bodies);
  });

  it('stops on a box size that cannot be right, instead of buffering for ever', () => {
    const reader = new MdatReader(() => {});
    expect(() => reader.push(Buffer.from('plain text, not MP4'))).toThrow(/unexpected MP4 box size/);
    expect(() => new MdatReader(() => {}).push(Buffer.alloc(8))).toThrow(/box size 0/);
  });
});

/**
 * Stand-ins for the two moq-rs programs. They pass bytes through a file, so this covers the driver's
 * process handling and fMP4 plumbing. It says nothing about moq-rs itself or any relay.
 */
const PUB = `#!/usr/bin/env node
const fs = require('fs'), path = require('path');
const args = process.argv.slice(2);
fs.writeFileSync(path.join(__dirname, 'env.json'), JSON.stringify(Object.keys(process.env)));
process.stdin.on('data', (d) => fs.appendFileSync(path.join(__dirname, args[1]), d));
`;
const SUB = `#!/usr/bin/env node
const fs = require('fs'), path = require('path');
const args = process.argv.slice(2);
if (args[2].endsWith('/bad-token')) { console.error('refused ' + args[2]); process.exit(3); }
const file = path.join(__dirname, args[1]);
let at = 0;
setInterval(() => {
  const all = fs.readFileSync(file);
  if (all.length > at) process.stdout.write(all.subarray(at));
  at = all.length;
}, 3);
`;

describe('moqRsDriver', () => {
  let dir: string;
  const options: RunOptions = {
    subscribers: 2, fps: 50, groupSize: 10, objectBytes: 200,
    warmupMs: 300, durationMs: 400, joinSpacingMs: 5, joinTimeoutMs: 5000, drainMs: 1000,
  };
  const driver = (over: Partial<Parameters<typeof moqRsDriver>[0]> = {}) =>
    moqRsDriver({ publishUrl: 'https://relay.example/t', subscribeUrl: 'https://relay.example/t', name: 'n', fps: 50, secrets: [], binDir: dir, ...over });

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'relay-compare-'));
    writeFileSync(join(dir, 'moq-pub'), PUB, { mode: 0o755 });
    writeFileSync(join(dir, 'moq-sub'), SUB, { mode: 0o755 });
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('carries probes through both programs and gives them no token variables', async () => {
    process.env.RELAY_PUBLISH_TOKEN = 'example-value';
    try {
      const out = await runBenchmark(driver({ name: 'ok' }), options);
      expect(out).toMatchObject({ subscribers: { joined: 2, closedEarly: [] }, loss: { lost: 0 }, foreign: 0, clockFaults: 0 });
      expect(JSON.parse(readFileSync(join(dir, 'env.json'), 'utf8'))).not.toContain('RELAY_PUBLISH_TOKEN');
    } finally {
      delete process.env.RELAY_PUBLISH_TOKEN;
    }
  }, 15000);

  it('reports why moq-sub exited, without the token', async () => {
    const out = await runBenchmark(driver({ name: 'refused', subscribeUrl: 'https://relay.example/bad-token', secrets: ['bad-token'] }), options);
    expect(out.subscribers.failed[0]).toMatch(/exited \(code 3\): refused https:\/\/relay\.example\/<redacted>/);
  }, 15000);

  it('says how to fix a missing program', async () => {
    await expect(driver({ binDir: join(dir, 'nowhere') }).openPublisher()).rejects.toThrow(/moq-pub not found; see .*README/);
  });
});
