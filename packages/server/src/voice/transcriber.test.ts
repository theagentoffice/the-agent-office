import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import type { VoiceModel } from '../protocol.js';
import { DownloadCancelled, Transcriber, WHISPER_FILES, type SpeechPipeline } from './transcriber.js';

const FILE_BYTES = 1000;

/** A fake Hub: each file is FILE_BYTES long, sent in two chunks. `hold` keeps the last file's second chunk until it resolves. */
function fakeFetch(opts: { status?: (url: string) => number; hold?: Promise<void> } = {}) {
  const urls: string[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    // As fetch does: a request made after Cancel fails at once, or the held file would wait forever.
    if (init?.signal?.aborted) throw new DOMException('This operation was aborted', 'AbortError');
    const status = opts.status?.(url) ?? 200;
    if (init?.method === 'HEAD') return new Response(null, { status, headers: { 'content-length': String(FILE_BYTES) } });
    urls.push(url);
    if (status !== 200) return new Response('no', { status });
    const last = url.endsWith(WHISPER_FILES.at(-1)!);
    const signal = init?.signal;
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(new Uint8Array(FILE_BYTES / 2).fill(1));
        if (last && opts.hold) {
          await Promise.race([opts.hold, new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted'))))]).catch((err: Error) => controller.error(err));
          if (signal?.aborted) return;
        }
        controller.enqueue(new Uint8Array(FILE_BYTES / 2).fill(2));
        controller.close();
      },
    });
    return new Response(body, { status: 200 });
  }) as typeof fetch;
  return { fn, urls };
}

function modelDir(): string {
  return join(mkdtempSync(join(tmpdir(), 'voice-test-')), 'models', 'whisper-base.en');
}

/** Puts a finished model in place without downloading it. */
function placeModel(dir: string): void {
  for (const file of WHISPER_FILES) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), 'x');
  }
}

describe('downloading the speech model', () => {
  it('fetches every file into a folder beside it, renames it into place, and says how far it got', async () => {
    const dir = modelDir();
    const { fn, urls } = fakeFetch();
    const seen: VoiceModel[] = [];
    const t = new Transcriber({ dir, fetch: fn, onChange: (m) => seen.push(m) });
    assert.equal(t.status().status, 'none');
    await t.download();
    assert.equal(t.status().status, 'ready');
    assert.equal(existsSync(`${dir}.part`), false);
    assert.equal(readFileSync(join(dir, 'onnx/encoder_model_quantized.onnx')).length, FILE_BYTES);
    assert.equal(urls.length, WHISPER_FILES.length);
    assert.ok(urls.every((u) => u.startsWith('https://huggingface.co/Xenova/whisper-base.en/resolve/main/')));
    assert.equal(seen[0]!.status, 'downloading');
    assert.ok(seen.some((m) => m.status === 'downloading' && m.total === FILE_BYTES * WHISPER_FILES.length));
    assert.equal(seen.at(-1)!.status, 'ready');
  });

  it('never shows a half-finished download as a model, and Cancel throws it away', async () => {
    const dir = modelDir();
    let release!: () => void;
    const { fn } = fakeFetch({ hold: new Promise((r) => (release = r)) });
    const t = new Transcriber({ dir, fetch: fn });
    const done = t.download();
    while (t.status().received === 0) await new Promise((r) => setImmediate(r));
    assert.equal(t.status().status, 'downloading');
    assert.ok(t.status().received > 0);
    assert.equal(existsSync(dir), false);
    assert.equal(t.isReady(), false);
    t.cancel();
    await assert.rejects(done, DownloadCancelled);
    release();
    assert.deepEqual(t.status(), { status: 'none', received: 0, total: 0, error: null });
    assert.equal(existsSync(`${dir}.part`), false);
    assert.equal(existsSync(dir), false);
  });

  it('tries the next source when one refuses, and says why when all do', async () => {
    const dir = modelDir();
    const sources = ['https://blocked.example/{model}/{file}', 'https://mirror.example/{model}/{file}'];
    const { fn, urls } = fakeFetch({ status: (u) => (u.includes('blocked') ? 403 : 200) });
    const t = new Transcriber({ dir, fetch: fn, sources });
    await t.download();
    assert.equal(t.isReady(), true);
    assert.ok(urls.some((u) => u.startsWith('https://mirror.example/')));

    const failing = new Transcriber({ dir: modelDir(), fetch: fakeFetch({ status: () => 403 }).fn, sources });
    await assert.rejects(failing.download(), /mirror\.example.*403/);
    assert.match(failing.status().error ?? '', /network may be blocking/);
    assert.equal(failing.status().status, 'none');
  });

  it('joins a download already running', async () => {
    const t = new Transcriber({ dir: modelDir(), fetch: fakeFetch().fn });
    const a = t.download();
    const b = t.download();
    assert.equal(a, b);
    await a;
  });

  it('deletes the model', async () => {
    const dir = modelDir();
    placeModel(dir);
    const t = new Transcriber({ dir });
    assert.equal(t.status().status, 'ready');
    await t.delete();
    assert.equal(existsSync(dir), false);
    assert.equal(t.status().status, 'none');
  });
});

describe('transcribing', () => {
  function fakePipeline() {
    const calls: Float32Array[] = [];
    let disposed = 0;
    const asr = (async (audio: Float32Array) => {
      calls.push(audio);
      return { text: '  [BLANK_AUDIO] rename   foo.ts  ' };
    }) as SpeechPipeline;
    asr.dispose = () => void disposed++;
    return { asr, calls, disposed: () => disposed };
  }

  it('loads the model on first use, once, from its folder', async () => {
    const dir = modelDir();
    placeModel(dir);
    const { asr, calls } = fakePipeline();
    const loads: string[] = [];
    const t = new Transcriber({ dir, load: async (d) => (loads.push(d), asr) });
    assert.equal(t.isLoaded(), false);
    assert.equal(await t.transcribe(new Float32Array(16_000)), 'rename foo.ts');
    await t.transcribe(new Float32Array(16_000));
    assert.deepEqual(loads, [dir]);
    assert.equal(calls.length, 2);
    t.unload();
  });

  it('unloads after a while idle', async () => {
    const dir = modelDir();
    placeModel(dir);
    const fake = fakePipeline();
    const t = new Transcriber({ dir, load: async () => fake.asr, unloadAfterMs: 20 });
    await t.transcribe(new Float32Array(10));
    assert.equal(t.isLoaded(), true);
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(t.isLoaded(), false);
    assert.equal(fake.disposed(), 1);
  });

  it('refuses before the model is downloaded', async () => {
    const t = new Transcriber({ dir: modelDir(), load: async () => fakePipeline().asr });
    await assert.rejects(t.transcribe(new Float32Array(10)), /not downloaded/);
  });
});
