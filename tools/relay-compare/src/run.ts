/**
 * One benchmark run, the same for every relay:
 *
 *   publish at a fixed pace -> warm up -> join N subscribers mid-stream -> open the measured window
 *   once they have all joined or timed out -> publish for the duration -> stop -> drain -> score.
 *
 * A driver knows how to reach one relay. It decides nothing about timing or scoring.
 */
import { encodeProbe } from './probe.ts';
import { RunRecord, type SubscriberRecord, type Summary } from './measure.ts';

export interface ProbeObject {
  groupId: number;
  objectId: number;
  payload: Uint8Array;
}

export interface Session {
  /** Resolves with the reason when the relay or client process ends the session. */
  readonly closed: Promise<string>;
  close(): Promise<void>;
}

export interface PublisherSession extends Session {
  publish(o: ProbeObject): void;
}

export interface RelayDriver {
  /** Everything between the two clocks, in words, for the report. */
  readonly path: string;
  openPublisher(): Promise<PublisherSession>;
  /** `onPayload` gets each object's payload and its arrival time on `performance.now()`. */
  openSubscriber(name: string, onPayload: (bytes: Uint8Array, at: number) => void): Promise<Session>;
}

export interface RunOptions {
  subscribers: number;
  fps: number;
  /** Objects per group; the first object of a group stands for a keyframe. */
  groupSize: number;
  objectBytes: number;
  warmupMs: number;
  durationMs: number;
  joinSpacingMs: number;
  joinTimeoutMs: number;
  /** How long to wait for late objects after publishing stops. Anything later counts as lost. */
  drainMs: number;
}

export const DEFAULT_OPTIONS: RunOptions = {
  subscribers: 10,
  fps: 30,
  groupSize: 30,
  objectBytes: 4000,
  warmupMs: 2000,
  durationMs: 10000,
  joinSpacingMs: 50,
  joinTimeoutMs: 10000,
  drainMs: 2000,
};

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Poll until `done()` or the timeout. Returns whether it finished in time. */
async function until(done: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = performance.now() + timeoutMs;
  while (!done()) {
    if (performance.now() >= deadline) return false;
    await sleep(5);
  }
  return true;
}

export async function runBenchmark(driver: RelayDriver, o: RunOptions, log: (line: string) => void = () => {}): Promise<Summary> {
  const intervalMs = 1000 / o.fps;
  const run = new RunRecord(crypto.getRandomValues(new Uint32Array(1))[0], intervalMs);
  const sessions: Session[] = [];
  let stopping = false;
  let publisherGone: string | null = null;

  const publisher = await driver.openPublisher();
  sessions.push(publisher);
  void publisher.closed.then((why) => {
    publisherGone ??= why;
  });
  const checkPublisher = (): void => {
    if (publisherGone !== null) throw new Error(`publisher session ended: ${publisherGone}`);
  };

  const publishLoop = async (): Promise<void> => {
    const start = performance.now();
    for (let i = 0; !stopping && publisherGone === null; i++) {
      // Pace against the start time, not the previous send, so timer error does not add up.
      const due = start + i * intervalMs;
      const wait = due - performance.now();
      if (wait > 0) await sleep(wait);
      if (stopping || publisherGone !== null) return;
      const objectId = i % o.groupSize;
      const sentAt = performance.now();
      const seq = run.noteSent(sentAt, objectId === 0, sentAt - due);
      publisher.publish({
        groupId: Math.floor(i / o.groupSize),
        objectId,
        payload: encodeProbe({ runId: run.runId, seq, sentAt }, o.objectBytes),
      });
      // When running late there was no sleep above; yield so arrivals are still stamped on time.
      if (wait <= 0) await new Promise((r) => setImmediate(r));
    }
  };

  const join = async (index: number): Promise<void> => {
    await sleep(index * o.joinSpacingMs);
    const record: SubscriberRecord = run.addSubscriber(`subscriber ${index + 1}`, performance.now());
    let ended: string | null = null;
    try {
      const session = await driver.openSubscriber(record.name, (bytes, at) => record.onPayload(bytes, at));
      sessions.push(session);
      void session.closed.then((why) => {
        ended = why;
        if (!stopping && record.failure === null) record.closedEarly = why;
      });
      await until(() => record.firstGroupStartAt !== null || ended !== null, o.joinTimeoutMs);
      if (record.firstGroupStartAt === null) record.failure = ended ?? `no group start within ${o.joinTimeoutMs} ms`;
    } catch (e) {
      record.failure = e instanceof Error ? e.message : String(e);
    }
  };

  // A send that throws ends the run the same way a closed session does.
  const publishing = publishLoop().catch((e: unknown) => {
    publisherGone ??= e instanceof Error ? e.message : String(e);
  });
  try {
    log(`publishing ${o.fps} objects/s of ${o.objectBytes} bytes; warming up`);
    await sleep(o.warmupMs);
    checkPublisher();

    log(`joining ${o.subscribers} subscriber(s) mid-stream`);
    await Promise.all(Array.from({ length: o.subscribers }, (_, i) => join(i)));
    checkPublisher();

    const from = run.sent.length;
    log(`measuring for ${o.durationMs} ms`);
    await sleep(o.durationMs);
    checkPublisher();
    const to = run.sent.length;

    stopping = true;
    await publishing;
    checkPublisher();
    await until(() => run.complete(from, to), o.drainMs);
    return run.summarise(from, to);
  } finally {
    stopping = true;
    await publishing;
    await Promise.allSettled(sessions.map((session) => session.close()));
  }
}
