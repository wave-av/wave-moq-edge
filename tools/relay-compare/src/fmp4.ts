/**
 * Just enough fragmented MP4 to carry probe payloads through `moq-pub` and back out of `moq-sub`.
 *
 * Cloudflare documents those two moq-rs programs as its client, and they carry fMP4 only. `moq-pub`
 * turns each moof+mdat pair into one MoQ object and starts a new group on a video keyframe, so one
 * probe per fragment gives the same objects and groups the WAVE driver sends. The samples are not
 * decodable video; nothing in the path decodes them.
 */

const TIMESCALE = 90000;
const TRACK_ID = 1;
const SYNC_SAMPLE = 0x02000000; // depends on no other sample
const NON_SYNC_SAMPLE = 0x01010000; // depends on others, not a sync sample

const u8 = (...n: number[]): Buffer => Buffer.from(n);
const u16 = (n: number): Buffer => {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(n);
  return b;
};
const u32 = (n: number): Buffer => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};
const u64 = (n: number): Buffer => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt(n));
  return b;
};
const zeros = (n: number): Buffer => Buffer.alloc(n);

function box(type: string, ...parts: Uint8Array[]): Buffer {
  const body = Buffer.concat(parts);
  return Buffer.concat([u32(body.length + 8), Buffer.from(type, 'latin1'), body]);
}
const fullBox = (type: string, version: number, flags: number, ...parts: Uint8Array[]): Buffer =>
  box(type, u32(version * 0x1000000 + flags), ...parts);

const MATRIX = Buffer.concat([0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000].map(u32));
const WIDTH = 64;
const HEIGHT = 64;

/** `ftyp` and `moov` for one H.264 video track. */
export function initSegment(): Buffer {
  const sps = u8(0x67, 0x42, 0xc0, 0x0a, 0xd9, 0x04, 0x26, 0x40);
  const pps = u8(0x68, 0xce, 0x3c, 0x80);
  const avcC = box('avcC', u8(1, 0x42, 0xc0, 0x0a, 0xff, 0xe1), u16(sps.length), sps, u8(1), u16(pps.length), pps);
  const avc1 = box(
    'avc1',
    zeros(6), u16(1), zeros(16), u16(WIDTH), u16(HEIGHT),
    u32(0x480000), u32(0x480000), zeros(4), u16(1), zeros(32), u16(24), u16(0xffff),
    avcC,
  );
  const stbl = box(
    'stbl',
    fullBox('stsd', 0, 0, u32(1), avc1),
    fullBox('stts', 0, 0, u32(0)),
    fullBox('stsc', 0, 0, u32(0)),
    fullBox('stsz', 0, 0, u32(0), u32(0)),
    fullBox('stco', 0, 0, u32(0)),
  );
  const minf = box(
    'minf',
    fullBox('vmhd', 0, 1, zeros(8)),
    box('dinf', fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1))),
    stbl,
  );
  const mdia = box(
    'mdia',
    fullBox('mdhd', 0, 0, zeros(8), u32(TIMESCALE), u32(0), u16(0x55c4), zeros(2)),
    fullBox('hdlr', 0, 0, zeros(4), Buffer.from('vide'), zeros(12), Buffer.from('probe\0')),
    minf,
  );
  const tkhd = fullBox(
    'tkhd', 0, 3,
    zeros(8), u32(TRACK_ID), zeros(4), u32(0), zeros(8), zeros(8), MATRIX, u32(WIDTH * 0x10000), u32(HEIGHT * 0x10000),
  );
  const mvhd = fullBox(
    'mvhd', 0, 0,
    zeros(8), u32(TIMESCALE), u32(0), u32(0x10000), u16(0x100), zeros(10), MATRIX, zeros(24), u32(TRACK_ID + 1),
  );
  const mvex = box('mvex', fullBox('trex', 0, 0, u32(TRACK_ID), u32(1), u32(0), u32(0), u32(0)));
  return Buffer.concat([
    box('ftyp', Buffer.from('iso6'), u32(0x200), Buffer.from('iso6mp41')),
    box('moov', mvhd, box('trak', tkhd, mdia), mvex),
  ]);
}

/** One moof+mdat pair whose single sample is `payload`. */
export function fragment(seq: number, fps: number, keyframe: boolean, payload: Uint8Array): Buffer {
  const duration = Math.round(TIMESCALE / fps);
  const moof = (dataOffset: number): Buffer =>
    box(
      'moof',
      fullBox('mfhd', 0, 0, u32(seq + 1)),
      box(
        'traf',
        fullBox('tfhd', 0, 0x020000, u32(TRACK_ID)),
        fullBox('tfdt', 1, 0, u64(seq * duration)),
        // data offset, then one sample: duration, size, flags
        fullBox('trun', 0, 0x000701, u32(1), u32(dataOffset), u32(duration), u32(payload.length), u32(keyframe ? SYNC_SAMPLE : NON_SYNC_SAMPLE)),
      ),
    );
  const size = moof(0).length;
  return Buffer.concat([moof(size + 8), box('mdat', payload)]);
}

const MAX_BOX_BYTES = 16 * 1024 * 1024;

/** Pulls `mdat` bodies out of an fMP4 byte stream that arrives in arbitrary pieces. */
export class MdatReader {
  private chunks: Buffer[] = [];
  private buffered = 0;
  private needed = 8;
  private readonly onMdat: (body: Uint8Array) => void;

  constructor(onMdat: (body: Uint8Array) => void) {
    this.onMdat = onMdat;
  }

  push(chunk: Buffer): void {
    this.chunks.push(chunk);
    this.buffered += chunk.length;
    if (this.buffered < this.needed) return;

    let data = Buffer.concat(this.chunks);
    for (;;) {
      this.needed = 8;
      if (data.length < 8) break;
      const size = data.readUInt32BE(0);
      // Sizes 0 and 1 mean "to end of file" and "64-bit size"; this tool never sends either.
      if (size < 8 || size > MAX_BOX_BYTES) throw new Error(`unexpected MP4 box size ${size}`);
      this.needed = size;
      if (data.length < size) break;
      if (data.toString('latin1', 4, 8) === 'mdat') this.onMdat(data.subarray(8, size));
      data = data.subarray(size);
    }
    this.chunks = [data];
    this.buffered = data.length;
  }
}
