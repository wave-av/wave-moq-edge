/**
 * The synthetic object payload: who sent it, which object it is, and when it left.
 *
 * tools/moq-client has a probe payload already, but it holds only a millisecond wall-clock stamp.
 * This tool also needs a sequence number, because `moq-sub` writes bare media to stdout and drops the
 * MoQ group and object ids, and a run id, so bytes left over from another run are never counted.
 *
 * CLOCK. One process publishes and receives every object, for both relays, so one monotonic clock
 * (`performance.now()`) stamps both ends. There is no offset to correct, and a wall-clock step during
 * a run cannot move a result. It also means the publisher and the subscribers cannot be split across
 * machines: a stamp from another process has a different origin and would be meaningless here.
 */

const MAGIC = 0x57524350; // "WRCP"
export const PROBE_HEADER_BYTES = 20;

export interface Probe {
  runId: number;
  seq: number;
  /** `performance.now()` in the publishing process, in milliseconds. */
  sentAt: number;
}

export function encodeProbe(p: Probe, size: number): Uint8Array {
  const buf = new Uint8Array(Math.max(PROBE_HEADER_BYTES, size));
  const dv = new DataView(buf.buffer);
  dv.setUint32(0, MAGIC);
  dv.setUint32(4, p.runId);
  dv.setUint32(8, p.seq);
  dv.setFloat64(12, p.sentAt);
  return buf;
}

/** Read a probe back, or null when the bytes are not one. */
export function decodeProbe(bytes: Uint8Array): Probe | null {
  if (bytes.length < PROBE_HEADER_BYTES) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0) !== MAGIC) return null;
  return { runId: dv.getUint32(4), seq: dv.getUint32(8), sentAt: dv.getFloat64(12) };
}
