/**
 * Just enough MP4 to hold what WebCodecs encodes: H.264 video and AAC sound,
 * one track each, moov before mdat so it plays as it downloads. Every sample
 * is a chunk of its own, and the samples are interleaved by time.
 *
 * WebCodecs encodes but doesn't package, and the app ships without ffmpeg,
 * so the desktop app's timelapse export (video/src/export/export.ts) and the
 * Preview tab's Record (preview-record.ts) write their files with this.
 */

export interface Sample {
  data: Uint8Array;
  /** In the track's timescale. */
  duration: number;
  /** A sync sample: a key frame. Every audio sample is one. */
  key: boolean;
}

export interface Track {
  kind: 'video' | 'audio';
  /** Units per second for the samples' durations. */
  timescale: number;
  /** The sample entry, from avc1() or mp4a(). */
  entry: Uint8Array;
  /** The picture's size; 0 for sound. */
  width: number;
  height: number;
  samples: Sample[];
}

/** The movie's own timescale: milliseconds. */
const MOVIE_SCALE = 1000;

/** The whole file: ftyp, moov, then mdat with the samples interleaved by time. */
export function mux(tracks: Track[]): Uint8Array {
  const ftyp = box('ftyp', ascii('isom'), u32(0x200), ascii('isom'), ascii('iso2'), ascii('avc1'), ascii('mp41'));
  // Interleaved by when each sample starts, video first at a tie.
  const order = tracks
    .flatMap((track, ti) => {
      let at = 0;
      return track.samples.map((sample, si) => {
        const start = at / track.timescale;
        at += sample.duration;
        return { ti, si, start, sample };
      });
    })
    .sort((a, b) => a.start - b.start || a.ti - b.ti);

  // The offsets don't change the moov's size, so lay it out once with them at zero to find where mdat starts.
  const offsets = tracks.map((t) => new Array<number>(t.samples.length).fill(0));
  const head = ftyp.length + moov(tracks, offsets).length + 8;
  let at = head;
  for (const o of order) {
    (offsets[o.ti] as number[])[o.si] = at;
    at += o.sample.data.length;
  }
  if (at > 0xffffffff) throw new Error('The clip is too big for a 32-bit MP4.');
  const header = new Uint8Array(8);
  new DataView(header.buffer).setUint32(0, at - head + 8);
  header.set(ascii('mdat'), 4);
  return concat([ftyp, moov(tracks, offsets), header, ...order.map((o) => o.sample.data)]);
}

/** The H.264 sample entry, around the avcC the encoder gave as its description. */
export function avc1(width: number, height: number, avcC: Uint8Array): Uint8Array {
  const name = new Uint8Array(32);
  return box(
    'avc1',
    zeros(6),
    u16(1), // data reference index
    zeros(16),
    u16(width),
    u16(height),
    u32(0x00480000), // 72 dpi
    u32(0x00480000),
    zeros(4),
    u16(1), // one frame per sample
    name,
    u16(0x18), // depth
    u16(0xffff),
    box('avcC', avcC),
  );
}

/** The AAC sample entry, around the AudioSpecificConfig the encoder gave as its description. */
export function mp4a(channels: number, sampleRate: number, asc: Uint8Array, bitrate: number): Uint8Array {
  const specific = descriptor(0x05, asc);
  const config = descriptor(0x04, concat([new Uint8Array([0x40, 0x15]), zeros(3), u32(bitrate), u32(bitrate), specific]));
  const es = descriptor(0x03, concat([u16(1), new Uint8Array([0]), config, descriptor(0x06, new Uint8Array([0x02]))]));
  return box('mp4a', zeros(6), u16(1), zeros(8), u16(channels), u16(16), zeros(4), u32(sampleRate * 0x10000), fullBox('esds', 0, 0, es));
}

/** AAC-LC's AudioSpecificConfig, for an encoder that gives no description. */
export function aacConfig(sampleRate: number, channels: number): Uint8Array {
  const rates = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
  const index = rates.indexOf(sampleRate);
  if (index < 0) throw new Error(`AAC has no rate index for ${sampleRate} Hz.`);
  return new Uint8Array([(2 << 3) | (index >> 1), ((index & 1) << 7) | (channels << 3)]);
}

/* ---------- the boxes ---------- */

function moov(tracks: Track[], offsets: number[][]): Uint8Array {
  const length = (t: Track): number => t.samples.reduce((n, s) => n + s.duration, 0) / t.timescale;
  const longest = Math.max(0, ...tracks.map(length));
  const mvhd = fullBox(
    'mvhd',
    0,
    0,
    u32(0),
    u32(0),
    u32(MOVIE_SCALE),
    u32(Math.round(longest * MOVIE_SCALE)),
    u32(0x00010000), // rate 1.0
    u16(0x0100), // volume 1.0
    zeros(10),
    MATRIX,
    zeros(24),
    u32(tracks.length + 1),
  );
  return box('moov', mvhd, ...tracks.map((t, i) => trak(t, i + 1, Math.round(length(t) * MOVIE_SCALE), offsets[i] as number[])));
}

function trak(t: Track, id: number, movieDuration: number, offsets: number[]): Uint8Array {
  const video = t.kind === 'video';
  const tkhd = fullBox(
    'tkhd',
    0,
    3, // enabled, in the movie
    u32(0),
    u32(0),
    u32(id),
    zeros(4),
    u32(movieDuration),
    zeros(8),
    u16(0), // layer
    u16(0), // alternate group
    u16(video ? 0 : 0x0100),
    zeros(2),
    MATRIX,
    u32(t.width * 0x10000),
    u32(t.height * 0x10000),
  );
  const duration = t.samples.reduce((n, s) => n + s.duration, 0);
  const mdhd = fullBox('mdhd', 0, 0, u32(0), u32(0), u32(t.timescale), u32(duration), u16(0x55c4) /* und */, u16(0));
  const hdlr = fullBox('hdlr', 0, 0, u32(0), ascii(video ? 'vide' : 'soun'), zeros(12), ascii(video ? 'VideoHandler\0' : 'SoundHandler\0'));
  const header = video ? fullBox('vmhd', 0, 1, zeros(8)) : fullBox('smhd', 0, 0, zeros(4));
  const dinf = box('dinf', fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1)));
  return box('trak', tkhd, box('mdia', mdhd, hdlr, box('minf', header, dinf, stbl(t, offsets))));
}

function stbl(t: Track, offsets: number[]): Uint8Array {
  // Durations, run-length coded.
  const runs: Array<[number, number]> = [];
  for (const s of t.samples) {
    const last = runs[runs.length - 1];
    if (last && last[1] === s.duration) last[0]++;
    else runs.push([1, s.duration]);
  }
  const stts = fullBox('stts', 0, 0, u32(runs.length), ...runs.flatMap(([n, d]) => [u32(n), u32(d)]));
  const keys = t.samples.flatMap((s, i) => (s.key ? [i + 1] : []));
  const stss = t.kind === 'video' ? [fullBox('stss', 0, 0, u32(keys.length), ...keys.map(u32))] : [];
  const stsc = fullBox('stsc', 0, 0, u32(1), u32(1), u32(1), u32(1));
  const stsz = fullBox('stsz', 0, 0, u32(0), u32(t.samples.length), ...t.samples.map((s) => u32(s.data.length)));
  const stco = fullBox('stco', 0, 0, u32(offsets.length), ...offsets.map(u32));
  return box('stbl', fullBox('stsd', 0, 0, u32(1), t.entry), stts, ...stss, stsc, stsz, stco);
}

/** The identity matrix, as MP4 writes it: 16.16 fixed point, with 2.30 for the last column. */
const MATRIX = concat([u32(0x00010000), u32(0), u32(0), u32(0), u32(0x00010000), u32(0), u32(0), u32(0), u32(0x40000000)]);

/* ---------- bytes ---------- */

export function box(type: string, ...parts: Uint8Array[]): Uint8Array {
  const body = concat(parts);
  const out = new Uint8Array(8 + body.length);
  new DataView(out.buffer).setUint32(0, out.length);
  out.set(ascii(type), 4);
  out.set(body, 8);
  return out;
}

function fullBox(type: string, version: number, flags: number, ...parts: Uint8Array[]): Uint8Array {
  return box(type, new Uint8Array([version, (flags >> 16) & 0xff, (flags >> 8) & 0xff, flags & 0xff]), ...parts);
}

/** An MPEG-4 descriptor: its tag, its length in the four-byte form every reader takes, and its body. */
function descriptor(tag: number, body: Uint8Array): Uint8Array {
  const n = body.length;
  return concat([new Uint8Array([tag, 0x80 | ((n >> 21) & 0x7f), 0x80 | ((n >> 14) & 0x7f), 0x80 | ((n >> 7) & 0x7f), n & 0x7f]), body]);
}

function u16(n: number): Uint8Array {
  const out = new Uint8Array(2);
  new DataView(out.buffer).setUint16(0, n);
  return out;
}

function u32(n: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n >>> 0);
  return out;
}

function ascii(s: string): Uint8Array {
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

function zeros(n: number): Uint8Array {
  return new Uint8Array(n);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
