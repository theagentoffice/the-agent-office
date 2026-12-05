import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_CONFIG } from '../config.js';
import { CLAUDE_MODEL_MENU, type ModelMenu, type RunnerMode } from '../protocol.js';
import { BaseRunner, type RunnerOptions } from '../agents/runner.js';
import { openSession } from '../agents/one-shot.js';
import { cheapSetup, openRewriteSession, rewritePrompt, Rewriter } from './rewrite.js';

/** A runner that answers each prompt with `reply`, or never when it is null. */
class FakeRunner extends BaseRunner {
  readonly mode: RunnerMode = 'claude';
  prompts: string[] = [];
  disposed = false;

  constructor(opts: RunnerOptions, private readonly reply: string | null) {
    super(opts);
  }
  override async start(): Promise<void> {
    this._started = true;
  }
  override async prompt(text: string): Promise<void> {
    this.prompts.push(text);
    const reply = this.reply;
    if (reply === null) return;
    setTimeout(() => {
      this.emit({ kind: 'text_delta', text: reply });
      this.emit({ kind: 'turn_end', text: 'end_turn' });
    }, 0);
  }
  override async answerPermission(): Promise<void> {}
  override async answerQuestion(): Promise<void> {}
  override async cancel(): Promise<void> {}
  override async dispose(): Promise<void> {
    this.disposed = true;
  }
}

const cfg = structuredClone(DEFAULT_CONFIG);

/** A Rewriter over fake runners. `answerMs` stands in for the real session's 15 s answer timeout. */
function rewriter(reply: string | null, answerMs?: number, menu: ModelMenu = CLAUDE_MODEL_MENU) {
  const made: FakeRunner[] = [];
  const logged: string[] = [];
  const make = (_mode: RunnerMode, opts: RunnerOptions) => {
    const r = new FakeRunner(opts, reply);
    made.push(r);
    return r;
  };
  const open = answerMs === undefined
    ? () => openRewriteSession(cfg, 'claude', menu, make)
    : () => openSession(cfg, 'claude', { permission: 'ask', ...cheapSetup('claude', menu), timeoutMs: answerMs, make });
  return { made, logged, rw: new Rewriter(open, 2000, (l) => void logged.push(l)) };
}

describe('the rewrite prompt', () => {
  it('asks for a rewrite that keeps every specific, not a summary', () => {
    const prompt = rewritePrompt('um so like rename foo.ts to bar.ts');
    assert.match(prompt, /do not summarize/i);
    assert.match(prompt, /file names, paths, numbers/);
    assert.match(prompt, /Add nothing/);
    assert.ok(prompt.includes('<speech>\num so like rename foo.ts to bar.ts\n</speech>'));
  });
});

describe('the cheap model', () => {
  it('is Haiku, with no effort, on Claude Code', () => {
    assert.deepEqual(cheapSetup('claude', CLAUDE_MODEL_MENU), { model: 'haiku', effort: null });
  });

  it('is the smallest model Codex offers, at low effort', () => {
    const menu: ModelMenu = {
      models: [{ value: null, label: 'Default' }, { value: 'gpt-5.5', label: 'GPT-5.5' }, { value: 'gpt-5.5-mini', label: 'Mini' }],
      efforts: [{ value: null, label: 'Default' }, { value: 'low', label: 'Low' }],
    };
    assert.deepEqual(cheapSetup('codex', menu), { model: 'gpt-5.5-mini', effort: 'low' });
    assert.deepEqual(cheapSetup('codex', { models: [{ value: 'gpt-5.5', label: 'x' }], efforts: [] }), { model: null, effort: null });
  });

  it('is the default model at low effort on Copilot and Cursor', () => {
    assert.deepEqual(cheapSetup('copilot', CLAUDE_MODEL_MENU), { model: null, effort: 'low' });
    assert.deepEqual(cheapSetup('acp', CLAUDE_MODEL_MENU), { model: null, effort: 'low' });
  });

  it('opens a read-only session on it', async () => {
    const { made, rw } = rewriter('Rename foo.ts to bar.ts.');
    rw.warm('c1');
    assert.equal(await rw.rewrite('c1', 'um rename foo.ts to bar.ts'), 'Rename foo.ts to bar.ts.');
    const opts = made[0]!['opts'] as RunnerOptions;
    assert.equal(opts.permission, 'ask');
    assert.equal(opts.model, 'haiku');
    assert.equal(opts.effort, null);
  });
});

describe('Rewriter', () => {
  it('uses the session warmed on key-down, and closes it after', async () => {
    const { made, rw } = rewriter('Clean text.');
    rw.warm('c1');
    rw.warm('c1');
    assert.equal(await rw.rewrite('c1', 'raw text'), 'Clean text.');
    assert.equal(made.length, 1);
    assert.equal(made[0]!.prompts.length, 1);
    assert.match(made[0]!.prompts[0]!, /raw text/);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(made[0]!.disposed, true);
  });

  it('opens a session when none was warmed', async () => {
    const { made, rw } = rewriter('Clean.');
    assert.equal(await rw.rewrite('c2', 'raw'), 'Clean.');
    assert.equal(made.length, 1);
  });

  it('unwraps an answer in quotes or a code fence', async () => {
    assert.equal(await rewriter('"Ship it."').rw.rewrite('a', 'ship it'), 'Ship it.');
    assert.equal(await rewriter('```\nShip it.\n```').rw.rewrite('b', 'ship it'), 'Ship it.');
  });

  it('gives null when the model takes too long, says why in the log, and closes the session', async () => {
    const { made, rw, logged } = rewriter(null, 50);
    rw.warm('slow');
    assert.equal(await rw.rewrite('slow', 'raw'), null);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(made[0]!.disposed, true);
    assert.match(logged[0]!, /clean-up failed.*did not answer within/);
  });

  it('gives null when the session will not open, and logs the reason', async () => {
    const logged: string[] = [];
    const rw = new Rewriter(() => Promise.reject(new Error('signed out')), 2000, (l) => void logged.push(l));
    rw.warm('x');
    assert.equal(await rw.rewrite('x', 'raw'), null);
    assert.match(logged[0]!, /didn't start.*signed out/);
  });

  it('waits for a slow boot without spending the answer’s time on it', async () => {
    const asked: string[] = [];
    const session = { workdir: '', chatId: null, onActivity: () => undefined, close: async () => undefined, ask: async (p: string) => (asked.push(p), 'Clean.') };
    const rw = new Rewriter(() => new Promise((r) => setTimeout(() => r(session), 80)), 500, () => undefined);
    assert.equal(await rw.rewrite('boot', 'raw'), 'Clean.');
    assert.equal(asked.length, 1);
  });

  it('gives up on a boot that takes too long', async () => {
    const logged: string[] = [];
    let closed = false;
    const session = { workdir: '', chatId: null, onActivity: () => undefined, close: async () => void (closed = true), ask: async () => 'never' };
    const rw = new Rewriter(() => new Promise((r) => setTimeout(() => r(session), 80)), 20, (l) => void logged.push(l));
    assert.equal(await rw.rewrite('stuck', 'raw'), null);
    assert.match(logged[0]!, /took over/);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(closed, true);
  });

  it('gives null for an empty answer or an empty transcript', async () => {
    assert.equal(await rewriter('   ').rw.rewrite('a', 'raw'), null);
    const { made, rw } = rewriter('never asked');
    rw.warm('b');
    assert.equal(await rw.rewrite('b', '  '), null);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(made[0]!.prompts.length, 0);
    assert.equal(made[0]!.disposed, true);
  });

  it('closes a dropped clip’s session without asking anything', async () => {
    const { made, rw } = rewriter('unused');
    rw.warm('dropped');
    rw.cancel('dropped');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(made[0]!.disposed, true);
    assert.equal(made[0]!.prompts.length, 0);
  });
});
