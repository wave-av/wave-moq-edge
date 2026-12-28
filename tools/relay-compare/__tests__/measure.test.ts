import { describe, expect, it } from 'vitest';
import { RunRecord, type SubscriberRecord } from '../src/measure.ts';
import { decodeProbe, encodeProbe } from '../src/probe.ts';

const RUN = 7;
const INTERVAL = 10;

/** A run that sent `count` objects, one every 10 ms from t=1000, with a group every `groupSize`. */
function sentRun(count: number, groupSize = 5): RunRecord {
  const run = new RunRecord(RUN, INTERVAL);
  for (let i = 0; i < count; i++) run.noteSent(1000 + i * INTERVAL, i % groupSize === 0);
  return run;
}

function deliver(run: RunRecord, s: SubscriberRecord, seqs: number[], delayMs: number): void {
  for (const seq of seqs) {
    const { sentAt } = run.sent[seq];
    s.onPayload(encodeProbe({ runId: RUN, seq, sentAt }, 64), sentAt + delayMs);
  }
}

const range = (from: number, to: number): number[] => Array.from({ length: to - from }, (_, i) => from + i);

describe('probe payload', () => {
  it('round-trips, keeps sub-millisecond stamps and pads to the requested size', () => {
    const bytes = encodeProbe({ runId: 4294967295, seq: 3, sentAt: 1234.5678 }, 500);
    expect(bytes.length).toBe(500);
    expect(decodeProbe(bytes)).toEqual({ runId: 4294967295, seq: 3, sentAt: 1234.5678 });
  });

  it('reads from a view that does not start at byte 0', () => {
    const bytes = encodeProbe({ runId: 1, seq: 2, sentAt: 3 }, 20);
    const framed = new Uint8Array(30);
    framed.set(bytes, 10);
    expect(decodeProbe(framed.subarray(10))).toEqual({ runId: 1, seq: 2, sentAt: 3 });
  });

  it('rejects short and unrelated bytes', () => {
    expect(decodeProbe(new Uint8Array(19))).toBeNull();
    expect(decodeProbe(new Uint8Array(64).fill(9))).toBeNull();
  });
});

describe('delay', () => {
  it('reports nearest-rank p50 and p95 over every subscriber', () => {
    const run = sentRun(20);
    const s = run.addSubscriber('a', 990);
    for (const seq of range(0, 20)) deliver(run, s, [seq], seq + 1); // delays 1..20
    const { delay, valid } = run.summarise(0, 20);
    expect(delay).toMatchObject({ count: 20, p50Ms: 10, p95Ms: 19, maxMs: 20 });
    expect(valid).toBe(true);
  });

  it('ignores objects sent before the window, so a cached replay does not read as delay', () => {
    const run = sentRun(20);
    const s = run.addSubscriber('late', 1100);
    deliver(run, s, range(5, 10), 5000); // cached groups, already old when they arrive
    deliver(run, s, range(10, 20), 3);
    const { delay, loss } = run.summarise(10, 20);
    expect(delay).toMatchObject({ count: 10, maxMs: 3 });
    expect(loss.lost).toBe(0);
  });
});

describe('clock handling', () => {
  it('counts an object that arrives before it was sent, leaves it out, and rejects the run', () => {
    const run = sentRun(10);
    const s = run.addSubscriber('a', 990);
    deliver(run, s, range(0, 9), 4);
    deliver(run, s, [9], -2);
    const out = run.summarise(0, 10);
    expect(out.clockFaults).toBe(1);
    expect(out.delay).toMatchObject({ count: 9, p50Ms: 4 });
    expect(out.loss.lost).toBe(0);
    expect(out.valid).toBe(false);
    expect(out.problems.join()).toMatch(/before they were sent/);
  });

  it('accepts a delay of exactly zero', () => {
    const run = sentRun(5);
    deliver(run, run.addSubscriber('a', 990), range(0, 5), 0);
    expect(run.summarise(0, 5)).toMatchObject({ valid: true, clockFaults: 0, delay: { count: 5, maxMs: 0 } });
  });

  it('rejects a run whose publisher fell behind its own schedule', () => {
    const run = new RunRecord(RUN, INTERVAL);
    for (let i = 0; i < 10; i++) run.noteSent(1000 + i * INTERVAL, i === 0, INTERVAL + 1);
    deliver(run, run.addSubscriber('a', 990), range(0, 10), 1);
    expect(run.summarise(0, 10).problems.join()).toMatch(/this machine was the bottleneck/);
  });
});

describe('lost objects', () => {
  const lossOf = (missing: number[]): number => {
    const run = sentRun(20);
    const s = run.addSubscriber('a', 990);
    deliver(run, s, range(0, 20).filter((n) => !missing.includes(n)), 2);
    return run.summarise(0, 20).loss.lost;
  };

  it('counts gaps in the middle', () => expect(lossOf([3, 11])).toBe(2));
  it('counts objects dropped at the end, which leave no gap', () => expect(lossOf([18, 19])).toBe(2));
  it('counts a whole missing group', () => expect(lossOf(range(5, 10))).toBe(5));

  it('adds up over subscribers and names the worst one', () => {
    const run = sentRun(20);
    deliver(run, run.addSubscriber('a', 990), range(0, 20), 2);
    deliver(run, run.addSubscriber('b', 990), range(0, 15), 2);
    expect(run.summarise(0, 20).loss).toEqual({ objectsInWindow: 20, expected: 40, lost: 5, percent: 12.5, worstSubscriber: 5 });
  });

  it('does not count a duplicate as an extra delivery, or a late arrival as a loss', () => {
    const run = sentRun(5);
    const s = run.addSubscriber('a', 990);
    deliver(run, s, [0, 1, 3, 2, 3, 4], 2);
    expect(run.summarise(0, 5)).toMatchObject({ duplicates: 1, outOfOrder: 1, loss: { lost: 0 }, delay: { count: 5 } });
  });

  it('does not credit payloads from another run, or with a stamp that was never sent', () => {
    const run = sentRun(5);
    const s = run.addSubscriber('a', 990);
    s.onPayload(encodeProbe({ runId: RUN + 1, seq: 0, sentAt: 1000 }, 64), 1001);
    s.onPayload(encodeProbe({ runId: RUN, seq: 0, sentAt: 999 }, 64), 1001);
    s.onPayload(encodeProbe({ runId: RUN, seq: 99, sentAt: 1000 }, 64), 1001);
    s.onPayload(new Uint8Array(3), 1001);
    expect(run.summarise(0, 5)).toMatchObject({ foreign: 4, loss: { lost: 5 }, firstObject: { count: 0 } });
  });
});

describe('startup', () => {
  it('waits for the first object that starts a group, and reports the first object separately', () => {
    const run = sentRun(20);
    const s = run.addSubscriber('a', 1020);
    deliver(run, s, range(3, 20), 1); // 3 and 4 finish a group that cannot be decoded from its middle
    const out = run.summarise(5, 20);
    expect(out.firstObject.p50Ms).toBe(11);
    expect(out.startup.p50Ms).toBe(31);
  });

  it('marks a run unusable when some subscribers never joined, so the rest do not flatter the relay', () => {
    const run = sentRun(5);
    deliver(run, run.addSubscriber('a', 990), range(0, 5), 1);
    run.addSubscriber('b', 990).failure = 'timed out';
    const out = run.summarise(0, 5);
    expect(out.subscribers).toMatchObject({ requested: 2, joined: 1, failed: ['b: timed out'] });
    expect(out.valid).toBe(false);
  });

  it('is unusable with no subscribers or an empty window', () => {
    expect(sentRun(5).summarise(0, 5).problems).toEqual(['no subscriber joined']);
    const run = sentRun(5);
    deliver(run, run.addSubscriber('a', 990), range(0, 5), 1);
    expect(run.summarise(5, 5).valid).toBe(false);
  });
});
