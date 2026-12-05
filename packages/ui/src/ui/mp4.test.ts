import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { aacConfig, avc1, mp4a, mux, type Track } from './mp4.js';

interface Box {
  type: string;
  start: number;
  size: number;
  body: Uint8Array;
}

/** The boxes in `bytes`, one level down; CONTAINERS are opened up to their children by find(). */
function boxes(bytes: Uint8Array, from = 0, to = bytes.length): Box[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  const out: Box[] = [];
  for (let at = from; at < to; ) {
    const size = view.getUint32(at);
    assert.ok(size >= 8 && at + size <= to, `a box at ${at} of ${size} bytes runs past its parent`);
    out.push({ type: String.fromCharCode(...bytes.subarray(at + 4, at + 8)), start: at, size, body: bytes.subarray(at + 8, at + size) });
    at += size;
  }
  return out;
}

const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl']);

/** Every box along `path`, e.g. moov/trak/mdia/minf/stbl/stco. */
function find(bytes: Uint8Array, path: string): Box[] {
  let level: Box[] = boxes(bytes);
  const parts = path.split('/');
  for (let i = 0; i < parts.length; i++) {
    const hits = level.filter((b) => b.type === parts[i]);
    if (i === parts.length - 1) return hits;
    level = hits.flatMap((b) => {
      assert.ok(CONTAINERS.has(b.type));
      return boxes(bytes, b.start + 8, b.start + b.size);
    });
  }
  return level;
}

const u32 = (b: Uint8Array, at: number): number => new DataView(b.buffer, b.byteOffset).getUint32(at);

function track(kind: 'video' | 'audio', n: number, size: (i: number) => number, fill: number): Track {
  return {
    kind,
    timescale: kind === 'video' ? 30 : 48000,
    entry: kind === 'video' ? avc1(1080, 1920, new Uint8Array([1, 0x64, 0, 0x28, 0xff])) : mp4a(2, 48000, aacConfig(48000, 2), 192000),
    width: kind === 'video' ? 1080 : 0,
    height: kind === 'video' ? 1920 : 0,
    samples: Array.from({ length: n }, (_, i) => ({ data: new Uint8Array(size(i)).fill(fill + (i % 16)), duration: kind === 'video' ? 1 : 1024, key: kind === 'audio' || i % 60 === 0 })),
  };
}

describe('mux', () => {
  const video = track('video', 90, (i) => 100 + i, 0x10);
  const audio = track('audio', 141, () => 50, 0x80);
  const file = mux([video, audio]);

  it('writes ftyp, moov, then mdat, and nothing past it', () => {
    assert.deepEqual(boxes(file).map((b) => b.type), ['ftyp', 'moov', 'mdat']);
  });

  it('points every sample’s chunk at its own bytes in mdat', () => {
    const [mdat] = find(file, 'mdat');
    const traks = find(file, 'moov/trak');
    assert.equal(traks.length, 2);
    [video, audio].forEach((t, ti) => {
      const stbl = (p: string): Box => {
        const all = find(file, `moov/trak/mdia/minf/stbl/${p}`);
        return all[ti] as Box;
      };
      const stco = stbl('stco').body;
      const stsz = stbl('stsz').body;
      assert.equal(u32(stco, 4), t.samples.length);
      assert.equal(u32(stsz, 8), t.samples.length);
      t.samples.forEach((s, i) => {
        const at = u32(stco, 8 + i * 4);
        assert.equal(u32(stsz, 12 + i * 4), s.data.length);
        assert.ok(at >= (mdat as Box).start + 8 && at + s.data.length <= file.length);
        assert.deepEqual(file.subarray(at, at + s.data.length), s.data);
      });
    });
  });

  it('times the tracks in their own units, and the movie in milliseconds', () => {
    const [mvhd] = find(file, 'moov/mvhd');
    assert.equal(u32((mvhd as Box).body, 12), 1000);
    // The longer track: 141 AAC frames are 3.008s.
    assert.equal(u32((mvhd as Box).body, 16), 3008);
    const mdhd = find(file, 'moov/trak/mdia/mdhd');
    assert.deepEqual(mdhd.map((b) => [u32(b.body, 12), u32(b.body, 16)]), [
      [30, 90],
      [48000, 141 * 1024],
    ]);
    const stts = find(file, 'moov/trak/mdia/minf/stbl/stts');
    assert.deepEqual(stts.map((b) => [u32(b.body, 4), u32(b.body, 8), u32(b.body, 12)]), [
      [1, 90, 1],
      [1, 141, 1024],
    ]);
  });

  it('marks the video’s key frames, and only the video’s', () => {
    const stss = find(file, 'moov/trak/mdia/minf/stbl/stss');
    assert.equal(stss.length, 1);
    assert.deepEqual([u32((stss[0] as Box).body, 4), u32((stss[0] as Box).body, 8), u32((stss[0] as Box).body, 12)], [2, 1, 61]);
  });
});

describe('aacConfig', () => {
  it('writes AAC-LC at the rate and channels given', () => {
    assert.deepEqual([...aacConfig(48000, 2)], [0x11, 0x90]);
    assert.deepEqual([...aacConfig(44100, 1)], [0x12, 0x08]);
    assert.throws(() => aacConfig(12345, 2));
  });
});
