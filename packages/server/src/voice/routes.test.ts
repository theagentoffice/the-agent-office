import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';
import type { ServerEvent } from '../protocol.js';

// config.json is in the state folder, which is read once on import, so these tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-voice-'));
process.env.AGENT_OFFICE_HOME = home;
delete process.env.AGENT_OFFICE_CONFIG;
const { EventBus } = await import('../bus.js');
const { DEFAULT_CONFIG } = await import('../config.js');
const { openDb, Repositories } = await import('../db/index.js');
const { buildServer } = await import('../http/server.js');
const { SESSION_HEADER } = await import('../session.js');
const { Transcriber, WHISPER_FILES } = await import('./transcriber.js');
const { Rewriter } = await import('./rewrite.js');

const file = join(home, 'config.json');
after(() => rmSync(home, { recursive: true, force: true }));
beforeEach(() => writeFileSync(file, '{}'));

describe('the voice routes', () => {
  const token = 'test-token';
  const start = async (opts: { ready?: boolean } = {}) => {
    const cfg = structuredClone(DEFAULT_CONFIG);
    cfg.port = 0;
    const bus = new EventBus();
    const events: ServerEvent[] = [];
    bus.subscribe((e) => events.push(e));
    const dir = join(mkdtempSync(join(tmpdir(), 'voice-model-')), 'whisper-base.en');
    if (opts.ready) {
      for (const f of WHISPER_FILES) {
        mkdirSync(dirname(join(dir, f)), { recursive: true });
        writeFileSync(join(dir, f), 'x');
      }
    }
    const heard: number[] = [];
    const transcriber = new Transcriber({ dir, load: async () => async (audio: Float32Array) => (heard.push(audio.length), { text: 'hello there' }) });
    const asked: string[] = [];
    const rewriter = new Rewriter(async () => ({
      workdir: '',
      chatId: null,
      onActivity: () => undefined,
      close: async () => undefined,
      ask: async (prompt: string) => (asked.push(prompt), 'Hello there.'),
    }));
    const app = await buildServer({
      cfg,
      repos: new Repositories(openDb(':memory:')),
      bus,
      game: {} as never,
      agents: {} as never,
      pollers: [],
      factory: {} as never,
      factoryPoller: {} as never,
      token,
      health: () => ({}) as never,
      transcriber,
      rewriter,
    });
    const call = (method: 'POST' | 'PUT', url: string, body?: unknown) =>
      app.inject({
        method,
        url,
        headers: { [SESSION_HEADER]: token, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
        ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
      });
    const audio = (seconds: number) =>
      app.inject({
        method: 'POST',
        url: '/api/voice/transcribe?clip=c1',
        headers: { [SESSION_HEADER]: token, 'content-type': 'application/octet-stream' },
        payload: Buffer.from(new Float32Array(Math.round(seconds * 16_000)).buffer),
      });
    return { app, cfg, call, audio, events, heard, asked };
  };

  it('saves the switches for the account and tells every tab', async () => {
    const { app, cfg, call, events } = await start();
    try {
      const res = await call('PUT', '/api/settings/voice', { enabled: true });
      assert.equal(res.statusCode, 200, res.body);
      assert.deepEqual(res.json(), { enabled: true, rewrite: false, model: { status: 'none', received: 0, total: 0, error: null } });
      assert.equal(cfg.voice.enabled, true);
      assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).voice, { enabled: true });
      assert.equal(events.find((e) => e.type === 'voice')?.type, 'voice');
      assert.equal((await call('PUT', '/api/settings/voice', { rewrite: 'yes' })).statusCode, 400);
    } finally {
      await app.close();
    }
  });

  it('refuses audio while voice input is off', async () => {
    const { app, audio } = await start({ ready: true });
    try {
      const res = await audio(1);
      assert.equal(res.statusCode, 409);
      assert.match(res.json().error, /Settings → Voice input/);
    } finally {
      await app.close();
    }
  });

  it('transcribes a clip, drops one too short, and cleans it up as a follow-up', async () => {
    const { app, cfg, call, audio, heard, asked } = await start({ ready: true });
    cfg.voice = { enabled: true, rewrite: true };
    try {
      assert.deepEqual((await audio(0.2)).json(), { raw: '' });
      assert.deepEqual(heard, []);
      assert.equal((await call('POST', '/api/voice/warm', { clip: 'c1' })).statusCode, 200);
      const res = await audio(1);
      assert.equal(res.statusCode, 200, res.body);
      assert.deepEqual(res.json(), { raw: 'hello there' });
      assert.deepEqual(heard, [16_000]);
      const cleaned = await call('POST', '/api/voice/rewrite', { clip: 'c1', raw: 'hello there' });
      assert.deepEqual(cleaned.json(), { cleaned: 'Hello there.' });
      assert.match(asked[0]!, /hello there/);
    } finally {
      await app.close();
    }
  });

  it('keeps the raw transcript when the clean-up is off', async () => {
    const { app, cfg, call, asked } = await start({ ready: true });
    cfg.voice = { enabled: true, rewrite: false };
    try {
      assert.deepEqual((await call('POST', '/api/voice/rewrite', { clip: 'c1', raw: 'hi' })).json(), { cleaned: null });
      assert.deepEqual(asked, []);
    } finally {
      await app.close();
    }
  });
});
