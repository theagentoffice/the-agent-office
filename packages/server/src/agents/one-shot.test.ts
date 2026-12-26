import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { DEFAULT_CONFIG } from '../config.js';
import type { QuestionAnswers, RunnerMode } from '../protocol.js';
import { makePermissionRequest, type RunnerEvent } from './events.js';
import { oneShot, openSession, removeScratch, type SessionActivity } from './one-shot.js';
import { BaseRunner, type PromptFile, type RunnerOptions } from './runner.js';

/** A runner whose script decides what the model does once prompted. */
class ScriptedRunner extends BaseRunner {
  readonly mode: RunnerMode = 'claude';
  prompts: string[] = [];
  answers: Array<{ id: string; allow: boolean }> = [];
  questions: Array<{ id: string; answers: QuestionAnswers | null }> = [];
  disposed = false;

  constructor(opts: RunnerOptions, private readonly script: (r: ScriptedRunner) => void) {
    super(opts);
  }
  override async start(): Promise<void> {
    this._started = true;
  }
  /** Each file prompted with, and what it held then. */
  files: Array<PromptFile & { bytes: string }> = [];

  override async prompt(text: string, files: PromptFile[] = []): Promise<void> {
    this.prompts.push(text);
    for (const f of files) this.files.push({ ...f, bytes: readFileSync(f.path, 'utf8') });
    setTimeout(() => this.script(this), 0);
  }
  override async answerPermission(id: string, allow: boolean): Promise<void> {
    this.answers.push({ id, allow });
    this.emit({ kind: 'permission_resolved', requestId: id });
  }
  override async answerQuestion(id: string, answers: QuestionAnswers | null): Promise<void> {
    this.questions.push({ id, answers });
    this.emit({ kind: 'question_resolved', requestId: id });
  }
  override async cancel(): Promise<void> {}
  override async dispose(): Promise<void> {
    this.disposed = true;
  }
  say(text: string): void {
    this.emit({ kind: 'text_delta', text });
  }
  end(): void {
    this.emit({ kind: 'turn_end', text: 'end_turn' });
  }
  /** Sends any event, as a real runner would from inside. */
  send(event: RunnerEvent): void {
    this.emit(event);
  }
}

const cfg = structuredClone(DEFAULT_CONFIG);

function scripted(script: (r: ScriptedRunner) => void) {
  const made: ScriptedRunner[] = [];
  const make = (_mode: RunnerMode, opts: RunnerOptions) => {
    const r = new ScriptedRunner(opts, script);
    made.push(r);
    return r;
  };
  return { make, made };
}

describe('oneShot', () => {
  it('collects the answer, then disposes the runner and its scratch folder', async () => {
    const { make, made } = scripted((r) => {
      r.say('{"a":');
      r.say(' 1}');
      r.end();
    });
    const text = await oneShot(cfg, 'claude', 'answer with json', { make, timeoutMs: 2000 });
    assert.equal(text, '{"a": 1}');
    const runner = made[0]!;
    assert.deepEqual(runner.prompts, ['answer with json']);
    assert.equal(runner.disposed, true);
    assert.equal(existsSync(runner['opts'].worktreePath), false);
    assert.equal(runner['opts'].permission, 'ask');
    assert.equal(runner['opts'].readOnlyRepo, null);
  });

  it('attaches pictures from its scratch folder, by their own names only, and removes them with it', async () => {
    const { make, made } = scripted((r) => r.end());
    await oneShot(cfg, 'claude', 'look', { make, timeoutMs: 2000, files: [{ name: '../pin-1-close-up.jpg', mimeType: 'image/jpeg', data: Buffer.from('jpeg') }] });
    const runner = made[0]!;
    const dir = runner['opts'].worktreePath;
    assert.deepEqual(runner.files, [{ name: '../pin-1-close-up.jpg', mimeType: 'image/jpeg', path: join(dir, 'pin-1-close-up.jpg'), bytes: 'jpeg' }]);
    assert.equal(existsSync(dir), false);
  });

  it('refuses every permission request and dismisses every question, so it never hangs on a person', async () => {
    const { make, made } = scripted((r) => {
      r.send({ kind: 'permission_request', request: makePermissionRequest({ title: 'Run ls', detail: 'ls', readOnly: true }) });
      r.send({
        kind: 'question_request',
        request: {
          id: 'q1',
          title: 'Which?',
          questions: [{ key: 'x', header: null, text: 'Pick', multiple: false, options: [{ value: 'a', label: 'A', description: null }], otherKey: null }],
          createdAt: new Date().toISOString(),
        },
      });
      r.say('done');
      r.end();
    });
    const text = await oneShot(cfg, 'codex', 'go', { make, timeoutMs: 2000 });
    assert.equal(text, 'done');
    assert.deepEqual(made[0]!.answers.map((a) => a.allow), [false]);
    assert.deepEqual(made[0]!.questions, [{ id: 'q1', answers: null }]);
  });

  it('gives up after the timeout with a clear error, and still cleans up', async () => {
    const { make, made } = scripted(() => undefined);
    await assert.rejects(oneShot(cfg, 'acp', 'go', { make, timeoutMs: 30 }), /Cursor did not answer within 0 seconds/);
    assert.equal(made[0]!.disposed, true);
  });

  it('turns a runner error into a rejection', async () => {
    const { make } = scripted((r) => r.send({ kind: 'error', message: 'The agent process exited with code 1.' }));
    await assert.rejects(oneShot(cfg, 'claude', 'go', { make, timeoutMs: 2000 }), /exited with code 1/);
  });

  it("uses the model in Settings only for the runner in Settings", async () => {
    const withModel = structuredClone(DEFAULT_CONFIG);
    withModel.agents.runnerMode = 'claude';
    withModel.agents.runnerDefaults = { claude: { model: 'sonnet', effort: null } };
    const { make, made } = scripted((r) => r.end());
    await oneShot(withModel, 'claude', 'go', { make, timeoutMs: 2000 });
    await oneShot(withModel, 'copilot', 'go', { make, timeoutMs: 2000 });
    assert.equal(made[0]!.model, 'sonnet');
    assert.equal(made[1]!.model, null);
  });
});

describe('openSession', () => {
  it('keeps one runner across turns, and tells what it says, runs and is refused', async () => {
    let turns = 0;
    const { make, made } = scripted((r) => {
      turns += 1;
      if (turns === 1) {
        r.send({ kind: 'tool_start', callId: 'c1', tool: 'Write', label: 'Write office.json', plain: 'Writing office.json' });
        r.send({ kind: 'permission_request', request: makePermissionRequest({ title: 'Run node check.js', detail: 'node check.js', readOnly: false }) });
      }
      r.say(`turn ${turns}`);
      r.end();
    });
    const session = await openSession(cfg, 'claude', { make, timeoutMs: 2000, permission: 'standard' });
    const heard: SessionActivity[] = [];
    session.onActivity((a) => heard.push(a));
    assert.equal(await session.ask('first'), 'turn 1');
    assert.equal(await session.ask('second'), 'turn 2');
    assert.equal(made.length, 1);
    assert.deepEqual(made[0]!.prompts, ['first', 'second']);
    assert.deepEqual(heard, [
      { kind: 'tool', line: 'Writing office.json' },
      { kind: 'refused', line: 'Run node check.js' },
      { kind: 'text', text: 'turn 1' },
      { kind: 'text', text: 'turn 2' },
    ]);
    assert.deepEqual(made[0]!.answers.map((a) => a.allow), [false]);
    assert.equal(made[0]!['opts'].permission, 'standard');
    assert.equal(made[0]!['opts'].worktreePath, session.workdir);
    assert.equal(existsSync(session.workdir), true);
    await session.close();
    assert.equal(made[0]!.disposed, true);
    assert.equal(existsSync(session.workdir), false);
    await assert.rejects(session.ask('third'), /closed/);
  });

  it('takes the model and effort it is given over Settings, even null', async () => {
    const withModel = structuredClone(DEFAULT_CONFIG);
    withModel.agents.runnerMode = 'claude';
    withModel.agents.model = 'opus';
    const { make, made } = scripted((r) => r.end());
    await (await openSession(withModel, 'claude', { make, model: 'fable', effort: 'max' })).close();
    await (await openSession(withModel, 'claude', { make, model: null })).close();
    assert.equal(made[0]!.model, 'fable');
    assert.equal(made[0]!['opts'].effort, 'max');
    assert.equal(made[1]!.model, null);
  });

  it('explains a runner error the way a worker would, at start and mid-turn', async () => {
    const { make } = scripted((r) => r.send({ kind: 'error', message: 'authentication required' }));
    const session = await openSession(cfg, 'claude', { make, timeoutMs: 2000 });
    await assert.rejects(session.ask('go'), /Claude Code is not logged in\. Run `claude auth login`/);
    await session.close();

    const failing = (mode: RunnerMode, opts: RunnerOptions) => {
      const r = new ScriptedRunner(opts, () => undefined);
      r.start = async () => {
        throw new Error('spawn agent ENOENT');
      };
      return r;
    };
    await assert.rejects(openSession(cfg, 'codex', { make: failing }), /Codex CLI is not installed/);
  });

  it('ends a turn in flight when it is closed', async () => {
    const { make } = scripted(() => undefined);
    const session = await openSession(cfg, 'claude', { make, timeoutMs: 2000 });
    const answer = session.ask('go');
    await new Promise((r) => setTimeout(r, 5));
    await session.close();
    await assert.rejects(answer, /closed/);
  });

  it('can keep its folder on close, and carry on that folder and chat later', async () => {
    const { make, made } = scripted((r) => r.end());
    const first = await openSession(cfg, 'claude', { make });
    writeFileSync(join(first.workdir, 'office.json'), '{}');
    await first.close({ keepFolder: true });
    assert.equal(existsSync(join(first.workdir, 'office.json')), true);

    const again = await openSession(cfg, 'claude', { make, resume: { workdir: first.workdir, chatId: 'chat-1' } });
    assert.equal(again.workdir, first.workdir);
    assert.equal(made[1]!['opts'].worktreePath, first.workdir);
    assert.equal(made[1]!['opts'].chatId, 'chat-1');
    await again.close();
    assert.equal(existsSync(first.workdir), false);
  });

  it('keeps a resumed folder when the runner cannot start, to try again', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-office-one-shot-'));
    const failing = (_mode: RunnerMode, opts: RunnerOptions) => {
      const r = new ScriptedRunner(opts, () => undefined);
      r.start = async () => {
        throw new Error('authentication required');
      };
      return r;
    };
    await assert.rejects(openSession(cfg, 'claude', { make: failing, resume: { workdir: dir, chatId: 'c' } }), /not logged in/);
    assert.equal(existsSync(dir), true);
    removeScratch(dir);
    assert.equal(existsSync(dir), false);
  });

  it('removes only its own scratch folders', () => {
    const other = mkdtempSync(join(tmpdir(), 'not-ours-'));
    removeScratch(other);
    assert.equal(existsSync(other), true);
    const nested = join(other, 'agent-office-one-shot-x');
    mkdirSync(nested);
    removeScratch(nested);
    assert.equal(existsSync(nested), true);
  });
});
