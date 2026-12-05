import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Clips, insertDictation, mayHold, phaseText, swapDictation, type ClipDeps, type Recording, type VoicePhase } from './voice-logic.js';

/** Clips with a hand-wound clock and timers, and a log of what it did. */
function harness(opts: { rewrite?: boolean; transcript?: string; cleaned?: string | null; micFails?: Error; transcribeFails?: Error } = {}) {
  let now = 0;
  const timers = new Map<number, { run: () => void; at: number }>();
  let nextTimer = 1;
  const log: string[] = [];
  const phases: VoicePhase[] = [];
  const recordings: Array<Recording & { aborted: boolean; stopped: boolean }> = [];
  let ids = 0;
  const deps: ClipDeps = {
    now: () => now,
    record: () => {
      const rec = {
        aborted: false,
        stopped: false,
        start: () => (opts.micFails ? Promise.reject(opts.micFails) : Promise.resolve()),
        stop: async () => {
          rec.stopped = true;
          return new Float32Array(16_000);
        },
        abort: () => void (rec.aborted = true),
      };
      recordings.push(rec);
      return rec;
    },
    newId: () => `clip${++ids}`,
    rewriteOn: () => opts.rewrite ?? true,
    warm: (clip) => void log.push(`warm ${clip}`),
    cancel: (clip) => void log.push(`cancel ${clip}`),
    transcribe: async (clip) => {
      log.push(`transcribe ${clip}`);
      if (opts.transcribeFails) throw opts.transcribeFails;
      return opts.transcript ?? 'um rename foo';
    },
    rewrite: async (clip, raw) => {
      log.push(`rewrite ${clip} ${raw}`);
      return opts.cleaned === undefined ? 'Rename foo.' : opts.cleaned;
    },
    setTimer: (run, ms) => {
      const id = nextTimer++;
      timers.set(id, { run, at: now + ms });
      return id;
    },
    clearTimer: (id) => void timers.delete(id as number),
    phase: (p) => void phases.push(p),
    raw: (clip, raw) => void log.push(`raw ${clip} ${raw}`),
    cleaned: (clip, cleaned) => void log.push(`cleaned ${clip} ${cleaned}`),
    failed: (err) => void log.push(`failed ${err.message}`),
  };
  const advance = (ms: number) => {
    now += ms;
    for (const [id, t] of [...timers]) {
      if (t.at <= now) {
        timers.delete(id);
        t.run();
      }
    }
  };
  const settle = () => new Promise((r) => setTimeout(r, 0));
  return { clips: new Clips(deps), log, phases, recordings, advance, settle, timers };
}

describe('a voice clip', () => {
  it('warms the clean-up on key-down, then transcribes, puts the raw text in, and swaps in the cleaned version', async () => {
    const h = harness();
    h.clips.begin('hold');
    assert.equal(h.clips.phase, 'listening');
    assert.deepEqual(h.log, ['warm clip1']);
    h.advance(2000);
    await h.clips.finish();
    assert.deepEqual(h.log, ['warm clip1', 'transcribe clip1', 'raw clip1 um rename foo', 'rewrite clip1 um rename foo', 'cleaned clip1 Rename foo.']);
    assert.deepEqual(h.phases, ['listening', 'transcribing', 'cleaning', 'idle']);
  });

  it('drops a held clip under half a second as an accident, and closes its session', async () => {
    const h = harness();
    h.clips.begin('hold');
    h.advance(300);
    await h.clips.finish();
    assert.deepEqual(h.log, ['warm clip1', 'cancel clip1']);
    assert.equal(h.recordings[0]!.aborted, true);
    assert.equal(h.clips.phase, 'idle');
  });

  it('keeps a short clicked clip, since a click is no accident', async () => {
    const h = harness();
    h.clips.begin('click');
    h.advance(300);
    await h.clips.finish();
    assert.ok(h.log.includes('transcribe clip1'));
  });

  it('stops by itself at two minutes', async () => {
    const h = harness();
    h.clips.begin('click');
    h.advance(119_000);
    assert.equal(h.clips.phase, 'listening');
    h.advance(1_000);
    await h.settle();
    assert.equal(h.recordings[0]!.stopped, true);
    assert.ok(h.log.includes('transcribe clip1'));
  });

  it('is thrown away when another key is pressed with the dictation key', async () => {
    const h = harness();
    h.clips.begin('hold');
    h.advance(2000);
    h.clips.abort();
    assert.equal(h.clips.phase, 'idle');
    assert.deepEqual(h.log, ['warm clip1', 'cancel clip1']);
    await h.clips.finish();
    assert.ok(!h.log.includes('transcribe clip1'));
    assert.equal(h.timers.size, 0);
  });

  it('keeps the raw transcript, silently, when the clean-up gives nothing back', async () => {
    const h = harness({ cleaned: null });
    h.clips.begin('click');
    await h.clips.finish();
    assert.ok(h.log.includes('raw clip1 um rename foo'));
    assert.ok(!h.log.some((l) => l.startsWith('cleaned') || l.startsWith('failed')));
    assert.equal(h.clips.phase, 'idle');
  });

  it('skips the clean-up when it is off, and warms nothing', async () => {
    const h = harness({ rewrite: false });
    h.clips.begin('hold');
    h.advance(1000);
    await h.clips.finish();
    assert.deepEqual(h.log, ['transcribe clip1', 'raw clip1 um rename foo']);
  });

  it('puts nothing in when nothing was said', async () => {
    const h = harness({ transcript: '' });
    h.clips.begin('click');
    await h.clips.finish();
    assert.ok(!h.log.some((l) => l.startsWith('raw')));
    assert.equal(h.clips.phase, 'idle');
  });

  it('says so once when the mic will not open', async () => {
    const denied = Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });
    const h = harness({ micFails: denied });
    h.clips.begin('hold');
    await h.settle();
    assert.equal(h.clips.phase, 'idle');
    assert.deepEqual(h.log, ['warm clip1', 'cancel clip1', 'failed Permission denied']);
  });

  it('says so when the transcription fails, and closes the session', async () => {
    const h = harness({ transcribeFails: new Error('The speech model is not downloaded.') });
    h.clips.begin('click');
    await h.clips.finish();
    assert.deepEqual(h.log, ['warm clip1', 'transcribe clip1', 'cancel clip1', 'failed The speech model is not downloaded.']);
  });

  it('takes one clip at a time', () => {
    const h = harness();
    h.clips.begin('hold');
    h.clips.begin('click');
    assert.equal(h.recordings.length, 1);
    assert.equal(h.clips.how, 'hold');
  });
});

describe('dictated text', () => {
  it('goes in at the cursor with spaces where it would run into a word', () => {
    const r = insertDictation('fix thebug', 4, 4, 'the login');
    assert.equal(r.value, 'fix the login thebug');
    assert.equal(r.value.slice(r.dictated.start, r.dictated.end), 'the login');
    assert.equal(r.caret, r.dictated.end + 1);
    assert.equal(insertDictation('', 0, 0, 'hello').value, 'hello');
    assert.equal(insertDictation('a ', 2, 2, 'b').value, 'a b');
  });

  it('replaces the selection', () => {
    assert.equal(insertDictation('fix XXX now', 4, 7, 'the bug').value, 'fix the bug now');
  });

  it('swaps only the dictated part for the cleaned version, and back with Show original', () => {
    const typed = insertDictation('Ask: ', 5, 5, 'um so rename foo');
    const value = typed.value + ' Thanks';
    const cleaned = swapDictation(value, { ...typed.dictated, cleaned: 'Rename foo.' }, 'cleaned');
    assert.ok(cleaned);
    assert.equal(cleaned.value, 'Ask: Rename foo. Thanks');
    const original = swapDictation(cleaned.value, cleaned.dictated, 'raw');
    assert.equal(original?.value, 'Ask: um so rename foo Thanks');
    assert.equal(original?.dictated.showing, 'raw');
  });

  it('never swaps over an edit', () => {
    const typed = insertDictation('', 0, 0, 'um rename foo');
    assert.equal(swapDictation('um rename bar', { ...typed.dictated, cleaned: 'Rename foo.' }, 'cleaned'), null);
    assert.equal(swapDictation(typed.value, typed.dictated, 'cleaned'), null);
  });

  it('holds in the box, or within reach when nothing else wants the key', () => {
    const at = { inBox: false, within: true, dialog: false, otherField: false };
    assert.equal(mayHold({ ...at, inBox: true, within: false }), true);
    assert.equal(mayHold(at), true);
    assert.equal(mayHold({ ...at, within: false }), false);
    assert.equal(mayHold({ ...at, dialog: true }), false);
    assert.equal(mayHold({ ...at, otherField: true }), false);
  });

  it('says what the clip is doing', () => {
    assert.equal(phaseText('listening', 'hold'), 'Listening… let go to stop.');
    assert.equal(phaseText('listening', 'click'), 'Listening… click the mic to stop.');
    assert.equal(phaseText('transcribing', null), 'Transcribing…');
    assert.equal(phaseText('cleaning', null), 'Cleaning up…');
  });
});
