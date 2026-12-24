/** The report a run prints. */
import type { LatencyStats } from '../../moq-client/src/session.ts';
import type { Summary } from './measure.ts';
import type { RunOptions } from './run.ts';

export interface Report {
  relay: string;
  /** Everything between the two clocks. Two reports compare whole paths, not relays alone. */
  path: string;
  startedAt: string;
  machine: string;
  options: RunOptions;
  summary: Summary;
}

const ms = (n: number | null): string => (n === null ? 'none' : `${n.toFixed(2)} ms`);
const spread = (s: LatencyStats): string => `p50 ${ms(s.p50Ms)}, p95 ${ms(s.p95Ms)}, max ${ms(s.maxMs)} (n=${s.count})`;

export function formatReport(r: Report): string {
  const { summary: s, options: o } = r;
  const lines = [
    `relay         ${r.relay}`,
    `path          ${r.path}`,
    `machine       ${r.machine}, ${r.startedAt}`,
    `stream        ${o.fps} objects/s x ${o.objectBytes} bytes, ${o.groupSize} per group, ${o.durationMs / 1000} s measured`,
    `subscribers   ${s.subscribers.joined} of ${s.subscribers.requested} joined, ${s.subscribers.closedEarly.length} closed early`,
    `startup       ${spread(s.startup)}`,
    `first object  ${spread(s.firstObject)}`,
    `delay         ${spread(s.delay)}`,
    `lost          ${s.loss.lost} of ${s.loss.expected} (${s.loss.percent.toFixed(3)}%), worst subscriber ${s.loss.worstSubscriber} of ${s.loss.objectsInWindow}; not received within ${o.drainMs / 1000} s after publishing stopped`,
    `other         ${s.duplicates} duplicate, ${s.outOfOrder} out of order, ${s.foreign} not ours`,
    `publisher     p95 ${ms(s.publisherLagP95Ms)} behind schedule`,
    ...[...s.subscribers.failed, ...s.subscribers.closedEarly].slice(0, 5).map((line) => `  ${line}`),
    s.valid ? 'result        usable' : `result        NOT USABLE: ${s.problems.join('; ')}`,
  ];
  return lines.join('\n');
}
