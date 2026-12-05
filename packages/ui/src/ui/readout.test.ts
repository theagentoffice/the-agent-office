import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';
import { engineSpeak, START_MS } from './readout.js';

type Utterance = SpeechSynthesisUtterance & { text: string };

/**
 * An engine like Chromium's: a cancel takes a moment to settle, and a sentence
 * spoken before it has is dropped, reported as interrupted without starting.
 */
function engine(opts: { settleMs?: number; drop?: (u: Utterance, n: number) => 'interrupt' | 'end' | 'silent' | null } = {}) {
  const spoken: Utterance[] = [];
  let settling = 0;
  const synth = {
    get speaking() {
      return settling > 0;
    },
    pending: false,
    speak(u: Utterance) {
      spoken.push(u);
      const drop = opts.drop?.(u, spoken.length) ?? (settling > 0 ? 'interrupt' : null);
      if (drop === 'silent') return;
      setTimeout(() => {
        if (drop === 'interrupt') return u.onerror?.({ error: 'interrupted' } as SpeechSynthesisErrorEvent);
        if (drop === 'end') return u.onend?.({} as SpeechSynthesisEvent);
        u.onstart?.({} as SpeechSynthesisEvent);
        u.onend?.({} as SpeechSynthesisEvent);
      }, 1);
    },
    cancel() {
      settling++;
      setTimeout(() => settling--, opts.settleMs ?? 40);
    },
  };
  const utter = (text: string) => ({ text, rate: 1 }) as Utterance;
  return { synth, spoken, speak: engineSpeak(synth, utter) };
}

/** Moves the mocked clock on a millisecond at a time, so timers set by timers run too. */
const wait = (ms: number): void => {
  for (let i = 0; i < ms; i++) mock.timers.tick(1);
};

const events = () => {
  const log: string[] = [];
  return { log, on: { word: () => {}, done: () => void log.push('done'), failed: (e: string) => void log.push(`failed:${e}`) } };
};

describe('speaking a sentence', () => {
  beforeEach(() => {
    mock.timers.reset();
    mock.timers.enable({ apis: ['setTimeout'] });
  });

  it('waits for a cancel to settle before speaking, so the sentence is not dropped', () => {
    const e = engine();
    e.synth.cancel();
    const { log, on } = events();
    e.speak('Hello.', 1, on);
    // Never in the same turn as the cancel.
    assert.equal(e.spoken.length, 0);
    wait(200);
    assert.equal(e.spoken.length, 1);
    assert.deepEqual(log, ['done']);
  });

  it('says a sentence the engine dropped once more, rather than counting it as said', () => {
    const e = engine({ drop: (_u, n) => (n === 1 ? 'interrupt' : null) });
    const { log, on } = events();
    e.speak('Hello.', 1, on);
    wait(200);
    assert.equal(e.spoken.length, 2);
    assert.deepEqual(log, ['done']);
  });

  it('gives up on a sentence dropped twice instead of moving on with no sound', () => {
    const e = engine({ drop: () => 'interrupt' });
    const { log, on } = events();
    e.speak('Hello.', 1, on);
    wait(200);
    assert.deepEqual(log, ['failed:interrupted']);
  });

  it('takes an end with no start as dropped too', () => {
    const e = engine({ drop: (_u, n) => (n === 1 ? 'end' : null) });
    const { log, on } = events();
    e.speak('Hello.', 1, on);
    wait(200);
    assert.equal(e.spoken.length, 2);
    assert.deepEqual(log, ['done']);
  });

  it('does not stick when the engine says nothing at all', () => {
    const e = engine({ drop: () => 'silent' });
    const { log, on } = events();
    e.speak('Hello.', 1, on);
    wait(START_MS * 3);
    assert.equal(e.spoken.length, 2);
    assert.deepEqual(log, ['failed:no-start']);
  });

  it('hears nothing more from a sentence once it is stopped', () => {
    const e = engine();
    const { log, on } = events();
    const stop = e.speak('Hello.', 1, on);
    wait(1);
    stop();
    wait(200);
    assert.deepEqual(log, []);
  });

  it('speaks the next sentence cleanly after skipping, at the new speed', () => {
    const e = engine();
    const first = events();
    const stop = e.speak('One.', 1, first.on);
    wait(1);
    stop();
    const second = events();
    e.speak('Two.', 1.5, second.on);
    wait(200);
    assert.deepEqual(e.spoken.map((u) => [u.text, u.rate]), [['One.', 1], ['Two.', 1.5]]);
    assert.deepEqual(second.log, ['done']);
  });
});
