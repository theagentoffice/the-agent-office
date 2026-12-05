/**
 * Record in the Preview tab (issue #693): the current tab, captured several
 * times a second (packages/desktop/src/main.ts, preview:shot), drawn into a
 * canvas, encoded as H.264 by the browser's own VideoEncoder and packaged as
 * an MP4 (mp4.ts) for the user to save.
 */

import { avc1, mux, type Sample } from './mp4.js';

/** How long a recording runs at most, and how often it looks. */
export const RECORD_MAX_MS = 10 * 60 * 1000;
const FRAMES_PER_SECOND = 4;
/** A key frame every ten seconds, so a player can seek. */
const KEY_EVERY = 10 * FRAMES_PER_SECOND;
const BITS_PER_SECOND = 3_000_000;
/** High, then Main, then Baseline, all at level 5.1: what a full Retina page needs. */
const CODECS = ['avc1.640033', 'avc1.4d0033', 'avc1.420033'];
/** The most level 5.1 takes: 4096 pixels a side, and about a 4K frame in all. */
const MAX_SIDE = 4096;
const MAX_PIXELS = 3840 * 2160;

/** The video's size for a page captured at `width`×`height`: the page's own, unless H.264 can't take it, and even, as its encoders want. */
export function videoSize(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, MAX_SIDE / width, MAX_SIDE / height, Math.sqrt(MAX_PIXELS / (width * height)));
  return { width: Math.floor((width * scale) / 2) * 2, height: Math.floor((height * scale) / 2) * 2 };
}

/** Each frame's time on screen in milliseconds, from when each was captured (in µs) to the next, the last until `end`. */
export function frameDurations(times: readonly number[], end: number): number[] {
  return times.map((at, i) => Math.max(1, Math.round(((times[i + 1] ?? end) - at) / 1000)));
}

export const pngBytes = (base64: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

export interface Recording {
  /** Ends it: the MP4, or null when no frame came. Throws when the video could not be made. */
  stop(): Promise<Uint8Array | null>;
}

/** Starts recording what `shot` captures; `ended` is called once it stops on its own, after RECORD_MAX_MS or when the encoder fails. */
export function startRecording(shot: () => Promise<string | null>, ended: () => void): Recording {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d')!;
  const samples: Sample[] = [];
  /** Each sample's capture time, in µs from the start. */
  const times: number[] = [];
  let description: Uint8Array | null = null;
  let encoder: VideoEncoder | null = null;
  let failed: Error | null = null;
  let frames = 0;
  let running = true;
  const started = performance.now();
  const fail = (err: Error) => {
    failed ??= err;
    ended();
  };
  const limit = setTimeout(ended, RECORD_MAX_MS);

  const draw = async (png: string) => {
    const bitmap = await createImageBitmap(new Blob([pngBytes(png)], { type: 'image/png' }));
    try {
      if (!encoder) {
        Object.assign(canvas, videoSize(bitmap.width, bitmap.height));
        const config = await videoConfig(canvas.width, canvas.height);
        encoder = new VideoEncoder({
          output: (chunk, meta) => {
            if (!description && meta?.decoderConfig?.description) description = bytesOf(meta.decoderConfig.description);
            const data = new Uint8Array(chunk.byteLength);
            chunk.copyTo(data);
            samples.push({ data, duration: 0, key: chunk.type === 'key' });
            times.push(chunk.timestamp);
          },
          error: fail,
        });
        encoder.configure(config);
      }
      // A page resized while recording is fitted to the size it started at.
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    } finally {
      bitmap.close();
    }
    const frame = new VideoFrame(canvas, { timestamp: Math.round((performance.now() - started) * 1000) });
    encoder.encode(frame, { keyFrame: frames++ % KEY_EVERY === 0 });
    frame.close();
  };

  const looking = (async () => {
    while (running && !failed) {
      const at = performance.now();
      const png = await shot().catch(() => null);
      if (png && running) await draw(png).catch(fail);
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, 1_000 / FRAMES_PER_SECOND - (performance.now() - at))));
    }
  })();

  return {
    async stop() {
      running = false;
      clearTimeout(limit);
      await looking;
      const end = Math.round((performance.now() - started) * 1000);
      const made = encoder as VideoEncoder | null;
      if (made?.state === 'configured') {
        await made.flush().catch(fail);
        made.close();
      }
      if (failed) throw failed;
      if (!samples.length) return null;
      if (!description) throw new Error('The video encoder gave no avcC.');
      frameDurations(times, end).forEach((duration, i) => (samples[i]!.duration = duration));
      const { width, height } = canvas;
      return mux([{ kind: 'video', timescale: 1000, entry: avc1(width, height, description), width, height, samples }]);
    },
  };
}

async function videoConfig(width: number, height: number): Promise<VideoEncoderConfig> {
  for (const codec of CODECS) {
    const config: VideoEncoderConfig = { codec, width, height, bitrate: BITS_PER_SECOND, framerate: FRAMES_PER_SECOND, latencyMode: 'quality', avc: { format: 'avc' } };
    if ((await VideoEncoder.isConfigSupported(config)).supported) return config;
  }
  throw new Error(`This app can’t record video ${width} by ${height} pixels.`);
}

function bytesOf(src: AllowSharedBufferSource): Uint8Array {
  if (ArrayBuffer.isView(src)) return new Uint8Array(src.buffer, src.byteOffset, src.byteLength).slice();
  return new Uint8Array(src).slice();
}
