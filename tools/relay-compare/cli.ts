#!/usr/bin/env node
/**
 * Benchmark one MoQ relay with a synthetic timestamped stream. Run it once per relay with the same
 * options, then compare the two reports. See README.md.
 *
 * Exit codes: 0 usable result, 1 failed or not usable, 2 bad arguments.
 */
import { parseArgs } from 'node:util';
import { WebSocketTransport } from '../moq-client/src/transport.ts';
import { parseRelay, scrub, type RelayAddress } from './src/address.ts';
import { moqRsDriver } from './src/drivers/moq-rs.ts';
import { waveDriver } from './src/drivers/wave.ts';
import { createInProcessRelay, loadRelayClass } from './src/in-process.ts';
import { formatReport, type Report } from './src/report.ts';
import { DEFAULT_OPTIONS, runBenchmark, type RelayDriver, type RunOptions } from './src/run.ts';

const USAGE = `usage: npm run bench:relay-compare -- --relay <address> [options]

  --relay            in-process | ws(s)://host (WAVE) | https://host or moqt://host (via moq-rs)
  --allow-remote     required for any relay that is not on this machine
  --subscribers      viewers to attach (default ${DEFAULT_OPTIONS.subscribers}, at most 1000)
  --duration         measured seconds (default ${DEFAULT_OPTIONS.durationMs / 1000})
  --fps              objects per second (default ${DEFAULT_OPTIONS.fps})
  --group-size       objects per group (default ${DEFAULT_OPTIONS.groupSize})
  --bytes            bytes per object (default ${DEFAULT_OPTIONS.objectBytes})
  --namespace        default: a new one per run
  --track            default: video (WAVE only; moq-pub names its own tracks)
  --scheduler        in-process only: turn on the deadline scheduler, as production does
  --moq-bin-dir      directory holding moq-pub and moq-sub (default: PATH)
  --json             print the report as JSON

Relay tokens are read from RELAY_PUBLISH_TOKEN and RELAY_SUBSCRIBE_TOKEN. Prefer that to a token in the
address: npm prints the whole command line before this tool starts.`;

const flags = {
  relay: { type: 'string' },
  'allow-remote': { type: 'boolean', default: false },
  subscribers: { type: 'string' },
  duration: { type: 'string' },
  fps: { type: 'string' },
  'group-size': { type: 'string' },
  bytes: { type: 'string' },
  namespace: { type: 'string' },
  track: { type: 'string', default: 'video' },
  scheduler: { type: 'boolean', default: false },
  'moq-bin-dir': { type: 'string' },
  json: { type: 'boolean', default: false },
  help: { type: 'boolean', short: 'h', default: false },
} as const;

function whole(name: string, value: string | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined) return fallback;
  const n = /^\d+$/.test(value) ? Number(value) : NaN;
  if (!(n >= min && n <= max)) throw new Error(`--${name} must be a whole number from ${min} to ${max}`);
  return n;
}

function readFlags(argv: string[]) {
  try {
    return parseArgs({ args: argv, options: flags, strict: true }).values;
  } catch (e) {
    // Node's own message repeats the argument, and an address typed without --relay may hold a token.
    if ((e as { code?: string }).code === 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL')
      throw new Error('every value needs its option name, for example --relay <address>');
    throw e;
  }
}

function parse(argv: string[]) {
  const values = readFlags(argv);
  if (values.help) return null;
  if (!values.relay) throw new Error('--relay is required');
  const namespace = values.namespace ?? `relay-compare-${crypto.randomUUID().slice(0, 8)}`;
  // The rule WAVE's relay applies to both names; checking here gives a clearer error than its 400.
  for (const name of [namespace, values.track])
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) throw new Error('--namespace and --track take lower-case letters, digits and hyphens, up to 64');
  const address = parseRelay(values.relay, {
    namespace,
    track: values.track,
    allowRemote: values['allow-remote'],
    publishToken: process.env.RELAY_PUBLISH_TOKEN,
    subscribeToken: process.env.RELAY_SUBSCRIBE_TOKEN,
  });
  if (values.scheduler && address.kind !== 'in-process') throw new Error('--scheduler applies to --relay in-process only');
  const options: RunOptions = {
    ...DEFAULT_OPTIONS,
    subscribers: whole('subscribers', values.subscribers, DEFAULT_OPTIONS.subscribers, 1, 1000),
    durationMs: 1000 * whole('duration', values.duration, DEFAULT_OPTIONS.durationMs / 1000, 1, 3600),
    fps: whole('fps', values.fps, DEFAULT_OPTIONS.fps, 1, 240),
    groupSize: whole('group-size', values['group-size'], DEFAULT_OPTIONS.groupSize, 1, 10000),
    objectBytes: whole('bytes', values.bytes, DEFAULT_OPTIONS.objectBytes, 20, 1048576),
  };
  return { address, options, namespace, track: values.track, scheduler: values.scheduler, binDir: values['moq-bin-dir'], json: values.json };
}

type Parsed = NonNullable<ReturnType<typeof parse>>;

async function makeDriver(p: Parsed): Promise<{ driver: RelayDriver; dispose: () => void }> {
  const { address, namespace, track } = p;
  if (address.kind === 'moq-rs') {
    const { publishUrl, subscribeUrl, secrets } = address;
    return {
      driver: moqRsDriver({ publishUrl, subscribeUrl, secrets, name: namespace, fps: p.options.fps, binDir: p.binDir }),
      dispose: () => {},
    };
  }
  if (address.kind === 'websocket') {
    const connect = (role: 'publish' | 'subscribe') =>
      WebSocketTransport.connect(role === 'publish' ? address.publishUrl : address.subscribeUrl);
    return { driver: waveDriver({ path: 'Node WebSocket client, the network, the WAVE Worker and Durable Object', namespace, track, connect }), dispose: () => {} };
  }
  const relay = createInProcessRelay(await loadRelayClass(), { scheduler: p.scheduler });
  const path = `WAVE's relay class in this process, scheduler ${p.scheduler ? 'on' : 'off'}; no network, no Durable Object`;
  return { driver: waveDriver({ path, namespace, track, connect: relay.connect }), dispose: relay.close };
}

async function main(): Promise<number> {
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`error: ${e instanceof Error ? e.message : String(e)}\n\n${USAGE}\n`);
    return 2;
  }
  if (!parsed) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  const { address, options, json } = parsed;
  // Exiting runs the moq-rs driver's cleanup, which stops any program it started.
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => process.exit(1));

  const startedAt = new Date().toISOString();
  try {
    const { driver, dispose } = await makeDriver(parsed);
    try {
      const summary = await runBenchmark(driver, options, (line) => process.stderr.write(`${line}\n`));
      const report: Report = {
        relay: address.display,
        path: driver.path,
        startedAt,
        machine: `${process.platform} ${process.arch}, Node ${process.version}`,
        options,
        summary,
      };
      process.stdout.write(`${redact(json ? JSON.stringify(report, null, 2) : formatReport(report), address)}\n`);
      return summary.valid ? 0 : 1;
    } finally {
      dispose();
    }
  } catch (e) {
    process.stderr.write(`failed against ${address.display}: ${redact(e instanceof Error ? e.message : String(e), address)}\n`);
    return 1;
  }
}

const redact = (text: string, address: RelayAddress): string => scrub(text, address.secrets);

process.exit(await main());
