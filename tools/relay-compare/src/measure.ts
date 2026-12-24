/**
 * The accounting. Every time is passed in, so nothing here reads a clock or touches a socket, and both
 * relays are scored by the same code.
 *
 * Loss is counted against the list of objects that were really sent. Counting gaps between received
 * ids instead would miss a relay that drops the last objects, or a whole group.
 */
import { percentiles, type LatencyStats } from '../../moq-client/src/session.ts';
import { decodeProbe } from './probe.ts';

interface SentObject {
  sentAt: number;
  groupStart: boolean;
  /** How long after its scheduled time the publisher really sent it. */
  lagMs: number;
}

export interface Summary {
  /** False when the numbers below should not be compared with anything. `problems` says why. */
  valid: boolean;
  problems: string[];
  subscribers: { requested: number; joined: number; failed: string[]; closedEarly: string[] };
  /** Join request to the first object that starts a group: the earliest a player could show a picture. */
  startup: LatencyStats;
  /** Join request to the first object of any kind. */
  firstObject: LatencyStats;
  /** Publisher send to subscriber receive, over every subscriber, inside the measured window only. */
  delay: LatencyStats;
  loss: { objectsInWindow: number; expected: number; lost: number; percent: number; worstSubscriber: number };
  duplicates: number;
  outOfOrder: number;
  /** Payloads that are not from this run, or whose stamp does not match what was sent. */
  foreign: number;
  /** Objects that seem to arrive before they were sent. Always a measurement fault. */
  clockFaults: number;
  publisherLagP95Ms: number | null;
}

export class SubscriberRecord {
  firstObjectAt: number | null = null;
  firstGroupStartAt: number | null = null;
  failure: string | null = null;
  closedEarly: string | null = null;
  duplicates = 0;
  outOfOrder = 0;
  foreign = 0;
  readonly arrivals = new Map<number, number>();
  private highestSeq = -1;

  constructor(
    readonly name: string,
    readonly joinedAt: number,
    private readonly run: RunRecord,
  ) {}

  onPayload(bytes: Uint8Array, at: number): void {
    const probe = decodeProbe(bytes);
    const sent = probe && probe.runId === this.run.runId ? this.run.sent[probe.seq] : undefined;
    if (!probe || !sent || sent.sentAt !== probe.sentAt) {
      this.foreign++;
      return;
    }
    this.firstObjectAt ??= at;
    if (sent.groupStart) this.firstGroupStartAt ??= at;
    if (this.arrivals.has(probe.seq)) {
      this.duplicates++;
      return;
    }
    if (probe.seq < this.highestSeq) this.outOfOrder++;
    this.highestSeq = Math.max(this.highestSeq, probe.seq);
    this.arrivals.set(probe.seq, at);
  }
}

export class RunRecord {
  readonly sent: SentObject[] = [];
  readonly subscribers: SubscriberRecord[] = [];

  constructor(
    readonly runId: number,
    /** Gap between two objects; a publisher that lags by more than this did not keep its own pace. */
    private readonly intervalMs: number,
  ) {}

  /** Record the next object. Call it before handing the object to the relay. Returns its sequence number. */
  noteSent(sentAt: number, groupStart: boolean, lagMs = 0): number {
    this.sent.push({ sentAt, groupStart, lagMs });
    return this.sent.length - 1;
  }

  addSubscriber(name: string, joinedAt: number): SubscriberRecord {
    const s = new SubscriberRecord(name, joinedAt, this);
    this.subscribers.push(s);
    return s;
  }

  /** True once every joined subscriber holds every object in [from, to). */
  complete(from: number, to: number): boolean {
    return this.joined().every((s) => {
      for (let seq = from; seq < to; seq++) if (!s.arrivals.has(seq)) return false;
      return true;
    });
  }

  /**
   * Score the objects sent in [from, to). Objects sent before `from` are the warm-up and any cached
   * groups a relay replays to a late joiner; their age is not delivery delay, so they are left out.
   */
  summarise(from: number, to: number): Summary {
    const joined = this.joined();
    const delays: number[] = [];
    let clockFaults = 0;
    let lost = 0;
    let worstSubscriber = 0;
    for (const s of joined) {
      let mine = 0;
      for (let seq = from; seq < to; seq++) {
        const at = s.arrivals.get(seq);
        if (at === undefined) {
          mine++;
          continue;
        }
        const delay = at - this.sent[seq].sentAt;
        // Never clamp to zero: a negative delay means the clock is wrong, and a clamp would hide that.
        if (delay < 0) clockFaults++;
        else delays.push(delay);
      }
      lost += mine;
      worstSubscriber = Math.max(worstSubscriber, mine);
    }

    const total = (pick: (s: SubscriberRecord) => number): number => this.subscribers.reduce((n, s) => n + pick(s), 0);
    const since = (pick: (s: SubscriberRecord) => number | null): LatencyStats =>
      percentiles(joined.flatMap((s) => (pick(s) === null ? [] : [(pick(s) as number) - s.joinedAt])));
    const failed = this.subscribers.filter((s) => s.failure !== null);
    const expected = (to - from) * joined.length;
    const lagP95 = percentiles(this.sent.slice(from, to).map((o) => o.lagMs)).p95Ms;

    const problems: string[] = [];
    if (to <= from) problems.push('no objects were sent in the measured window');
    if (joined.length === 0) problems.push('no subscriber joined');
    else if (failed.length > 0)
      problems.push(`${failed.length} of ${this.subscribers.length} subscribers never joined; the figures cover only those that did`);
    if (clockFaults > 0) problems.push(`${clockFaults} objects arrived before they were sent, so the clock is not usable`);
    if (lagP95 !== null && lagP95 > this.intervalMs)
      problems.push(`the publisher ran ${lagP95.toFixed(1)} ms late at p95, more than one object interval, so this machine was the bottleneck`);

    return {
      valid: problems.length === 0,
      problems,
      subscribers: {
        requested: this.subscribers.length,
        joined: joined.length,
        failed: failed.map((s) => `${s.name}: ${s.failure}`),
        closedEarly: joined.filter((s) => s.closedEarly !== null).map((s) => `${s.name}: ${s.closedEarly}`),
      },
      startup: since((s) => s.firstGroupStartAt),
      firstObject: since((s) => s.firstObjectAt),
      delay: percentiles(delays),
      loss: {
        objectsInWindow: to - from,
        expected,
        lost,
        percent: expected === 0 ? 0 : (100 * lost) / expected,
        worstSubscriber,
      },
      duplicates: total((s) => s.duplicates),
      outOfOrder: total((s) => s.outOfOrder),
      foreign: total((s) => s.foreign),
      clockFaults,
      publisherLagP95Ms: lagP95,
    };
  }

  private joined(): SubscriberRecord[] {
    return this.subscribers.filter((s) => s.failure === null);
  }
}
