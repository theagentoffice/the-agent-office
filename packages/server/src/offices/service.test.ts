import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, it } from 'node:test';
import { OFFICE_ATTEMPTS, type OfficeBrief, type OfficeManifest, type ServerEvent } from '../protocol.js';
import type { SessionActivity } from '../agents/one-shot.js';

// The state folder is read once on import, so the tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-generate-'));
process.env.AGENT_OFFICE_HOME = home;
delete process.env.AGENT_OFFICE_CONFIG;
const { EventBus } = await import('../bus.js');
const { OfficeService, DESIGNER_NUDGES, DESIGNERS_AT_ONCE, LOG_LIMIT, LOG_TEXT_LIMIT, cleanCreator } = await import('./service.js');
const { OfficeStore, OfficeError } = await import('./store.js');
const { OFFICE_READY } = await import('./brief.js');

const here = dirname(fileURLToPath(import.meta.url));
const example = JSON.parse(readFileSync(join(here, '..', 'skills', 'builtin', 'office-designer', 'example.json'), 'utf8')) as OfficeManifest;
const brief: OfficeBrief = {
  prompt: 'A pirate ship below deck',
  details: { theme: 'Pirates', scene: 'Below deck at night', people: 'A crew', decor: 'Barrels and lanterns', notes: '', style: 'playful' },
};

after(() => rmSync(home, { recursive: true, force: true }));

/** A designer session the test speaks for: what it was told, and whether it was closed. */
class FakeSession {
  /** The runner's chat, once it has said it; null for a runner that never does. */
  chatId: string | null = null;
  prompts: string[] = [];
  constructor(readonly workdir = mkdtempSync(join(tmpdir(), 'agent-office-one-shot-'))) {}
  closed = false;
  private pending: { resolve: (text: string) => void; reject: (err: Error) => void } | null = null;
  private activity: Array<(a: SessionActivity) => void> = [];
  ask(prompt: string): Promise<string> {
    this.prompts.push(prompt);
    return new Promise((resolve, reject) => (this.pending = { resolve, reject }));
  }
  onActivity(listener: (a: SessionActivity) => void): void {
    this.activity.push(listener);
  }
  keptFolder = false;
  async close(opts: { keepFolder?: boolean } = {}): Promise<void> {
    this.closed = true;
    this.keptFolder = opts.keepFolder === true;
    this.pending?.reject(new Error('The session was closed.'));
    this.pending = null;
    if (!this.keptFolder) rmSync(this.workdir, { recursive: true, force: true });
  }
  /** Ends the turn in flight with what the model said. */
  reply(text: string): void {
    const p = this.pending;
    this.pending = null;
    p?.resolve(text);
  }
  fail(message: string): void {
    const p = this.pending;
    this.pending = null;
    p?.reject(new Error(message));
  }
  private tell(a: SessionActivity): void {
    for (const l of this.activity) l(a);
  }
  doing(line: string): void {
    this.tell({ kind: 'tool', line });
  }
  speak(text: string): void {
    this.tell({ kind: 'text', text });
  }
  refused(line: string): void {
    this.tell({ kind: 'refused', line });
  }
}

const tick = () => new Promise((r) => setTimeout(r, 0));
/** Long enough for the log to be sent. */
const flushed = () => new Promise((r) => setTimeout(r, 300));

function office() {
  const bus = new EventBus();
  type Resume = { workdir: string; chatId: string };
  const opened: Array<{ runner: string; setup: { model?: string | null; effort?: string | null }; resume?: Resume; session: FakeSession }> = [];
  /** The chat the next session says it is on; a resume keeps the one it was asked for unless this is set. */
  let nextChat: string | null = null;
  let refuse: Error | null = null;
  /** While set, a runner being started waits for it, as a real one takes a moment. */
  let hold: Promise<void> | null = null;
  const openDesigner = async (runner: string, setup: { model?: string | null; effort?: string | null }, resume?: Resume) => {
    if (hold) await hold;
    if (refuse) throw refuse;
    const session = new FakeSession(resume?.workdir);
    session.chatId = nextChat ?? resume?.chatId ?? null;
    opened.push({ runner, setup, ...(resume ? { resume } : {}), session });
    return session;
  };
  const published: Array<Extract<ServerEvent, { type: 'offices.updated' }>> = [];
  const logs: Array<Extract<ServerEvent, { type: 'offices.log' }>> = [];
  const toasts: string[] = [];
  bus.subscribe((e) => {
    if (e.type === 'offices.updated') published.push(e);
    if (e.type === 'offices.log') logs.push(e);
    if (e.type === 'toast') toasts.push(e.toast.text);
  });
  const store = new OfficeStore();
  for (const o of store.list()) store.delete(o.id);
  const offices = new OfficeService(bus, openDesigner, () => 'claude', store);
  const last = () => published.at(-1)!;
  /** Starts a build and waits for its designer to be asked the brief. */
  const start = async (req: Record<string, unknown> = {}) => {
    const g = await offices.generate({ brief, ...req });
    await tick();
    return { g, session: opened.at(-1)!.session };
  };
  /** The designer's turn ends with `text`, and the service reads it. */
  const turn = async (session: FakeSession, text: string) => {
    session.reply(text);
    await tick();
    await tick();
  };
  const written = (session: FakeSession, manifest: unknown) => writeFileSync(join(session.workdir, 'office.json'), JSON.stringify(manifest));
  const holdStart = () => {
    let release!: () => void;
    hold = new Promise((r) => (release = r));
    return () => {
      hold = null;
      release();
    };
  };
  return { opened, logs, chatNext: (id: string | null) => (nextChat = id), refuseWith: (err: Error | null) => (refuse = err), holdStart, store, offices, published, toasts, last, start, turn, written };
}

describe('generating an office', () => {
  it('refuses a bad brief, a bad runner, and more builds than it runs at once', async () => {
    const { offices, opened, start } = office();
    await assert.rejects(offices.generate({ brief: { prompt: '', details: {} } }), (err: unknown) => err instanceof OfficeError && err.status === 400 && err.errors.length > 0);
    await assert.rejects(offices.generate({ brief, runner: 'print' }), /runner must be one of/);
    assert.equal(opened.length, 0);
    for (let i = 0; i < DESIGNERS_AT_ONCE; i++) await start();
    await assert.rejects(offices.generate({ brief }), (err: unknown) => err instanceof OfficeError && err.status === 409 && /already being built/.test(err.message));
    assert.equal(opened.length, DESIGNERS_AT_ONCE);
  });

  it('opens a headless designer on the chosen runner with the whole contract in its brief, hiring nobody', async () => {
    const { offices, opened, last } = office();
    const g = await offices.generate({ brief, runner: 'codex' });
    assert.equal(g.state, 'running');
    assert.equal(g.attempt, 1);
    assert.equal(g.officeId, null);
    assert.equal(g.started, false);
    assert.equal(g.line, null);
    assert.ok(Date.parse(g.startedAt) > 0);
    assert.ok(!('agentId' in g));
    await tick();
    assert.equal(opened[0]!.runner, 'codex');
    assert.equal(last().generations[0]!.started, true);
    const session = opened[0]!.session;
    const task = session.prompts[0]!;
    assert.match(task, /# Office designer|One idea, carried through/);
    assert.match(task, /\| back-left-corner \| floor \| 1.6 x 3.2 x 1.4 \|/);
    assert.match(task, /\| head \| 0.9 x 1.2 x 0.9 \|/);
    assert.match(task, /base: office, future, garage, scranton, imperial/);
    assert.match(task, /at most 900 parts in all/);
    assert.match(task, /"prompt": "A pirate ship below deck"/);
    assert.match(task, /An office that passes/);
    assert.ok(task.includes(join(session.workdir, 'office.json')));
    assert.match(task, new RegExp(`End your reply with this line on its own: ${OFFICE_READY}`));
    assert.doesNotMatch(task, /The office as it is/);
    assert.deepEqual(last().generations.map((x) => x.id), [g.id]);
  });

  it('opens the designer on the model and effort sent, and on the Settings defaults when none are', async () => {
    const { opened, start } = office();
    await start({ runner: 'claude', model: 'fable', effort: 'high' });
    assert.deepEqual(opened[0]!.setup, { model: 'fable', effort: 'high' });
    await start({ runner: 'claude', model: 'haiku', effort: null });
    assert.deepEqual(opened[1]!.setup, { model: 'haiku', effort: null });
  });

  it('uses the Settings defaults when no model or effort is sent', async () => {
    const { opened, start } = office();
    await start({ runner: 'claude' });
    assert.deepEqual(opened[0]!.setup, {});
  });

  it('refuses a model or effort that is not a string or null', async () => {
    const { offices, opened } = office();
    await assert.rejects(offices.generate({ brief, model: 4 }), (err: unknown) => err instanceof OfficeError && err.status === 400 && /model must be/.test(err.message));
    await assert.rejects(offices.generate({ brief, effort: { level: 'high' } }), /effort must be a string or null/);
    assert.equal(opened.length, 0);
  });

  it('keeps a read-only log of what the designer says and does, sent as it grows', async () => {
    const { offices, start, turn, written, logs } = office();
    const { g, session } = await start();
    session.speak('  I will build ');
    session.speak('a pirate deck.');
    session.doing('Writing office.json');
    session.refused('Run node check.js');
    session.speak('Done.');
    await flushed();
    const entries = offices.log(g.id).map((e) => [e.kind, e.text]);
    assert.deepEqual(entries, [
      ['office', 'Starting the designer on Claude Code.'],
      ['office', 'The designer is reading the brief.'],
      ['said', 'I will build a pirate deck.'],
      ['tool', 'Writing office.json'],
      ['office', 'Refused "Run node check.js": nobody is there to approve it.'],
      ['said', 'Done.'],
    ]);
    // What the browser holds, rebuilt from the events, matches.
    let held: Array<{ kind: string; text: string }> = [];
    for (const e of logs.filter((x) => x.id === g.id)) held = [...held.slice(0, e.from), ...e.entries];
    assert.deepEqual(held.map((e) => [e.kind, e.text]), entries);

    written(session, { ...example, base: 'moon' });
    await turn(session, OFFICE_READY);
    assert.match(offices.log(g.id).at(-1)!.text, /The check found 1 problem, so they were sent back \(try 2 of 3\)/);
    written(session, example);
    await turn(session, OFFICE_READY);
    assert.match(offices.log(g.id).at(-1)!.text, /passed the check and was saved as/);
    assert.throws(() => offices.log('g-nope'), /No such generation/);
  });

  it('keeps the log to its limits', async () => {
    const { offices, start } = office();
    const { g, session } = await start();
    session.speak('x'.repeat(LOG_TEXT_LIMIT + 50));
    assert.equal(offices.log(g.id).at(-1)!.text.length, LOG_TEXT_LIMIT);
    for (let i = 0; i < LOG_LIMIT + 5; i++) session.doing(`Step ${i}`);
    assert.equal(offices.log(g.id).length, LOG_LIMIT);
    assert.equal(offices.log(g.id).at(-1)!.text, `Step ${LOG_LIMIT + 4}`);
  });

  it('shows what the designer is doing, and forgets it once the build ends', async () => {
    const { start, turn, written, last } = office();
    const { session } = await start();
    session.doing('Writing office.json');
    assert.equal(last().generations[0]!.line, 'Writing office.json');
    written(session, example);
    await turn(session, OFFICE_READY);
    assert.equal(last().generations[0]!.line, null);
  });

  it('saves a passing office.json, closes the designer and clears its folder', async () => {
    const { start, store, turn, written, last, toasts } = office();
    const { session } = await start();
    written(session, example);
    await turn(session, `Done.\n${OFFICE_READY}`);
    const after = last().generations[0]!;
    assert.equal(after.state, 'done');
    assert.ok(after.resultId);
    const saved = store.get(after.resultId!)!;
    assert.equal(saved.manifest.name, example.name);
    assert.deepEqual(saved.brief, brief);
    assert.equal(saved.summary.source.kind, 'generated');
    assert.deepEqual(last().offices.map((o) => o.id), [after.resultId]);
    assert.equal(session.closed, true);
    assert.equal(existsSync(session.workdir), false);
    assert.ok(toasts.some((t) => t.includes('ready in the office picker')));
  });

  it('sends the contract errors back, counts the attempt, and takes the fix', async () => {
    const { start, turn, written, last } = office();
    const { session } = await start();
    written(session, { ...example, base: 'moon', looks: [] });
    await turn(session, OFFICE_READY);
    let now = last().generations[0]!;
    assert.equal(now.state, 'running');
    assert.equal(now.attempt, 2);
    assert.ok(now.errors.some((e) => e.startsWith('manifest.base')));
    assert.equal(session.prompts.length, 2);
    assert.match(session.prompts[1]!, /attempt 1 of 3/);
    assert.match(session.prompts[1]!, /manifest\.looks/);
    assert.equal(session.closed, false);

    written(session, example);
    await turn(session, `Fixed.\n${OFFICE_READY}`);
    now = last().generations[0]!;
    assert.equal(now.state, 'done');
    assert.deepEqual(now.errors, []);
    assert.equal(session.closed, true);
  });

  it(`fails after ${OFFICE_ATTEMPTS} attempts and closes the designer`, async () => {
    const { start, turn, last } = office();
    const { session } = await start();
    for (let i = 0; i < OFFICE_ATTEMPTS; i++) await turn(session, OFFICE_READY);
    const now = last().generations[0]!;
    assert.equal(now.state, 'failed');
    assert.equal(now.attempt, OFFICE_ATTEMPTS);
    assert.match(now.errors[0]!, /office.json was not written/);
    assert.equal(session.prompts.length, OFFICE_ATTEMPTS);
    assert.equal(session.closed, true);
    assert.equal(existsSync(session.workdir), false);
  });

  it('tells a designer that stops to ask to carry on, then gives up, never asking the user', async () => {
    const { start, turn, last, toasts } = office();
    const { session } = await start();
    for (let i = 0; i < DESIGNER_NUDGES; i++) {
      await turn(session, 'QUESTION: Should the barrels be red or brown?');
      assert.equal(last().generations[0]!.state, 'running');
    }
    assert.equal(session.prompts.length, 1 + DESIGNER_NUDGES);
    assert.match(session.prompts[1]!, /Carry on without waiting/);
    await turn(session, 'I think I need more guidance.');
    assert.equal(last().generations[0]!.state, 'failed');
    assert.match(last().generations[0]!.errors[0]!, /stopped without finishing/);
    assert.equal(session.closed, true);
    assert.ok(!toasts.some((t) => /question|needs you/i.test(t)));
  });

  it('lets a build cut off mid-turn resume where it stopped, in the same folder and chat', async () => {
    const { offices, opened, start, turn, written, last, toasts } = office();
    const { g, session } = await start();
    session.chatId = 'chat-1';
    written(session, { ...example, name: 'Half done' });
    session.fail('Claude Code did not answer within 1800 seconds.');
    await tick();
    let now = last().generations[0]!;
    assert.equal(now.state, 'failed');
    assert.equal(now.resumable, true);
    assert.equal(session.closed, true);
    assert.equal(session.keptFolder, true);
    assert.equal(existsSync(join(session.workdir, 'office.json')), true);
    assert.ok(toasts.some((t) => /was cut off: .*did not answer within 1800 seconds.*Open the build to resume it/.test(t)));
    assert.match(offices.log(g.id).at(-1)!.text, /You can resume it/);

    const resumed = await offices.resume(g.id);
    assert.equal(resumed.state, 'running');
    assert.equal(resumed.resumable, false);
    assert.deepEqual(resumed.errors, []);
    await tick();
    const again = opened[1]!;
    assert.deepEqual(again.resume, { workdir: session.workdir, chatId: 'chat-1' });
    assert.equal(again.runner, 'claude');
    assert.match(again.session.prompts[0]!, /You were cut off before you finished\. Carry on/);
    // The brief is already in the chat, so it is not sent again.
    assert.doesNotMatch(again.session.prompts[0]!, /The contract/);
    assert.ok(offices.log(g.id).some((e) => e.text === 'Resuming where it stopped.'));

    written(again.session, example);
    await turn(again.session, OFFICE_READY);
    now = last().generations[0]!;
    assert.equal(now.state, 'done');
    assert.equal(existsSync(session.workdir), false);
  });

  it('asks again on a resume what it was cut off on, when that was a fix', async () => {
    const { offices, opened, start, turn, written } = office();
    const { g, session } = await start();
    session.chatId = 'chat-1';
    written(session, { ...example, base: 'moon' });
    await turn(session, OFFICE_READY);
    session.fail('The agent process exited with code 1.');
    await tick();
    await offices.resume(g.id);
    await tick();
    const prompt = opened[1]!.session.prompts[0]!;
    assert.match(prompt, /This is what I had asked when you were cut off/);
    assert.match(prompt, /manifest\.base/);
  });

  it('sends the whole brief again when the earlier chat could not be reopened', async () => {
    const { offices, opened, start, chatNext } = office();
    const { g, session } = await start();
    session.chatId = 'chat-1';
    session.fail('The agent process exited with code 1.');
    await tick();
    chatNext('chat-2');
    await offices.resume(g.id);
    await tick();
    const prompt = opened[1]!.session.prompts[0]!;
    assert.match(prompt, /your earlier conversation is gone/);
    assert.match(prompt, /An office that passes/);
    assert.ok(offices.log(g.id).some((e) => /could not be reopened/.test(e.text)));
  });

  it('stays resumable when a resume cannot start, and resumes once it can', async () => {
    const { offices, start, refuseWith, last } = office();
    const { g, session } = await start();
    session.chatId = 'chat-1';
    session.fail('authentication required');
    await tick();
    refuseWith(new Error('Claude Code is not logged in.'));
    await offices.resume(g.id);
    await tick();
    let now = last().generations[0]!;
    assert.equal(now.state, 'failed');
    assert.equal(now.resumable, true);
    assert.match(now.errors[0]!, /Could not start the designer: Claude Code is not logged in/);
    assert.equal(existsSync(session.workdir), true);
    refuseWith(null);
    await offices.resume(g.id);
    await tick();
    now = last().generations[0]!;
    assert.equal(now.state, 'running');
    assert.equal(now.started, true);
  });

  it('refuses to resume what was not cut off, and anything over the limit', async () => {
    const { offices, start, turn, last } = office();
    const { g, session } = await start();
    await assert.rejects(offices.resume(g.id), (err: unknown) => err instanceof OfficeError && err.status === 409);
    for (let i = 0; i < OFFICE_ATTEMPTS; i++) await turn(session, OFFICE_READY);
    assert.equal(last().generations[0]!.resumable, false);
    await assert.rejects(offices.resume(g.id), /cannot be resumed/);
    await assert.rejects(offices.resume('g-nope'), (err: unknown) => err instanceof OfficeError && err.status === 404);

    const cut = await start();
    cut.session.chatId = 'chat-1';
    cut.session.fail('The agent process exited with code 1.');
    await tick();
    for (let i = 0; i < DESIGNERS_AT_ONCE; i++) await start();
    await assert.rejects(offices.resume(cut.g.id), /already being built/);
  });

  it('is not resumable without a chat to carry on, and dismissing a resumable build removes its folder', async () => {
    const { offices, start, last } = office();
    const lost = await start();
    lost.session.fail('The agent process exited with code 1.');
    await tick();
    assert.equal(last().generations[0]!.resumable, false);
    assert.equal(existsSync(lost.session.workdir), false);

    const { g, session } = await start();
    session.chatId = 'chat-1';
    session.fail('The agent process exited with code 1.');
    await tick();
    assert.equal(existsSync(session.workdir), true);
    await offices.cancel(g.id);
    assert.equal(existsSync(session.workdir), false);
  });

  it('fails the build when the runner cannot start or a turn breaks, and says why in a toast', async () => {
    const { offices, start, refuseWith, last, toasts } = office();
    const { session } = await start();
    session.fail('The agent process exited with code 1.');
    await tick();
    assert.equal(last().generations[0]!.state, 'failed');
    assert.deepEqual(last().generations[0]!.errors, ['The designer stopped: The agent process exited with code 1.']);
    assert.equal(session.closed, true);
    assert.ok(toasts.includes('The office designer could not finish: The designer stopped: The agent process exited with code 1.'));

    refuseWith(new Error('Claude Code is not logged in.'));
    const g = await offices.generate({ brief });
    await tick();
    const now = last().generations.find((x) => x.id === g.id)!;
    assert.equal(now.state, 'failed');
    assert.equal(now.started, false);
    assert.match(now.errors[0]!, /Could not start the designer: Claude Code is not logged in/);
    assert.ok(toasts.some((t) => /could not finish: Could not start the designer: Claude Code is not logged in/.test(t)));
  });

  it('cancels a running generation by closing its designer, and dismisses a failed one', async () => {
    const { offices, start, turn, last } = office();
    const { g, session } = await start();
    await offices.cancel(g.id);
    assert.equal(session.closed, true);
    assert.deepEqual(last().generations, []);
    assert.equal(existsSync(session.workdir), false);

    const second = await start();
    for (let i = 0; i < OFFICE_ATTEMPTS; i++) await turn(second.session, OFFICE_READY);
    assert.equal(last().generations[0]!.state, 'failed');
    await offices.cancel(second.g.id);
    assert.deepEqual(last().generations, []);
    await assert.rejects(offices.cancel(second.g.id), (err: unknown) => err instanceof OfficeError && err.status === 404);
  });

  it('closes a designer whose build was cancelled while its runner was starting', async () => {
    const { offices, opened, last, holdStart } = office();
    const release = holdStart();
    const g = await offices.generate({ brief });
    await offices.cancel(g.id);
    release();
    await tick();
    assert.equal(opened[0]!.session.closed, true);
    assert.equal(opened[0]!.session.prompts.length, 0);
    assert.deepEqual(last().generations, []);
  });

  it('edits an office in place, keeping its id and listing, and refuses two edits at once', async () => {
    const { offices, store, start, turn, written, last } = office();
    const existing = store.save({ manifest: example, brief, source: { kind: 'generated' } });
    store.setListing(existing.id, 'pirate-ship-listing');

    await assert.rejects(offices.generate({ brief, officeId: existing.id }), /Say what to change/);
    await assert.rejects(offices.generate({ brief, officeId: 'no-such-office', instruction: 'night' }), /No such office/);
    await assert.rejects(offices.generate({ brief, officeId: existing.id, instruction: '<b>night</b>' }), /plain words/);

    const { g, session } = await start({ officeId: existing.id, instruction: 'Make it night' });
    assert.equal(g.officeId, existing.id);
    assert.match(session.prompts[0]!, /## The office as it is/);
    assert.match(session.prompts[0]!, /Change: Make it night/);
    await assert.rejects(offices.generate({ brief, officeId: existing.id, instruction: 'again' }), (err: unknown) => err instanceof OfficeError && err.status === 409);
    assert.throws(() => offices.delete(existing.id), /Cancel that first/);

    written(session, { ...example, name: 'Night ship' });
    await turn(session, OFFICE_READY);
    const now = last().generations[0]!;
    assert.equal(now.state, 'done');
    assert.equal(now.resultId, existing.id);
    const saved = store.get(existing.id)!;
    assert.equal(saved.manifest.name, 'Night ship');
    assert.equal(saved.summary.listingId, 'pirate-ship-listing');
    assert.equal(saved.summary.createdAt, existing.createdAt);
    assert.equal(store.list().length, 1);
  });

  it('stops and forgets every generation on an account switch, folders and all', async () => {
    const { offices, start } = office();
    const { session } = await start();
    const cut = await start();
    cut.session.chatId = 'chat-1';
    cut.session.fail('The agent process exited with code 1.');
    await tick();
    assert.equal(existsSync(cut.session.workdir), true);
    offices.reset();
    assert.deepEqual(offices.listGenerations(), []);
    await tick();
    assert.equal(session.closed, true);
    assert.equal(existsSync(cut.session.workdir), false);
  });
});

describe('installing and keeping offices', () => {
  it('installs a listing, cleans the creator, and reinstalls over the same office', () => {
    const { offices, store, last } = office();
    assert.throws(() => offices.install({ listingId: 'Bad Id', creator: 'ada', manifest: example }), /listingId/);
    assert.throws(() => offices.install({ listingId: 'cozy-cabin-1', creator: 'ada', manifest: { ...example, version: 2 } }), (err: unknown) => err instanceof OfficeError && err.errors.length > 0);

    const first = offices.install({ listingId: 'cozy-cabin-1', creator: ' Ada <script>Lovelace</script> ', manifest: example });
    assert.deepEqual(first.source, { ...first.source, kind: 'installed', listingId: 'cozy-cabin-1', creator: 'AdascriptLovelacescript' });
    const again = offices.install({ listingId: 'cozy-cabin-1', creator: 'ada', manifest: { ...example, name: 'Cabin 2' } });
    assert.equal(again.id, first.id);
    assert.equal(store.list().length, 1);
    assert.deepEqual(last().offices.map((o) => o.name), ['Cabin 2']);
  });

  it('cleans creators to a plain handle', () => {
    assert.equal(cleanCreator('ada_lovelace-1.0'), 'ada_lovelace-1.0');
    assert.equal(cleanCreator('a'.repeat(60)).length, 40);
    assert.equal(cleanCreator(''), 'unknown');
    assert.equal(cleanCreator(42), 'unknown');
    assert.equal(cleanCreator('@@@'), 'unknown');
  });

  it('publishes the whole list after a delete, a thumbnail or a listing change', () => {
    const { offices, store, published } = office();
    const { id } = store.save({ manifest: example, brief: null, source: { kind: 'generated' } });
    const before = published.length;
    offices.setListing(id, 'listing-1');
    offices.setThumbnail(id, `data:image/png;base64,${Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64').toString('base64')}`);
    offices.delete(id);
    assert.equal(published.length, before + 3);
    assert.equal(published.at(-2)!.offices[0]!.hasThumbnail, true);
    assert.deepEqual(published.at(-1)!.offices, []);
    assert.throws(() => offices.delete(id), /No such office/);
    assert.throws(() => offices.get(id), /No such office/);
  });
});
