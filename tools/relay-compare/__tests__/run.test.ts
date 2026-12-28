import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createInProcessRelay, loadRelayClass } from '../src/in-process.ts';
import { waveDriver } from '../src/drivers/wave.ts';
import { formatReport } from '../src/report.ts';
import { runBenchmark, type ProbeObject, type RelayDriver, type RunOptions } from '../src/run.ts';

const FAST: RunOptions = {
  subscribers: 3,
  fps: 100,
  groupSize: 10,
  objectBytes: 100,
  warmupMs: 60,
  durationMs: 300,
  joinSpacingMs: 5,
  joinTimeoutMs: 1000,
  drainMs: 100,
};

interface FakeRelay extends RelayDriver {
  opened: number;
  closed: number;
}

/** A relay in memory. `forward` decides what each subscriber gets, and may end sessions. */
function fakeRelay(
  forward: (o: ProbeObject, index: number) => boolean,
  hooks: { publisherEnds?: Promise<string>; subscriberEnds?: (index: number) => Promise<string>; refuse?: (index: number) => boolean; lateMs?: number } = {},
): FakeRelay {
  const subscribers: ((bytes: Uint8Array, at: number) => void)[] = [];
  const never = new Promise<string>(() => {});
  const relay: FakeRelay = {
    path: 'memory',
    opened: 0,
    closed: 0,
    openPublisher: async () => {
      relay.opened++;
      return {
        closed: hooks.publisherEnds ?? never,
        close: async () => void relay.closed++,
        publish: (o) =>
          subscribers.forEach((deliver, i) => {
            if (!forward(o, i)) return;
            if (hooks.lateMs) setTimeout(() => deliver(o.payload, performance.now()), hooks.lateMs);
            else deliver(o.payload, performance.now());
          }),
      };
    },
    openSubscriber: async (_name, onPayload) => {
      const index = subscribers.length;
      if (hooks.refuse?.(index)) throw new Error('429 too many subscribers');
      subscribers.push(onPayload);
      relay.opened++;
      return { closed: hooks.subscriberEnds?.(index) ?? never, close: async () => void relay.closed++ };
    },
  };
  return relay;
}

const after = (ms: number, why: string): Promise<string> => new Promise((r) => setTimeout(() => r(why), ms));

afterEach(() => void vi.restoreAllMocks());

describe('runBenchmark', () => {
  it('finds no loss on a relay that forwards everything, and closes every session', async () => {
    const relay = fakeRelay(() => true);
    const out = await runBenchmark(relay, FAST);
    expect(out).toMatchObject({ subscribers: { requested: 3, joined: 3 }, loss: { lost: 0 }, duplicates: 0, foreign: 0, clockFaults: 0 });
    expect(out.loss.objectsInWindow).toBeGreaterThan(10);
    expect(relay.closed).toBe(relay.opened);
    expect(relay.opened).toBe(4);
  });

  it('counts what a lossy relay drops, against the subscriber it dropped it for', async () => {
    // Object 4 of every ten never reaches the second subscriber.
    const { loss } = await runBenchmark(fakeRelay((o, i) => i !== 1 || o.objectId !== 4), FAST);
    expect(loss.objectsInWindow).toBeGreaterThan(10);
    // One in ten, give or take where the window's edges fall within a group.
    expect(loss.lost).toBeGreaterThanOrEqual(Math.floor(loss.objectsInWindow / 10));
    expect(loss.lost).toBeLessThanOrEqual(Math.ceil(loss.objectsInWindow / 10));
    expect(loss.worstSubscriber).toBe(loss.lost);
  });

  it('counts an object later than the cutoff as lost, and prints that cutoff beside the figure', async () => {
    // This relay drops nothing: every object arrives 400 ms after it was sent.
    const run = async (drainMs: number) => {
      const options = { ...FAST, drainMs };
      const summary = await runBenchmark(fakeRelay(() => true, { lateMs: 400 }), options);
      const report = formatReport({ relay: 'fake', path: 'memory', startedAt: '', machine: '', options, summary });
      return { lost: summary.loss.lost, line: report.split('\n').find((l) => l.startsWith('lost')) };
    };
    const short = await run(100);
    expect(short.lost).toBeGreaterThan(0);
    expect(short.line).toContain('not received within 0.1 s after publishing stopped');
    const long = await run(3000);
    expect(long.lost).toBe(0);
    expect(long.line).toContain('not received within 3 s after publishing stopped');
  });

  it('counts what a subscriber missed after its session ended early', async () => {
    const start = performance.now();
    const out = await runBenchmark(
      fakeRelay((_o, i) => i !== 0 || performance.now() - start < 300, { subscriberEnds: (i) => (i === 0 ? after(300, 'relay hung up') : new Promise(() => {})) }),
      { ...FAST, durationMs: 500 },
    );
    expect(out.subscribers.closedEarly).toEqual(['subscriber 1: relay hung up']);
    expect(out.loss.lost).toBeGreaterThan(5);
  });

  it('is not fooled by the wall clock moving during a run', async () => {
    let wall = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => (wall -= 3_600_000));
    const out = await runBenchmark(fakeRelay(() => true), FAST);
    expect(out.clockFaults).toBe(0);
    expect(out.delay.maxMs).toBeLessThan(1000);
  });

  it('reports refused subscribers and does not call the run usable', async () => {
    const out = await runBenchmark(fakeRelay(() => true, { refuse: (i) => i >= 2 }), FAST);
    expect(out.subscribers.joined).toBe(2);
    expect(out.subscribers.failed[0]).toMatch(/429 too many subscribers/);
    expect(out.valid).toBe(false);
  });

  it('times out a subscriber that is attached but gets nothing', async () => {
    const out = await runBenchmark(fakeRelay(() => false), { ...FAST, joinTimeoutMs: 80 });
    expect(out.subscribers.failed).toHaveLength(3);
    expect(out.subscribers.failed[0]).toMatch(/no group start within 80 ms/);
    expect(out.problems).toContain('no subscriber joined');
  });

  it('fails, rather than reporting loss, when the publisher is disconnected', async () => {
    const relay = fakeRelay(() => true, { publisherEnds: after(150, 'token expired') });
    await expect(runBenchmark(relay, FAST)).rejects.toThrow('publisher session ended: token expired');
    expect(relay.closed).toBe(relay.opened);
  });

  it('fails cleanly when sending throws', async () => {
    let sent = 0;
    const relay = fakeRelay(() => {
      if (++sent > 30) throw new Error('socket is not open');
      return true;
    });
    await expect(runBenchmark(relay, FAST)).rejects.toThrow('socket is not open');
    expect(relay.closed).toBe(relay.opened);
  });
});

describe("against WAVE's own relay class, in this process", () => {
  it.each([false, true])('delivers every object with the scheduler set to %s', async (scheduler) => {
    const relay = createInProcessRelay(await loadRelayClass(), { scheduler });
    const driver = waveDriver({ path: 'in-process', namespace: 'test', track: 'video', connect: relay.connect });
    try {
      const out = await runBenchmark(driver, { ...FAST, drainMs: 500 });
      expect(out).toMatchObject({ subscribers: { joined: 3, closedEarly: [] }, loss: { lost: 0 }, foreign: 0, clockFaults: 0 });
      // The scheduler holds objects back on purpose; without it they pass straight through.
      if (scheduler) expect(out.delay.p50Ms).toBeGreaterThan(5);
    } finally {
      relay.close();
    }
  });
});

describe('the README', () => {
  const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');

  it("runs the local Worker with production's scheduler setting", () => {
    // Only up to the next table: staging sets the same name further down.
    const production = /^\[env\.production\.vars\]$([^]*?)^\[/m.exec(read('../../../wrangler.toml'))?.[1] ?? '';
    const value = /^MOQ_DEADLINE_SCHEDULER_ENABLED = "(.*?)"/m.exec(production)?.[1];
    const commands = read('../README.md').match(/^npx wrangler dev.*$/gm);
    expect(value).toBeDefined();
    expect(commands).toHaveLength(1);
    expect(/ --var MOQ_DEADLINE_SCHEDULER_ENABLED:(\S*)/.exec(commands?.[0] ?? '')?.[1]).toBe(value);
  });
});
