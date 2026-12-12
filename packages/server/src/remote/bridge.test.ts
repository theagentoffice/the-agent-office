import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import sharp from 'sharp';
import { PERMISSION_LEVELS, lastSaid, type Agent, type Health, type Message, type PermissionRequest, type RunnerHealth, type RunnerSetup, type Space, type WorkerSetup, type WorkersSort } from '../protocol.js';
import type { PhoneActions, PhoneOffice } from './bridge.js';

// Approving a phone saves it to config.json, so these tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-bridge-'));
process.env.AGENT_OFFICE_HOME = home;
delete process.env.AGENT_OFFICE_CONFIG;
const { RemoteBridge, phoneActions } = await import('./bridge.js');
const { HireError } = await import('../agents/manager.js');
const { GoalError } = await import('../agents/goals.js');
const { approvedPhone, settle, startAdapter } = await import('./mobile/test-phone.js');
const { uploadsDir } = await import('../uploads.js');
const { testPng } = await import('../test-png.js');

after(() => rmSync(home, { recursive: true, force: true }));

function agent(name: string, patch: Partial<Agent> = {}): Agent {
  return {
    id: `a-${name.toLowerCase()}`,
    builtInPam: false,
    name,
    status: 'working',
    ticketKey: 'github:acme/app#12',
    ticketSummary: 'Fix the login page',
    bubble: 'Bash: npm test',
    bubblePlain: 'Running the tests',
    prUrl: null,
    pendingPermission: null,
    pendingQuestion: null,
    conversationId: 7,
    spaceId: 'main',
    ...patch,
  } as Agent;
}

const request = (id: string): PermissionRequest => ({
  id,
  title: 'npm install zod',
  detail: null,
  options: [],
  rule: null,
  createdAt: '2026-11-07T00:00:00Z',
});

const message = (id: number, role: Message['role'], text: string): Message => ({
  id,
  agentId: 'a-ada',
  conversationId: 7,
  role,
  text,
  createdAt: `2026-11-07T00:00:0${id % 10}Z`,
});

async function office() {
  const setup = await startAdapter();
  const ada = agent('Ada');
  const pam = agent('Pam', { id: 'pam', builtInPam: true });
  const sent: Array<{ id: string; text: string; attachments?: unknown }> = [];
  const answers: Array<{ id: string; requestId: string; allow: boolean }> = [];
  const scopes: unknown[] = [];
  const questionAnswers: Array<{ id: string; requestId: string; picked: unknown }> = [];
  const hires: Array<Record<string, unknown>> = [];
  const watches: Array<{ id: string; on: boolean }> = [];
  const fired: Array<{ id: string; removeWorktree: boolean }> = [];
  const plans: Array<{ id: string; approve: boolean; choice?: Partial<WorkerSetup> }> = [];
  const panel: Array<{ id: string; action: string }> = [];
  let pamOpened = 0;
  const origins: unknown[] = [];
  const spaces: Space[] = [{ id: 'main', name: 'Main', style: null, sort: 0 }];
  const full = new Set<string>();
  // Auto mode in Settings, the Workers order picked on the Mac, and when Stepping away was turned on.
  const settings: { autoApprove: boolean; workersSort: WorkersSort; steppingAway: string | null } = { autoApprove: false, workersSort: 'oldest', steppingAway: null };
  // Who is in the office; a test can hire more.
  const floor = [pam, ada];
  const access = {
    listAgents: () => floor,
    // Where the goals stand, as goal_status says it (issue #72): goal 3 runs, and there is no goal 99.
    goalStatus: (id?: number) => {
      if (id === undefined) return 'Mission 3: Dark mode (Running, 1 of 2 finished)';
      if (id === 3) return 'Mission 3: Dark mode (Running, 1 of 2 finished)\n1. Tokens [web, S]: Merged';
      throw new GoalError(`No mission ${id} is in this office.`, true);
    },
    listSpaces: () => spaces,
    spaceFull: (id: string) => full.has(id),
    viewedSpace: () => spaces[spaces.length - 1],
    updateSpace: (id: unknown, patch: { hire: Record<string, unknown> }) => {
      const space = spaces.find((s) => s.id === id);
      if (!space) throw new HireError('That space is gone. Pick another one.');
      space.hire = { ...space.hire, ...patch.hire };
      return space;
    },
    queueView: () => [{ ticketKey: 'jira:ENG-9', summary: 'Dark mode' }],
    pamOpened: () => void pamOpened++,
    resolveWorker: (ref: string) => [pam, ada].find((a) => a.id === ref || a.name === ref) ?? `No worker called ${ref}.`,
    sendMessage: async (id: string, text: string, uploads?: unknown, origin?: unknown) => {
      origins.push(origin);
      sent.push({ id, text, ...(uploads ? { attachments: uploads } : {}) });
    },
    answerPermission: async (id: string, requestId: string, allow: boolean, scope?: unknown, origin?: unknown) => {
      origins.push(origin);
      scopes.push(scope);
      answers.push({ id, requestId, allow });
      ada.pendingPermission = null;
    },
    hire: async (req: Record<string, unknown>) => {
      hires.push(req);
      if (req.task === 'full') throw new HireError('All desks are taken.', 'queued');
      return agent('Grace', { ticketKey: String(req.ticketKey ?? 'ASK-5') });
    },
    setPrWatch: async (id: string, on: boolean) => {
      if (id !== 'a-ada') throw new HireError('Pam has no PR of their own to watch.');
      watches.push({ id, on });
    },
    fire: async (id: string, opts: { removeWorktree: boolean }) => {
      if (id === 'pam') throw new HireError('Pam is the permanent secretary and cannot be fired.');
      fired.push({ id, ...opts });
    },
    // Like the office: a plan it refuses is refused at once, and setting up the worktree takes its time.
    startWork: async (id: string, choice?: Partial<WorkerSetup>) => {
      if (id === 'pam') throw new HireError('Pam delegates work and never creates a worktree.');
      plans.push({ id, approve: true, ...(choice ? { choice } : {}) });
      // Never settles, like a setup slower than the phone will wait.
      await new Promise(() => {});
    },
    declineWork: (id: string) => void plans.push({ id, approve: false }),
    markDone: async (id: string) => {
      if (id === 'pam') throw new HireError('Pam stays at reception and delegates work instead of being marked done.');
      panel.push({ id, action: 'markDone' });
      await new Promise(() => {});
    },
    requestReview: async (id: string): Promise<unknown> => {
      if (id === 'pam') throw new HireError('Pam does not need review.');
      panel.push({ id, action: 'requestReview' });
      setup.bus.emit({ type: 'agent.created', agent: agent('Lu', { id: 'r-lu', reviewingId: id }) });
      return new Promise(() => {});
    },
    openPr: async (id: string) => {
      if (id === 'pam') throw new HireError('Pam already has a PR.');
      panel.push({ id, action: 'openPr' });
      await new Promise(() => {});
    },
    newConversation: async (id: string) => {
      if (id === 'pam') throw new HireError('Pam is busy.');
      panel.push({ id, action: 'newChat' });
    },
    stop: async (id: string) => void panel.push({ id, action: 'stop' }),
    resume: async (id: string) => void panel.push({ id, action: 'resume' }),
    limits: { reviewEnabled: true },
    answerQuestion: async (id: string, requestId: string, picked: unknown) => {
      questionAnswers.push({ id, requestId, picked });
      ada.pendingQuestion = null;
    },
  };
  const messages = [message(1, 'you', 'Fix the login page'), message(2, 'tool', 'Bash: npm test'), message(3, 'agent', 'Done, PR is up.')];
  const board = [
    { key: 'github:acme/app#12', source: 'github', summary: 'Login page crashes', status: 'Open', url: null, repo: '/code/app', assignees: [], assignedToMe: true },
    { key: 'jira:ENG-4', source: 'jira', summary: 'Billing export', status: 'To do', url: null, repo: null, assignees: [], assignedToMe: false },
  ] as never[];
  const repoChoices = [{ name: 'app', path: '/code/app', baseBranch: 'main', isDefault: true }];
  const personas = [{ id: 'qa', name: 'QA', description: 'Writes tests' }] as never[];
  const codexMenu = { models: [{ value: null, label: 'Default' }, { value: 'gpt-5.5', label: 'GPT-5.5' }], efforts: [{ value: 'high', label: 'High' }] };
  const runners: Record<string, RunnerHealth> = {
    claude: { status: 'ok', error: null, version: '2.1.0' },
    acp: { status: 'error', error: 'Not signed in', version: null },
    copilot: { status: 'ok', error: null, version: '1.0.0' },
    codex: { status: 'ok', error: null, version: '0.9.0', modelMenu: codexMenu },
  };
  // As Settings saved them; Claude Code's built-in is Opus at Medium.
  const setups: Partial<Record<string, RunnerSetup>> = { claude: { model: 'opus', effort: 'medium' } };
  const read: number[] = [];
  const listMessages = (conversationId: number) => {
    read.push(conversationId);
    return messages;
  };
  // GitHub is the tracker chosen in Settings.
  const health: Pick<Health, 'factory' | 'tracker' | 'trackers' | 'runners'> = {
    factory: 'disabled',
    tracker: { id: 'github', status: 'error', error: 'rate limited', lastPoll: null },
    trackers: {
      jira: { id: 'jira', status: 'ok', error: null, lastPoll: null },
      linear: { id: 'linear', status: 'unconfigured', error: null, lastPoll: null },
      github: { id: 'github', status: 'error', error: 'rate limited', lastPoll: null },
    },
    runners,
  };
  // As the Mac's Classic list reads them: from the whole history.
  const lastSaidIn = (conversationId: number) => (conversationId === 7 ? (lastSaid(messages).get('a-ada') ?? '') : '');
  const bridge = new RemoteBridge(setup.bus, { listMessages, lastSaidIn, listTickets: () => board }, access as never, setup.adapter, {
    repos: async () => repoChoices,
    personas: () => personas,
    health: () => health,
    enabledRunners: () => ['claude', 'acp', 'codex'],
    defaultRunner: () => 'codex',
    defaultPermission: () => 'standard',
    autoApprove: () => settings.autoApprove,
    runnerDefault: (id) => setups[id] ?? { model: null, effort: null },
    workersSort: () => settings.workersSort,
    steppingAway: () => settings.steppingAway,
    // As the office's own does: the first start kept, and every window and phone told.
    setSteppingAway: (on) => {
      settings.steppingAway = on ? (settings.steppingAway ?? '2026-12-04T09:00:00.000Z') : null;
      setup.bus.emit({ type: 'steppingAway', since: settings.steppingAway });
      return settings.steppingAway;
    },
  });
  bridge.start();
  const phone = await approvedPhone(setup);
  return { ...setup, bridge, phone, health, board, ada, pam, floor, pamOpened: () => pamOpened, setups, settings, messages, read, sent, origins, answers, scopes, questionAnswers, hires, watches, fired, plans, panel, access, runners, spaces, full, repoChoices };
}

describe('the phone bridge', () => {
  it('lists the workers, not Pam, with what each is doing and who needs you', async () => {
    const { phone, ada } = await office();
    ada.pendingPermission = request('r1');
    const id = await phone.request('workers.list');
    const { result } = await phone.answer(id);
    assert.deepEqual(result, {
      workers: [{ id: 'a-ada', name: 'Ada', status: 'working', ticket: 'acme/app#12', title: 'Fix the login page', doing: 'Running the tests', line: 'Running the tests', needsYou: true, prUrl: null, prWatch: null, fire: { worktree: false, canDelete: false }, actions: { ticketUrl: null, newChat: true, stop: true, retry: false, markDone: false, prUrl: null, requestReview: false, reviewAgain: false, openPr: false }, reviewingId: null, helpingId: null, helperMode: null, space: { id: 'main', name: 'Main' } }],
      queue: [{ ticket: 'ENG-9', summary: 'Dark mode' }],
      pam: 'pam',
      pamWorker: { id: 'pam', name: 'Pam', status: 'working', ticket: 'acme/app#12', title: 'Fix the login page', doing: 'Running the tests', line: 'Running the tests', needsYou: false, prUrl: null, prWatch: null, fire: null, actions: { ticketUrl: null, newChat: true, stop: true, retry: false, markDone: false, prUrl: null, requestReview: false, reviewAgain: false, openPr: false }, reviewingId: null, helpingId: null, helperMode: null },
      spaces: [{ id: 'main', name: 'Main', full: false }],
      classicStyle: 'standard',
      classicStyleAt: 0,
    });
  });

  it("gives each row the Classic list's line: an idle worker's last words, else what they are doing", async () => {
    const { phone, ada, messages } = await office();
    messages.push(message(4, 'agent', '## **PR is up**, checks are green\nMore below'));
    ada.status = 'idle';
    let { result } = await phone.answer(await phone.request('workers.list'));
    assert.equal(result.workers[0].line, 'PR is up, checks are green');
    // A reply that is only a picture leaves the words before it.
    messages.push(message(5, 'agent', ''));
    ({ result } = await phone.answer(await phone.request('workers.list')));
    assert.equal(result.workers[0].line, 'PR is up, checks are green');
    ada.status = 'working';
    ({ result } = await phone.answer(await phone.request('workers.list')));
    assert.equal(result.workers[0].line, 'Running the tests');
    // A thread's worker has no row, so no line.
    ({ result } = await phone.answer(await phone.request('worker.messages', { id: 'a-ada' })));
    assert.equal(result.worker.line, undefined);
  });

  it('says the Classic style picked on the Mac in the list', async () => {
    const { phone, adapter } = await office();
    adapter.setClassicStyle('ide');
    const { result } = await phone.answer(await phone.request('workers.list'));
    assert.equal(result.classicStyle, 'ide');
    assert.equal(result.classicStyleAt, adapter.classicStyle.at);
  });

  it("sends Pam's live status and whether she needs you, apart from the workers", async () => {
    const { phone, pam } = await office();
    pam.status = 'needs_you';
    pam.bubblePlain = 'Which repo?';
    const { result } = await phone.answer(await phone.request('workers.list'));
    assert.equal(result.pamWorker.status, 'needs_you');
    assert.equal(result.pamWorker.needsYou, true);
    assert.equal(result.pamWorker.doing, 'Which repo?');
    assert.deepEqual(result.workers.map((w: { id: string }) => w.id), ['a-ada']);
  });

  it("shows a worker's thread: their messages and yours, without tool steps", async () => {
    const { phone } = await office();
    const id = await phone.request('worker.messages', { id: 'a-ada', limit: 50 });
    const { result } = await phone.answer(id);
    assert.deepEqual(result.messages.map((m: { role: string; text: string }) => [m.role, m.text]), [
      ['you', 'Fix the login page'],
      ['agent', 'Done, PR is up.'],
    ]);
    const gone = await phone.request('worker.messages', { id: 'a-nobody' });
    assert.equal((await phone.answer(gone)).error, 'That worker has left the office.');
  });

  it('sends a message to a worker, and says when it cannot', async () => {
    const { phone, sent } = await office();
    const id = await phone.request('worker.message', { id: 'a-ada', text: 'Go with option 2' });
    assert.deepEqual(await phone.answer(id), { id, result: { ok: true } });
    assert.deepEqual(sent, [{ id: 'a-ada', text: 'Go with option 2' }]);
    const nobody = await phone.request('worker.message', { id: 'a-nobody', text: 'hi' });
    assert.equal((await phone.answer(nobody)).error, 'No worker called a-nobody.');
  });

  it('sends files with a message, or on their own, and says the Mac takes them', async () => {
    const { phone, sent } = await office();
    const shot = { name: 'shot.jpg', mimeType: 'image/jpeg', data: 'aGk=' };
    await phone.answer(await phone.request('worker.message', { id: 'a-ada', text: 'See this', attachments: [shot] }));
    await phone.answer(await phone.request('worker.message', { id: 'a-ada', text: '', attachments: [shot] }));
    assert.deepEqual(sent, [
      { id: 'a-ada', text: 'See this', attachments: [shot] },
      { id: 'a-ada', text: '', attachments: [shot] },
    ]);
    const empty = await phone.request('worker.message', { id: 'a-ada', text: ' ', attachments: [] });
    assert.equal((await phone.answer(empty)).error, 'Type a message first.');
    assert.equal((await phone.answer(await phone.request('worker.messages', { id: 'a-ada' }))).result.attachments, true);
  });

  it('sends a long message whole', async () => {
    const { phone, messages } = await office();
    const long = 'x'.repeat(10_000);
    messages.push(message(4, 'agent', long));
    const { result } = await phone.answer(await phone.request('worker.messages', { id: 'a-ada' }));
    assert.equal(result.messages.at(-1).text, long);
  });

  it("sends Pam's feedback draft with its message", async () => {
    const { phone, messages } = await office();
    const feedback = { kind: 'feature' as const, title: 'Dark mode', problem: 'Too bright.', wanted: 'A dark look.', version: '0.16.1', runner: 'Codex', macos: '15.4' };
    messages.push({ ...message(4, 'agent', 'Feedback draft: Dark mode'), feedback });
    const { result } = await phone.answer(await phone.request('worker.messages', { id: 'a-ada' }));
    assert.deepEqual(result.messages.at(-1).feedback, feedback);
    assert.equal(result.messages.at(-2).feedback, undefined);
  });

  it('stands in a notice for a single message too big for the relay, and keeps the rest', async () => {
    const { phone, messages } = await office();
    messages.push(message(4, 'agent', 'x'.repeat(310_000)));
    const { result } = await phone.answer(await phone.request('worker.messages', { id: 'a-ada' }));
    assert.deepEqual(result.messages.map((m: { id: number; text: string }) => [m.id, m.text]), [
      [1, 'Fix the login page'],
      [3, 'Done, PR is up.'],
      [4, 'This message is too long to show on the phone. Read it on your Mac.'],
    ]);
  });

  it('drops the oldest messages of a thread too big for the relay, and cuts none', async () => {
    const { phone, messages } = await office();
    messages.splice(0, messages.length, ...Array.from({ length: 6 }, (_, i) => message(i + 1, 'agent', `${i + 1}`.repeat(100_000))));
    const { result } = await phone.answer(await phone.request('worker.messages', { id: 'a-ada' }));
    assert.deepEqual(result.messages.map((m: { id: number; text: string }) => [m.id, m.text.length]), [
      [4, 100_000],
      [5, 100_000],
      [6, 100_000],
    ]);
  });

  it('tells the phone when a worker changed', async () => {
    const { phone, bus } = await office();
    bus.emit({ type: 'agent.status', agentId: 'a-ada', status: 'needs_you', lastError: null });
    bus.emit({ type: 'agent.message', message: message(4, 'agent', 'QUESTION: which one?') });
    await new Promise((resolve) => setTimeout(resolve, 500));
    // Two changes close together reach the phone as one.
    assert.deepEqual(await phone.inbox(), [{ event: 'worker.changed', id: 'a-ada' }]);
  });

  it('tells the phone while a worker keeps changing, rather than once they stop', async () => {
    const { phone, bus } = await office();
    for (let i = 0; i < 4; i++) {
      bus.emit({ type: 'agent.bubble', agentId: 'a-ada', bubble: `step ${i}`, plain: null });
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    assert.deepEqual(await phone.inbox(), [{ event: 'worker.changed', id: 'a-ada' }]);
  });

  it('tells the phone when what a worker is doing changed, and not when only the tool step did', async () => {
    const { phone, bus } = await office();
    bus.emit({ type: 'agent.bubble', agentId: 'a-ada', bubble: 'Read login.ts', plain: 'Reading the code' });
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.deepEqual(await phone.inbox(), [{ event: 'worker.changed', id: 'a-ada' }]);
    bus.emit({ type: 'agent.bubble', agentId: 'a-ada', bubble: 'Read session.ts', plain: 'Reading the code' });
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.deepEqual(await phone.inbox(), []);
    bus.emit({ type: 'agent.bubble', agentId: 'a-ada', bubble: 'Running the tests', plain: null });
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.deepEqual(await phone.inbox(), [{ event: 'worker.changed', id: 'a-ada' }]);
  });
});

describe('pictures', () => {
  const shot = { name: 'login.png', mimeType: 'image/png', size: 0, file: '1-ab-login.png' };

  it("lists a message's pictures by name, type and size, and not their bytes", async () => {
    const { phone, messages } = await office();
    messages.push({ ...message(4, 'agent', ''), attachments: [shot, { name: 'notes.txt', mimeType: 'text/plain', size: 3, file: '1-cd-notes.txt' }] });
    const { result } = await phone.answer(await phone.request('worker.messages', { id: 'a-ada' }));
    assert.deepEqual(result.messages.at(-1).images, [{ file: '1-ab-login.png', name: 'login.png', mimeType: 'image/png', size: 0 }]);
    assert.equal(result.messages[0].images, undefined);
    // Other files are listed by name, so a message of files alone is not an empty bubble.
    assert.deepEqual(result.messages.at(-1).files, [{ name: 'notes.txt', mimeType: 'text/plain', size: 3 }]);
    assert.equal(result.messages[0].files, undefined);
  });

  it('sends one picture shrunk to fit the relay', async () => {
    const { phone } = await office();
    mkdirSync(uploadsDir('a-ada'), { recursive: true });
    const big = testPng(3000, 2000);
    writeFileSync(join(uploadsDir('a-ada'), shot.file), big);
    const { result } = await phone.answer(await phone.request('worker.image', { id: 'a-ada', file: shot.file }));
    assert.equal(result.mimeType, 'image/jpeg');
    const bytes = Buffer.from(result.data, 'base64');
    assert.ok(bytes.length <= 220 * 1024 && bytes.length < big.length);
    const { width, height } = await sharp(bytes).metadata();
    assert.ok(width <= 1600 && height <= 1600, `${width}x${height}`);
  });

  it("refuses a file outside that worker's chat, or one that is not a picture", async () => {
    const { phone } = await office();
    mkdirSync(uploadsDir('a-ada'), { recursive: true });
    writeFileSync(join(uploadsDir('a-ada'), '1-cd-notes.txt'), 'hi');
    for (const file of ['../a-pam/1-ab-login.png', '1-cd-notes.txt', 'missing.png', 42]) {
      const { error } = await phone.answer(await phone.request('worker.image', { id: 'a-ada', file }));
      assert.equal(error, 'That picture is not in this chat.');
    }
  });
});

describe('Watch PR', () => {
  it("offers the switch on a worker with a PR of its own, with how the checks are going", async () => {
    const { phone, ada } = await office();
    Object.assign(ada, { prUrl: 'https://github.com/acme/app/pull/12', branch: 'fix-login', reviewingId: null, prOwned: false });
    const unchecked = (await phone.answer(await phone.request('worker.messages', { id: 'a-ada' }))).result.worker.prWatch;
    assert.equal(unchecked, null);
    ada.prOwned = true;
    const off = (await phone.answer(await phone.request('worker.messages', { id: 'a-ada' }))).result.worker.prWatch;
    assert.deepEqual(off, { on: false, line: null });
    ada.prWatch = { on: true, checking: true, lastCheckedAt: null, lastResult: null };
    const on = (await phone.answer(await phone.request('worker.messages', { id: 'a-ada' }))).result.worker.prWatch;
    assert.deepEqual(on, { on: true, line: 'Checking PR #12 for comments, conflicts and failed checks…' });
  });

  it('turns it on and off from the phone, and says when it cannot', async () => {
    const { phone, watches } = await office();
    assert.deepEqual((await phone.answer(await phone.request('worker.prWatch', { id: 'a-ada', on: true }))).result, { ok: true });
    assert.deepEqual((await phone.answer(await phone.request('worker.prWatch', { id: 'a-ada', on: false }))).result, { ok: true });
    assert.equal((await phone.answer(await phone.request('worker.prWatch', { id: 'pam', on: true }))).error, 'Pam has no PR of their own to watch.');
    assert.deepEqual(watches, [{ id: 'a-ada', on: true }, { id: 'a-ada', on: false }]);
  });

  it('tells the phone when the watch changed, and not for every other update', async () => {
    const { phone, bus, ada } = await office();
    bus.emit({ type: 'agent.updated', agent: { ...ada, prWatch: { on: true, checking: true, lastCheckedAt: null, lastResult: null } } });
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.deepEqual(await phone.inbox(), [{ event: 'worker.changed', id: 'a-ada' }]);
    bus.emit({ type: 'agent.updated', agent: { ...ada, bubble: 'Reading', prWatch: { on: true, checking: true, lastCheckedAt: null, lastResult: null } } });
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.deepEqual(await phone.inbox(), []);
  });
});

describe('Start work', () => {
  it("puts a worker's plan on its thread, after anything else it is waiting on", async () => {
    const { phone, ada } = await office();
    Object.assign(ada, { workPlan: 'Add a retry to the login call.', baseBranch: 'main' });
    const decision = async () => (await phone.answer(await phone.request('worker.messages', { id: 'a-ada' }))).result.decision;
    const { permission, ...card } = await decision();
    assert.deepEqual(card, { kind: 'plan', title: 'Ada wants to start work', plan: 'Add a retry to the login call.', baseBranch: 'main' });
    assert.equal(permission.picked, ada.permission);
    ada.pendingPermission = request('r1');
    assert.equal((await decision()).kind, 'permission');
  });

  it('starts work or holds off from the phone, without waiting on the worktree', async () => {
    const { phone, plans } = await office();
    // The phone gives up after 20s; the worktree can take longer, so the answer must not wait on it.
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error('waited on the worktree')), 2_000)));
    const started = await Promise.race([phone.answer(await phone.request('worker.startWork', { id: 'a-ada', approve: true })), late]).finally(() => clearTimeout(timer));
    assert.deepEqual((started as { result: unknown }).result, { ok: true });
    assert.deepEqual((await phone.answer(await phone.request('worker.startWork', { id: 'a-ada', approve: false }))).result, { ok: true });
    assert.deepEqual(plans, [{ id: 'a-ada', approve: true }, { id: 'a-ada', approve: false }]);
  });

  it("offers the models and efforts of the worker's own agent, starting on what the plan recommends, as the Mac's box does", async () => {
    const { phone, ada } = await office();
    Object.assign(ada, { workPlan: 'Add a retry.', baseBranch: 'main', runnerMode: 'claude', chosenModel: 'sonnet', effort: 'high', workSetup: { model: 'opus', effort: 'xhigh' } });
    const setup = async () => (await phone.answer(await phone.request('worker.messages', { id: 'a-ada' }))).result.decision.setup;
    const got = await setup();
    assert.deepEqual(got.picked, { model: 'opus', effort: 'xhigh' });
    assert.deepEqual(got.recommended, { model: 'opus', effort: 'xhigh' });
    assert.deepEqual(got.noEffort, ['haiku']);
    assert.ok(got.models.some((m: { value: string }) => m.value === 'sonnet'));
    assert.ok(got.efforts.some((e: { value: string }) => e.value === 'xhigh'));
    // With no recommendation, it starts on what the worker runs on.
    ada.workSetup = null;
    assert.deepEqual((await setup()).picked, { model: 'sonnet', effort: 'high' });
    assert.equal((await setup()).recommended, null);
    // On Codex, its own menu, without the Default the box never offers.
    Object.assign(ada, { runnerMode: 'codex', chosenModel: null, effort: null });
    assert.deepEqual((await setup()).models, [{ value: 'gpt-5.5', label: 'GPT-5.5' }]);
  });

  it('starts work on the model and effort picked, and leaves an older phone’s start to the worker’s own', async () => {
    const { phone, plans } = await office();
    await phone.answer(await phone.request('worker.startWork', { id: 'a-ada', approve: true, model: 'sonnet', effort: 'max' }));
    await phone.answer(await phone.request('worker.startWork', { id: 'a-ada', approve: true }));
    assert.deepEqual(plans, [{ id: 'a-ada', approve: true, choice: { model: 'sonnet', effort: 'max' } }, { id: 'a-ada', approve: true }]);
    assert.equal((await phone.answer(await phone.request('worker.startWork', { id: 'a-ada', approve: true, model: 4 }))).error, 'The model and effort must be text.');
  });

  it('offers the permission levels, starting on the one the plan recommends, else the worker’s own', async () => {
    const { phone, ada } = await office();
    Object.assign(ada, { workPlan: 'Add a retry.', baseBranch: 'main', runnerMode: 'claude', permission: 'standard', workSetup: { model: null, effort: null, permission: 'auto' } });
    const permission = async () => (await phone.answer(await phone.request('worker.messages', { id: 'a-ada' }))).result.decision.permission;
    const got = await permission();
    assert.deepEqual(got.levels.map((l: { value: string }) => l.value), ['ask', 'standard', 'auto']);
    assert.ok(got.levels.every((l: { hint: string }) => l.hint));
    assert.equal(got.picked, 'auto');
    assert.equal(got.recommended, 'auto');
    // A recommendation of no model the agent offers is none on the model pickers.
    assert.equal((await phone.answer(await phone.request('worker.messages', { id: 'a-ada' }))).result.decision.setup.recommended, null);
    ada.workSetup = null;
    assert.deepEqual(await permission(), { ...got, picked: 'standard', recommended: null });
  });

  it('offers no permission level while auto mode overrides them all, so Start work keeps the worker’s own', async () => {
    const { phone, ada, settings } = await office();
    Object.assign(ada, { workPlan: 'Add a retry.', baseBranch: 'main', runnerMode: 'claude' });
    settings.autoApprove = true;
    const decision = (await phone.answer(await phone.request('worker.messages', { id: 'a-ada' }))).result.decision;
    assert.equal(decision.kind, 'plan');
    assert.equal(decision.permission, undefined);
    assert.ok(decision.setup.models.length);
  });

  it('starts work on the permission picked, and refuses one that is not a level', async () => {
    const { phone, plans } = await office();
    await phone.answer(await phone.request('worker.startWork', { id: 'a-ada', approve: true, permission: 'ask' }));
    await phone.answer(await phone.request('worker.startWork', { id: 'a-ada', approve: true, model: 'opus', effort: 'high', permission: 'auto' }));
    assert.deepEqual(plans, [
      { id: 'a-ada', approve: true, choice: { permission: 'ask' } },
      { id: 'a-ada', approve: true, choice: { model: 'opus', effort: 'high', permission: 'auto' } },
    ]);
    assert.equal((await phone.answer(await phone.request('worker.startWork', { id: 'a-ada', approve: true, permission: 'yolo' }))).error, 'That is not a permission level.');
  });

  it('says why the office will not start', async () => {
    const { phone, plans } = await office();
    assert.equal((await phone.answer(await phone.request('worker.startWork', { id: 'pam', approve: true }))).error, 'Pam delegates work and never creates a worktree.');
    assert.equal((await phone.answer(await phone.request('worker.startWork', { id: 'a-ada' }))).error, 'Say whether to start work.');
    assert.deepEqual(plans, []);
  });

  it("puts the last reply's suggestions on its thread, and tells the phone when they come", async () => {
    const { phone, bus, ada } = await office();
    const thread = async () => (await phone.answer(await phone.request('worker.messages', { id: 'a-ada' }))).result;
    assert.deepEqual((await thread()).suggestions, []);
    bus.emit({ type: 'agent.updated', agent: { ...ada } });
    await new Promise((resolve) => setTimeout(resolve, 500));
    await phone.inbox();
    // They arrive in an update after the turn's status, so only the update can tell the phone.
    ada.suggestions = ['Hire a worker', 'Add to backlog'];
    assert.deepEqual((await thread()).suggestions, ['Hire a worker', 'Add to backlog']);
    bus.emit({ type: 'agent.updated', agent: { ...ada } });
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.deepEqual(await phone.inbox(), [{ event: 'worker.changed', id: 'a-ada' }]);
  });

  it('tells the phone when a plan comes or goes', async () => {
    const { phone, bus, ada } = await office();
    bus.emit({ type: 'agent.updated', agent: { ...ada, workPlan: 'Add a retry.' } });
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.deepEqual(await phone.inbox(), [{ event: 'worker.changed', id: 'a-ada' }]);
    bus.emit({ type: 'agent.updated', agent: { ...ada, workPlan: null } });
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.deepEqual(await phone.inbox(), [{ event: 'worker.changed', id: 'a-ada' }]);
  });
});

describe("the worker panel's buttons", () => {
  const panelOffice: PhoneOffice = { tickets: [{ key: 'github:acme/app#12', url: 'https://github.com/acme/app/issues/12' }], agents: [], reviewEnabled: true, spaces: [] };
  const pr = 'https://github.com/acme/app/pull/3';
  const actions = (patch: Partial<Agent>, office: Partial<PhoneOffice> = {}) => phoneActions(agent('Ada', patch), { ...panelOffice, ...office });
  const pick = ({ requestReview, reviewAgain, openPr }: PhoneActions) => ({ requestReview, reviewAgain, openPr });

  it("links the ticket only when it is on the board with an address, as the Mac's Open ticket does", () => {
    assert.equal(actions({}).ticketUrl, 'https://github.com/acme/app/issues/12');
    assert.equal(actions({ ticketKey: 'ASK-5' }).ticketUrl, null);
    assert.equal(actions({}, { tickets: [{ key: 'github:acme/app#12', url: null }] }).ticketUrl, null);
  });

  it('offers New chat until the worker is being marked done', () => {
    assert.equal(actions({}).newChat, true);
    assert.equal(actions({ closing: true }).newChat, false);
  });

  it('offers Stop while a turn is running or waiting on an answer, as the Mac does', () => {
    assert.equal(actions({ status: 'working' }).stop, true);
    assert.equal(actions({ status: 'idle', pendingPermission: request('r1') }).stop, true);
    assert.equal(actions({ status: 'idle', pendingQuestion: { id: 'q1' } as never }).stop, true);
    assert.equal(actions({ status: 'idle' }).stop, false);
    assert.equal(actions({ status: 'working', closing: true }).stop, false);
  });

  it('offers Retry on a worker that hit an error, as the Mac does', () => {
    assert.equal(actions({ status: 'error' }).retry, true);
    for (const status of ['idle', 'working', 'needs_you'] as const) assert.equal(actions({ status }).retry, false);
    assert.equal(actions({ status: 'error', closing: true }).retry, false);
  });

  it('offers Mark done on a PR that is up or merged, and not while in review or already being marked done', () => {
    assert.equal(actions({ status: 'review', prUrl: pr }).markDone, true);
    assert.equal(actions({ status: 'pr_merged', prUrl: pr }).markDone, true);
    for (const status of ['awaiting_review', 'in_review', 'idle', 'working'] as const) assert.equal(actions({ status, prUrl: pr }).markDone, false);
    assert.equal(actions({ status: 'review', closing: true }).markDone, false);
    assert.equal(actions({ status: 'review', builtInPam: true }).markDone, false);
  });

  it('links the PR while it is up, waiting for review or in it', () => {
    const own = { prUrl: pr, branch: 'fix-login', prOwned: true };
    for (const status of ['review', 'pr_merged', 'awaiting_review', 'in_review'] as const) assert.equal(actions({ status, ...own }).prUrl, pr);
    assert.equal(actions({ status: 'working', ...own }).prUrl, null);
    assert.equal(actions({ status: 'review', ...own, prUrl: null }).prUrl, null);
    assert.equal(actions({ status: 'review', ...own, closing: true }).prUrl, pr);
  });

  it('does not link a PR the worker only mentioned: no branch, a branch the PR is not on, or reviewing someone else', () => {
    assert.equal(actions({ status: 'review', prUrl: pr, branch: null, prOwned: false }).prUrl, null);
    assert.equal(actions({ status: 'review', prUrl: pr, branch: 'feat-login', prOwned: false }).prUrl, null);
    assert.equal(actions({ status: 'review', prUrl: pr, branch: 'feat-login' }).prUrl, null);
    assert.equal(actions({ status: 'review', prUrl: pr, branch: 'fix-login', prOwned: true, reviewingId: 'a-bo' }).prUrl, null);
  });

  it('offers Request review on finished work with a branch, with no reviewer, and only with reviews on in Settings', () => {
    assert.equal(actions({ status: 'idle', branch: 'fix-login' }).requestReview, true);
    assert.equal(actions({ status: 'review', branch: 'fix-login' }).requestReview, true);
    assert.equal(actions({ status: 'working', branch: 'fix-login' }).requestReview, false);
    assert.equal(actions({ status: 'idle', branch: null }).requestReview, false);
    assert.equal(actions({ status: 'idle', branch: 'fix-login' }, { reviewEnabled: false }).requestReview, false);
    assert.equal(actions({ status: 'idle', branch: 'fix-login', closing: true }).requestReview, false);
    const reviewer = agent('Lu', { id: 'r-lu', reviewingId: 'a-ada' });
    assert.equal(actions({ status: 'review', branch: 'fix-login', reviewerId: 'r-lu' }, { agents: [reviewer] }).requestReview, false);
    assert.equal(actions({ status: 'review', branch: 'fix-login', reviewerId: 'r-lu' }).requestReview, true);
    assert.equal(actions({ status: 'idle', branch: 'fix-login', reviewingId: 'a-bob' }).requestReview, false);
  });

  it('offers Request review and Open the PR under the last message when the review stopped before the PR (ASK-284)', () => {
    const stopped = { status: 'needs_you', branch: 'fix-login', reviewStopped: true } as const;
    assert.deepEqual(pick(actions(stopped)), { requestReview: true, reviewAgain: true, openPr: true });
    assert.deepEqual(pick(actions(stopped, { reviewEnabled: false })), { requestReview: false, reviewAgain: false, openPr: true });
    assert.deepEqual(pick(actions({ ...stopped, reviewStopped: false })), { requestReview: false, reviewAgain: false, openPr: false });
    assert.deepEqual(pick(actions({ ...stopped, prUrl: pr })), { requestReview: false, reviewAgain: false, openPr: false });
    assert.deepEqual(pick(actions({ ...stopped, status: 'working' })), { requestReview: false, reviewAgain: false, openPr: false });
    assert.deepEqual(pick(actions({ ...stopped, closing: true })), { requestReview: false, reviewAgain: false, openPr: false });
  });

  it('starts a new chat from the phone, and says when the office will not', async () => {
    const { phone, panel } = await office();
    assert.deepEqual((await phone.answer(await phone.request('worker.newChat', { id: 'a-ada' }))).result, { ok: true });
    assert.equal((await phone.answer(await phone.request('worker.newChat', { id: 'pam' }))).error, 'Pam is busy.');
    assert.equal((await phone.answer(await phone.request('worker.newChat', { id: 'a-gone' }))).error, 'That worker has left the office.');
    assert.deepEqual(panel, [{ id: 'a-ada', action: 'newChat' }]);
  });

  it('stops a turn from the phone, and refuses a worker who has left', async () => {
    const { phone, panel } = await office();
    assert.deepEqual((await phone.answer(await phone.request('worker.stop', { id: 'a-ada' }))).result, { ok: true });
    assert.equal((await phone.answer(await phone.request('worker.stop', { id: 'a-gone' }))).error, 'That worker has left the office.');
    assert.deepEqual(panel, [{ id: 'a-ada', action: 'stop' }]);
  });

  it('retries from the phone without waiting on the CLI to start, once at a time, and says when the office will not', async () => {
    const { phone, panel, access } = await office();
    let started = () => {};
    access.resume = async (id: string) => {
      if (id === 'pam') throw new HireError('Pam is being marked done.');
      panel.push({ id, action: 'resume' });
      await new Promise<void>((resolve) => (started = resolve));
    };
    assert.deepEqual((await phone.answer(await phone.request('worker.retry', { id: 'a-ada' }))).result, { ok: true });
    assert.deepEqual((await phone.answer(await phone.request('worker.retry', { id: 'a-ada' }))).result, { ok: true });
    assert.deepEqual(panel, [{ id: 'a-ada', action: 'resume' }]);
    started();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual((await phone.answer(await phone.request('worker.retry', { id: 'a-ada' }))).result, { ok: true });
    assert.deepEqual(panel, [{ id: 'a-ada', action: 'resume' }, { id: 'a-ada', action: 'resume' }]);
    assert.equal((await phone.answer(await phone.request('worker.retry', { id: 'pam' }))).error, 'Pam is being marked done.');
    assert.equal((await phone.answer(await phone.request('worker.retry', { id: 'a-gone' }))).error, 'That worker has left the office.');
  });

  it('marks done and requests a review from the phone without waiting on the work, and says when the office will not', async () => {
    const { phone, panel } = await office();
    for (const method of ['worker.markDone', 'worker.requestReview']) {
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`${method} waited on the work`)), 2_000)));
      const got = await Promise.race([phone.answer(await phone.request(method, { id: 'a-ada' })), late]).finally(() => clearTimeout(timer));
      assert.deepEqual((got as { result: unknown }).result, { ok: true });
    }
    assert.equal((await phone.answer(await phone.request('worker.markDone', { id: 'pam' }))).error, 'Pam stays at reception and delegates work instead of being marked done.');
    assert.equal((await phone.answer(await phone.request('worker.requestReview', { id: 'pam' }))).error, 'Pam does not need review.');
    assert.deepEqual(panel, [{ id: 'a-ada', action: 'markDone' }, { id: 'a-ada', action: 'requestReview' }]);
  });

  it('asks for the PR from the phone without waiting on the worker, and says when the office will not (ASK-284)', async () => {
    const { phone, panel } = await office();
    assert.deepEqual((await phone.answer(await phone.request('worker.openPr', { id: 'a-ada' }))).result, { ok: true });
    assert.equal((await phone.answer(await phone.request('worker.openPr', { id: 'pam' }))).error, 'Pam already has a PR.');
    assert.equal((await phone.answer(await phone.request('worker.openPr', { id: 'a-gone' }))).error, 'That worker has left the office.');
    assert.deepEqual(panel, [{ id: 'a-ada', action: 'openPr' }]);
  });

  it('says why a review did not start when the office fails after a while, rather than that it was requested', async () => {
    const { phone, access } = await office();
    access.requestReview = async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      throw new HireError('Codex is not signed in.');
    };
    assert.equal((await phone.answer(await phone.request('worker.requestReview', { id: 'a-ada' }))).error, 'Codex is not signed in.');
  });

  it('says a review was requested once the office queues it for a free reviewer', async () => {
    const { phone, access } = await office();
    access.requestReview = async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return null;
    };
    assert.deepEqual((await phone.answer(await phone.request('worker.requestReview', { id: 'a-ada' }))).result, { ok: true });
  });

  it('tells the phone when a reviewer comes, Mark done starts or a new chat opens', async () => {
    const { phone, bus, ada } = await office();
    for (const patch of [{ reviewerId: 'r-lu' }, { closing: true }, { conversationId: 8 }]) {
      bus.emit({ type: 'agent.updated', agent: { ...ada } });
      await new Promise((resolve) => setTimeout(resolve, 500));
      await phone.inbox();
      bus.emit({ type: 'agent.updated', agent: { ...ada, ...patch } });
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.deepEqual(await phone.inbox(), [{ event: 'worker.changed', id: 'a-ada' }], JSON.stringify(patch));
    }
  });
});

describe('Fire', () => {
  it('offers to delete a worktree the office made, and not one it adopted or while being marked done', async () => {
    const { phone, ada } = await office();
    const offer = async () => (await phone.answer(await phone.request('worker.messages', { id: 'a-ada' }))).result.worker.fire;
    Object.assign(ada, { repoPath: '/code/app', branch: 'fix-login' });
    assert.deepEqual(await offer(), { worktree: true, canDelete: true });
    ada.adopted = true;
    assert.deepEqual(await offer(), { worktree: true, canDelete: false });
    ada.closing = true;
    assert.equal(await offer(), null);
  });

  it('offers a helper plain Fire, as the office decides what becomes of its worktree', async () => {
    const { phone, ada } = await office();
    Object.assign(ada, { repoPath: '/code/app', branch: 'fix-login-ben', helpingId: 'a-ava', helperMode: 'split' });
    const worker = (await phone.answer(await phone.request('worker.messages', { id: 'a-ada' }))).result.worker;
    assert.deepEqual(worker.fire, { worktree: false, canDelete: false });
    assert.deepEqual([worker.helpingId, worker.helperMode], ['a-ava', 'split']);
  });

  it('fires from the phone, keeping or deleting the worktree', async () => {
    const { phone, fired } = await office();
    assert.deepEqual((await phone.answer(await phone.request('worker.fire', { id: 'a-ada', removeWorktree: false }))).result, { ok: true });
    assert.deepEqual((await phone.answer(await phone.request('worker.fire', { id: 'a-ada', removeWorktree: true }))).result, { ok: true });
    assert.deepEqual(fired, [{ id: 'a-ada', removeWorktree: false }, { id: 'a-ada', removeWorktree: true }]);
  });

  it('refuses Pam, and a worker who has left', async () => {
    const { phone, fired } = await office();
    assert.equal((await phone.answer(await phone.request('worker.fire', { id: 'pam', removeWorktree: false }))).error, 'Pam is the permanent secretary and cannot be fired.');
    assert.equal((await phone.answer(await phone.request('worker.fire', { id: 'a-gone', removeWorktree: false }))).error, 'That worker has left the office.');
    assert.deepEqual(fired, []);
  });
});

describe('first answer wins', () => {
  it('approves from the phone when nobody answered yet', async () => {
    const { phone, ada, answers } = await office();
    ada.pendingPermission = request('r1');
    const id = await phone.request('decision.answer', { workerId: 'a-ada', requestId: 'r1', allow: true });
    assert.deepEqual(await phone.answer(id), { id, result: { text: 'Approved' } });
    assert.deepEqual(answers, [{ id: 'a-ada', requestId: 'r1', allow: true }]);
  });

  it("marks the phone's messages and answers as from the phone, so usage counts them once", async () => {
    const { phone, ada, origins } = await office();
    await phone.answer(await phone.request('worker.message', { id: 'a-ada', text: 'Go' }));
    await phone.answer(await phone.request('pam.message', { text: 'Status?' }));
    ada.pendingPermission = request('r1');
    await phone.answer(await phone.request('decision.answer', { workerId: 'a-ada', requestId: 'r1', allow: false }));
    assert.deepEqual(origins, ['phone', 'phone', 'phone']);
  });

  it("approves for the session when the phone asks to, and once otherwise, as an older Mac would", async () => {
    const { phone, ada, scopes } = await office();
    ada.pendingPermission = request('r1');
    const id = await phone.request('decision.answer', { workerId: 'a-ada', requestId: 'r1', allow: true, scope: 'session' });
    assert.deepEqual(await phone.answer(id), { id, result: { text: 'Approved for this session' } });
    ada.pendingPermission = request('r2');
    await phone.answer(await phone.request('decision.answer', { workerId: 'a-ada', requestId: 'r2', allow: true }));
    ada.pendingPermission = request('r3');
    await phone.answer(await phone.request('decision.answer', { workerId: 'a-ada', requestId: 'r3', allow: false, scope: 'session' }));
    assert.deepEqual(scopes, ['session', 'once', 'once']);
  });

  it('turns the phone down when the Mac answered first', async () => {
    const { phone, ada, answers } = await office();
    ada.pendingPermission = request('r1');
    // Answered on the Mac: the request is gone.
    ada.pendingPermission = null;
    const id = await phone.request('decision.answer', { workerId: 'a-ada', requestId: 'r1', allow: false });
    assert.deepEqual(await phone.answer(id), { id, result: { text: 'Already answered on the Mac.' } });
    assert.deepEqual(answers, []);
  });

  it('answers only once when the phone presses twice', async () => {
    const { phone, ada, answers } = await office();
    ada.pendingPermission = request('r1');
    await phone.answer(await phone.request('decision.answer', { workerId: 'a-ada', requestId: 'r1', allow: true }));
    const again = await phone.request('decision.answer', { workerId: 'a-ada', requestId: 'r1', allow: true });
    assert.equal((await phone.answer(again)).result.text, 'Already answered on the Mac.');
    assert.equal(answers.length, 1);
    await settle();
  });
});

const question = (id: string) => ({
  id,
  title: 'Which database?',
  questions: [{ key: 'q', header: null, text: 'Which database?', multiple: false, options: [{ value: 'pg', label: 'Postgres', description: null }], otherKey: null }],
  createdAt: '2026-11-07T00:00:00Z',
});

describe('decision cards', () => {
  it("puts a pending request on the worker's thread, plain words first", async () => {
    const { phone, ada } = await office();
    ada.pendingPermission = { ...request('r1'), plain: 'Install the zod package' };
    const { result } = await phone.answer(await phone.request('worker.messages', { id: 'a-ada' }));
    assert.deepEqual(result.decision, { kind: 'permission', requestId: 'r1', title: 'Install the zod package', detail: 'npm install zod' });
  });

  it('says what "Yes, this session" would cover, when it is offered', async () => {
    const { phone, ada } = await office();
    ada.pendingPermission = { ...request('r1'), sessionRule: { key: 'shell:npm install', label: 'npm install' } };
    const { result } = await phone.answer(await phone.request('worker.messages', { id: 'a-ada' }));
    assert.equal(result.decision.sessionLabel, 'npm install');
  });

  it('answers a question from the phone, unless the Mac got there first', async () => {
    const { phone, ada, questionAnswers } = await office();
    ada.pendingQuestion = question('q1');
    const { result } = await phone.answer(await phone.request('worker.messages', { id: 'a-ada' }));
    assert.equal(result.decision.kind, 'question');
    const picked = { q: { picks: ['pg'] } };
    const id = await phone.request('question.answer', { workerId: 'a-ada', requestId: 'q1', answers: picked });
    assert.deepEqual((await phone.answer(id)).result, { text: 'Answered' });
    assert.deepEqual(questionAnswers, [{ id: 'a-ada', requestId: 'q1', picked }]);
    const late = await phone.request('question.answer', { workerId: 'a-ada', requestId: 'q1', answers: picked });
    assert.deepEqual((await phone.answer(late)).result, { text: 'Already answered on the Mac.' });
  });
});

describe('pushes', () => {
  it('pushes the kind of thing that happened and who to open, and nothing of what it was', async () => {
    const { bus, relay, ada } = await office();
    relay.take('push');
    ada.pendingPermission = request('r1');
    bus.toast('Ada needs you: npm install zod', 'needs_you', 'a-ada');
    ada.pendingPermission = null;
    ada.pendingQuestion = question('q1');
    bus.toast('Ada has a question: Which database?', 'needs_you', 'a-ada');
    ada.pendingQuestion = null;
    bus.toast('Ada has a plan and wants to start work.', 'needs_you', 'a-ada');
    bus.emit({ type: 'agent.status', agentId: 'a-ada', status: 'done', lastError: null });
    bus.emit({ type: 'agent.status', agentId: 'a-ada', status: 'error', lastError: 'git push failed: secret-token' });
    bus.toast('Pam needs you', 'needs_you', 'pam');
    bus.toast('Shipped!', 'info', 'a-ada');
    await settle();
    const pushes = relay.take('push');
    assert.deepEqual(pushes, [
      { t: 'push', kind: 'approval', worker: 'a-ada' },
      { t: 'push', kind: 'question', worker: 'a-ada' },
      { t: 'push', kind: 'needs_you', worker: 'a-ada' },
      { t: 'push', kind: 'done', worker: 'a-ada' },
      { t: 'push', kind: 'error', worker: 'a-ada' },
    ]);
    // The worker's id, never their name or what they said.
    assert.doesNotMatch(JSON.stringify(pushes), /Ada|zod|database|secret/);
  });
});

describe('goals (issue #72)', () => {
  it('says where the goals stand, or one goal, read only, and refuses a goal id that is not a whole number', async () => {
    const { phone } = await office();
    const ask = async (params: Record<string, unknown>) => phone.answer(await phone.request('goals.status', params));
    assert.deepEqual((await ask({})).result, { text: 'Mission 3: Dark mode (Running, 1 of 2 finished)' });
    assert.deepEqual((await ask({ id: null })).result, { text: 'Mission 3: Dark mode (Running, 1 of 2 finished)' });
    assert.deepEqual((await ask({ id: 3 })).result, { text: 'Mission 3: Dark mode (Running, 1 of 2 finished)\n1. Tokens [web, S]: Merged' });
    for (const id of ['3', 2.5, true, [3], { id: 3 }]) assert.equal((await ask({ id })).error, "A mission's number is a whole number.", JSON.stringify(id));
    assert.equal((await ask({ id: 99 })).error, 'No mission 99 is in this office.');
  });
});

describe('tickets and hiring', () => {
  it('lists the board, narrowed by a search, with who is on each', async () => {
    const { phone } = await office();
    const { result } = await phone.answer(await phone.request('tickets.list', { query: 'login' }));
    assert.equal(result.total, 1);
    assert.deepEqual(result.sources, ['jira', 'github']);
    assert.deepEqual(result.tickets[0], { key: 'github:acme/app#12', ticket: 'acme/app#12', source: 'github', summary: 'Login page crashes', status: 'Open', url: null, repo: '/code/app', worker: 'Ada' });
  });

  it("shows one tracker at a time, starting on the one chosen in Settings, as the computer's board does", async () => {
    const { phone, health, board } = await office();
    health.factory = 'ok';
    health.trackers.jira.status = 'disabled';
    health.trackers.github.status = 'ok';
    board.push({ key: '8090:WO-7', source: '8090', summary: 'Onboarding flow', status: 'Open', url: null, repo: null, assignees: [], assignedToMe: false } as never);
    const list = async (params: Record<string, unknown>) => (await phone.answer(await phone.request('tickets.list', params))).result;

    const start = await list({});
    assert.deepEqual(start.sources, ['github', '8090']);
    assert.equal(start.source, 'github');
    assert.deepEqual(start.tickets.map((t: { key: string }) => t.key), ['github:acme/app#12']);

    const factory = await list({ source: '8090' });
    assert.equal(factory.source, '8090');
    assert.deepEqual(factory.tickets.map((t: { key: string }) => t.key), ['8090:WO-7']);

    // A tracker that is not connected, or not one at all, shows the one chosen in Settings.
    for (const source of ['jira', 'trello', 7]) assert.equal((await list({ source })).source, 'github');

    // No source, picked for a space that keeps no tickets, lists none.
    const none = await list({ source: 'none' });
    assert.equal(none.source, null);
    assert.equal(none.total, 0);
    assert.deepEqual(none.tickets, []);
  });

  it('sends the newest 50 tickets, newest first, however the board is ordered', async () => {
    const { phone, health, board } = await office();
    health.trackers.jira.status = 'ok';
    const tickets = Array.from({ length: 60 }, (_, i) => ({ key: `jira:MP-${i + 1}`, source: 'jira', summary: `Ticket ${i + 1}`, status: 'Open', url: null, repo: null, assignees: [], assignedToMe: false }));
    tickets.sort((x, y) => Number(x.key.endsWith('7')) - Number(y.key.endsWith('7')) || x.key.localeCompare(y.key));
    board.splice(0, board.length, ...(tickets as never[]));
    const { result } = await phone.answer(await phone.request('tickets.list', { source: 'jira' }));
    assert.equal(result.total, 60);
    assert.deepEqual(result.tickets.map((t: { ticket: string }) => t.ticket), Array.from({ length: 50 }, (_, i) => `MP-${60 - i}`));
  });

  it("leaves out a tracker whose sign-in lapsed, and the tickets it left on the board", async () => {
    const { phone, health, board } = await office();
    health.factory = 'unconfigured';
    health.trackers.jira.status = 'disabled';
    health.trackers.github.status = 'ok';
    board.push({ key: '8090:WO-7', source: '8090', summary: 'Onboarding flow', status: 'Open', url: null, repo: null, assignees: [], assignedToMe: false } as never);
    const { result } = await phone.answer(await phone.request('tickets.list', {}));
    assert.deepEqual(result.sources, ['github']);
    assert.deepEqual(result.tickets.map((t: { key: string }) => t.key), ['github:acme/app#12']);
  });

  it('offers the repos, personas and ready agents the hire panel does, and says it can discuss', async () => {
    const { phone } = await office();
    const { result } = await phone.answer(await phone.request('hire.options'));
    const { runners, ...rest } = result;
    assert.deepEqual(rest, {
      repos: [{ name: 'app', path: '/code/app', isDefault: true }],
      personas: [{ id: 'qa', name: 'QA', description: 'Writes tests' }],
      runnersChecking: false,
      discuss: true,
      attachments: true,
      spaces: [{ id: 'main', name: 'Main', full: false, hire: {} }],
      viewedSpace: 'main',
      permissions: PERMISSION_LEVELS.map(({ value, label, hint }) => ({ value, label, hint })),
      permission: 'standard',
      autoApprove: false,
    });
    // Cursor is on but not signed in, and Copilot is ready but off.
    assert.deepEqual(
      runners.map((r: { id: string; isDefault: boolean }) => [r.id, r.isDefault]),
      [
        ['claude', false],
        ['codex', true],
      ],
    );
    assert.deepEqual(runners[0].models[0], { value: 'fable', label: 'Fable' });
    assert.equal(runners[0].efforts.length, 5);
    assert.deepEqual(runners[1], { id: 'codex', name: 'Codex', isDefault: true, models: [{ value: 'gpt-5.5', label: 'GPT-5.5' }], efforts: [{ value: 'high', label: 'High' }], model: 'gpt-5.5', effort: 'high' });
  });

  it('says when auto mode is on, so the hire form hides the permission level it overrides', async () => {
    const { phone, settings } = await office();
    settings.autoApprove = true;
    assert.equal((await phone.answer(await phone.request('hire.options'))).result.autoApprove, true);
  });

  it('says the model and effort each agent starts on, as the Mac’s hire card shows, never a default (ASK-238)', async () => {
    const { phone, setups, runners } = await office();
    const starts = async () => {
      const { result } = await phone.answer(await phone.request('hire.options'));
      return result.runners.map((r: { id: string; model?: string; effort?: string }) => [r.id, r.model, r.effort]);
    };
    assert.deepEqual(await starts(), [
      ['claude', 'opus', 'medium'],
      ['codex', 'gpt-5.5', 'high'],
    ]);
    // Picked in Settings; Haiku has no effort, so the phone shows the agent's starting one, which the hire leaves off.
    setups.claude = { model: 'sonnet', effort: 'xhigh' };
    assert.deepEqual((await starts())[0], ['claude', 'sonnet', 'xhigh']);
    setups.claude = { model: 'haiku', effort: null };
    assert.deepEqual((await starts())[0], ['claude', 'haiku', 'medium']);
    // One the menu does not list still shows, as the Mac's card shows it, and hires.
    setups.codex = { model: 'gpt-4', effort: 'max' };
    assert.deepEqual((await starts())[1], ['codex', 'gpt-4', 'max']);
    // With nothing in Settings, what the agent's session started on, listed or not.
    setups.codex = { model: null, effort: null };
    runners.codex = { ...runners.codex!, modelMenu: { ...runners.codex!.modelMenu!, startedOn: { model: 'gpt-6-luna', effort: 'xhigh' } } };
    assert.deepEqual((await starts())[1], ['codex', 'gpt-6-luna', 'xhigh']);
  });

  it('hires on a model and effort the menu does not list when they are what the agent starts on (ASK-238)', async () => {
    const { phone, hires, setups } = await office();
    setups.codex = { model: 'gpt-4', effort: 'max' };
    await phone.answer(await phone.request('worker.hire', { ask: 'Tidy up', runner: 'codex', model: 'gpt-4', effort: 'max' }));
    assert.deepEqual(hires, [{ task: 'Tidy up', runner: 'codex', model: 'gpt-4', effort: 'max' }]);
    const other = await phone.request('worker.hire', { ask: 'Tidy up', runner: 'codex', model: 'gpt-3' });
    assert.equal((await phone.answer(other)).error, 'Codex does not offer that model.');
  });

  it('says while an agent that is on is still being checked, and leaves it off the list until it is ready', async () => {
    const { phone, runners } = await office();
    runners.acp = { status: 'checking', error: null, version: null };
    const { result } = await phone.answer(await phone.request('hire.options'));
    assert.equal(result.runnersChecking, true);
    assert.deepEqual(
      result.runners.map((r: { id: string }) => r.id),
      ['claude', 'codex'],
    );
  });

  it('hires on the agent, model and effort picked', async () => {
    const { phone, hires } = await office();
    await phone.answer(await phone.request('worker.hire', { ask: 'Tidy up', runner: 'codex', model: 'gpt-5.5', effort: 'high' }));
    await phone.answer(await phone.request('worker.hire', { ask: 'Tidy up', runner: 'claude' }));
    // With no agent named, the model is the default agent's, Codex here.
    await phone.answer(await phone.request('worker.hire', { ask: 'Tidy up', model: 'gpt-5.5' }));
    assert.deepEqual(hires, [
      { task: 'Tidy up', runner: 'codex', model: 'gpt-5.5', effort: 'high' },
      { task: 'Tidy up', runner: 'claude' },
      { task: 'Tidy up', model: 'gpt-5.5' },
    ]);
  });

  it('hires on the permission level picked, and refuses one the Mac does not know', async () => {
    const { phone, hires } = await office();
    await phone.answer(await phone.request('worker.hire', { ask: 'Tidy up', permission: 'auto' }));
    await phone.answer(await phone.request('worker.hire', { ask: 'Tidy up' }));
    const odd = await phone.request('worker.hire', { ask: 'Tidy up', permission: 'everything' });
    assert.equal((await phone.answer(odd)).error, 'That permission level is not one the Mac knows.');
    // With none picked, the Mac starts the hire on its own default.
    assert.deepEqual(hires, [{ task: 'Tidy up', permission: 'auto' }, { task: 'Tidy up' }]);
  });

  it('refuses an agent that is off or not ready, or a model it does not offer', async () => {
    const { phone, hires } = await office();
    const off = await phone.request('worker.hire', { ask: 'Tidy up', runner: 'copilot' });
    assert.equal((await phone.answer(off)).error, 'That agent is not ready on this Mac.');
    const signedOut = await phone.request('worker.hire', { ask: 'Tidy up', runner: 'acp' });
    assert.equal((await phone.answer(signedOut)).error, 'That agent is not ready on this Mac.');
    const model = await phone.request('worker.hire', { ask: 'Tidy up', runner: 'codex', model: 'opus' });
    assert.equal((await phone.answer(model)).error, 'Codex does not offer that model.');
    const effort = await phone.request('worker.hire', { ask: 'Tidy up', runner: 'codex', effort: 'max' });
    assert.equal((await phone.answer(effort)).error, 'Codex does not offer that effort.');
    const unnamed = await phone.request('worker.hire', { ask: 'Tidy up', model: 'opus' });
    assert.equal((await phone.answer(unnamed)).error, 'Codex does not offer that model.');
    assert.deepEqual(hires, []);
  });

  it('hires against a ticket in a repo, as a persona', async () => {
    const { phone, hires } = await office();
    const id = await phone.request('worker.hire', { ticket: 'jira:ENG-4', repo: '/code/app', persona: 'qa' });
    assert.deepEqual((await phone.answer(id)).result, { text: 'Grace was hired for ENG-4.', workerId: 'a-grace' });
    assert.deepEqual(hires, [{ ticketKey: 'jira:ENG-4', repo: '/code/app', persona: 'qa' }]);
  });

  it('hires with files, as the hire panel does', async () => {
    const { phone, hires } = await office();
    const brief = { name: 'brief.txt', mimeType: 'text/plain', data: 'aGk=' };
    await phone.answer(await phone.request('worker.hire', { ask: 'Tidy up', attachments: [brief] }));
    await phone.answer(await phone.request('worker.hire', { ask: 'Tidy up', attachments: [] }));
    assert.deepEqual(hires, [{ task: 'Tidy up', attachments: [brief] }, { task: 'Tidy up' }]);
  });

  it('hires to discuss first, for a ticket or a written ask', async () => {
    const { phone, hires } = await office();
    await phone.answer(await phone.request('worker.hire', { ticket: 'jira:ENG-4', discuss: true }));
    await phone.answer(await phone.request('worker.hire', { ask: 'Tidy up', discuss: true }));
    await phone.answer(await phone.request('worker.hire', { ask: 'Tidy up' }));
    assert.deepEqual(hires, [{ ticketKey: 'jira:ENG-4', discuss: true }, { task: 'Tidy up', discuss: true }, { task: 'Tidy up' }]);
  });

  it('hires for a written ask, and counts a queued hire as done', async () => {
    const { phone, hires } = await office();
    const queued = await phone.request('worker.hire', { ask: 'full' });
    assert.deepEqual((await phone.answer(queued)).result, { text: 'The ask is queued, and starts when a desk frees up.', workerId: null });
    assert.deepEqual(hires, [{ task: 'full' }]);
  });

  it('lists the spaces, with which are full, and the space each worker is in', async () => {
    const { phone, ada, spaces, full } = await office();
    spaces.push({ id: 's-billing', name: 'Billing', style: 'future', sort: 1 });
    full.add('s-billing');
    ada.spaceId = 's-billing';
    const { result } = await phone.answer(await phone.request('workers.list'));
    assert.deepEqual(result.spaces, [{ id: 'main', name: 'Main', full: false }, { id: 's-billing', name: 'Billing', full: true }]);
    assert.deepEqual(result.workers[0].space, { id: 's-billing', name: 'Billing' });
    assert.equal('space' in result.pamWorker, false);
  });

  it('hires into the space picked, or leaves it to the Mac without one', async () => {
    const { phone, hires, spaces } = await office();
    spaces.push({ id: 's-billing', name: 'Billing', style: null, sort: 1 });
    await phone.answer(await phone.request('worker.hire', { ask: 'Tidy up', space: 's-billing' }));
    await phone.answer(await phone.request('worker.hire', { ask: 'Tidy up' }));
    assert.deepEqual(hires, [{ task: 'Tidy up', spaceId: 's-billing' }, { task: 'Tidy up' }]);
  });

  it('refuses a space that is gone or full', async () => {
    const { phone, hires, spaces, full } = await office();
    spaces.push({ id: 's-billing', name: 'Billing', style: null, sort: 1 });
    full.add('s-billing');
    assert.equal((await phone.answer(await phone.request('worker.hire', { ask: 'Tidy up', space: 's-gone' }))).error, 'That space is gone.');
    assert.equal((await phone.answer(await phone.request('worker.hire', { ask: 'Tidy up', space: 's-billing' }))).error, 'Billing is full.');
    assert.deepEqual(hires, []);
  });

  it('offers each space with the agent and repo last used there, and the one last viewed on the Mac', async () => {
    const { phone, spaces, full } = await office();
    spaces.push({ id: 's-billing', name: 'Billing', style: null, sort: 1, hire: { filterSource: 'github', filterMine: true, runner: 'claude', model: 'opus', effort: 'high', repo: '/code/app', extraRepos: ['/code/lib'] } as never });
    full.add('s-billing');
    const { result } = await phone.answer(await phone.request('hire.options'));
    assert.deepEqual(result.spaces, [
      { id: 'main', name: 'Main', full: false, hire: {} },
      // The phone has no ticket filters, so it is not sent them.
      // Nor a model or effort an older office saved: each hire starts on the defaults (ASK-226).
      { id: 's-billing', name: 'Billing', full: true, hire: { runner: 'claude', repo: '/code/app', extraRepos: ['/code/lib'] } },
    ]);
    assert.equal(result.viewedSpace, 's-billing');
  });

  it('saves the agent and repo picked on the phone as the space’s, and nothing else, not even a model or effort', async () => {
    const { phone, spaces } = await office();
    assert.deepEqual((await phone.answer(await phone.request('space.hire', { space: 'main', runner: 'codex', model: 'gpt-5.5', effort: 'high', filterMine: true }))).result, { ok: true });
    assert.deepEqual(spaces[0]!.hire, { runner: 'codex' });
    await phone.answer(await phone.request('space.hire', { space: 'main', repo: '/code/app' }));
    assert.deepEqual(spaces[0]!.hire, { runner: 'codex', repo: '/code/app' });
    assert.equal((await phone.answer(await phone.request('space.hire', { space: 's-gone', runner: 'codex' }))).error, 'That space is gone. Pick another one.');
  });

  it('tells the phone when a worker moves to another space, or the spaces change', async () => {
    const { phone, bus, ada } = await office();
    bus.emit({ type: 'agent.updated', agent: ada });
    await new Promise((resolve) => setTimeout(resolve, 500));
    await phone.inbox();
    bus.emit({ type: 'agent.updated', agent: { ...ada, spaceId: 's-billing' } });
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.deepEqual(await phone.inbox(), [{ event: 'worker.changed', id: 'a-ada' }]);
    bus.emit({ type: 'spaces.updated', spaces: [] });
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.deepEqual(await phone.inbox(), [{ event: 'worker.changed', id: 'pam' }]);
  });

  it("lists the workers in the Mac's Workers order", async () => {
    const { phone, floor, ada, settings } = await office();
    ada.createdAt = '2026-11-02T00:00:00Z';
    const grace = agent('Grace', { createdAt: '2026-11-01T00:00:00Z' });
    const lin = agent('Lin', { createdAt: '2026-11-03T00:00:00Z', status: 'needs_you' });
    floor.push(lin, grace);
    const order = async () => ((await phone.answer(await phone.request('workers.list'))).result as { workers: Array<{ id: string }> }).workers.map((w) => w.id);
    assert.deepEqual(await order(), ['a-grace', 'a-ada', 'a-lin']);
    settings.workersSort = 'newest';
    assert.deepEqual(await order(), ['a-lin', 'a-ada', 'a-grace']);
    settings.workersSort = 'needs_you';
    assert.deepEqual(await order(), ['a-lin', 'a-grace', 'a-ada']);
  });

  it('reloads the Workers list when the Mac picks another order, not for every snapshot', async () => {
    const { phone, bus, settings } = await office();
    await phone.answer(await phone.request('workers.list'));
    const snapshot = (workersSort: WorkersSort) => ({ type: 'snapshot', snapshot: { workersSort } }) as never;
    bus.emit(snapshot('oldest'));
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.deepEqual(await phone.inbox(), []);
    settings.workersSort = 'newest';
    bus.emit(snapshot('newest'));
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.deepEqual(await phone.inbox(), [{ event: 'worker.changed', id: 'pam' }]);
  });

  it('does not reload the Workers list for a hire setting saved in a space', async () => {
    const { phone, bus } = await office();
    const main = { id: 'main', name: 'Main', style: null, sort: 0 };
    bus.emit({ type: 'spaces.updated', spaces: [main] });
    await new Promise((resolve) => setTimeout(resolve, 500));
    await phone.inbox();
    bus.emit({ type: 'spaces.updated', spaces: [{ ...main, hire: { filterMine: true } }] });
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.deepEqual(await phone.inbox(), []);
  });

  it('hires with the repos the space reads beside its repo, only ones on this Mac', async () => {
    const { phone, hires, repoChoices } = await office();
    repoChoices.push({ name: 'lib', path: '/code/lib', baseBranch: 'main', isDefault: false });
    await phone.answer(await phone.request('worker.hire', { ask: 'Tidy up', repo: '/code/app', extraRepos: ['/code/lib', '/code/app', '/etc', 7] }));
    await phone.answer(await phone.request('worker.hire', { ask: 'Tidy up', extraRepos: ['/code/lib'] }));
    assert.deepEqual(hires, [{ task: 'Tidy up', repo: '/code/app', extraRepos: ['/code/lib'] }, { task: 'Tidy up' }]);
  });

  it('refuses a folder the picker did not offer, or a hire with nothing to do', async () => {
    const { phone, hires } = await office();
    const elsewhere = await phone.request('worker.hire', { ask: 'Tidy up', repo: '/etc' });
    assert.equal((await phone.answer(elsewhere)).error, 'That repo is not on this Mac.');
    const empty = await phone.request('worker.hire', {});
    assert.equal((await phone.answer(empty)).error, 'Pick a ticket or write what to do.');
    assert.deepEqual(hires, []);
  });
});

describe("Pam's chat", () => {
  it("opens Pam's conversation, with what she is waiting on you for", async () => {
    const { phone, pam, pamOpened } = await office();
    pam.pendingPermission = request('r2');
    const { result } = await phone.answer(await phone.request('worker.messages', { id: 'pam' }));
    assert.equal(result.worker.name, 'Pam');
    // Opening her chat on the phone reads the note she left (issue #602).
    assert.equal(pamOpened(), 1);
    assert.deepEqual(result.messages.map((m: { text: string }) => m.text), ['Fix the login page', 'Done, PR is up.']);
    assert.equal(result.decision.requestId, 'r2');
  });

  it('sends Pam a message as if typed on the Mac', async () => {
    const { phone, sent } = await office();
    const id = await phone.request('worker.message', { id: 'pam', text: '  What shipped today? ' });
    assert.deepEqual((await phone.answer(id)).result, { ok: true });
    assert.deepEqual(sent, [{ id: 'pam', text: 'What shipped today?' }]);
  });

  it("still takes an older phone's Pam box message", async () => {
    const { phone, sent } = await office();
    const id = await phone.request('pam.message', { text: '  What shipped today? ' });
    assert.deepEqual((await phone.answer(id)).result, { ok: true });
    assert.deepEqual(sent, [{ id: 'pam', text: 'What shipped today?' }]);
    const empty = await phone.request('pam.message', { text: ' ' });
    assert.equal((await phone.answer(empty)).error, 'Type a message for Pam first.');
    const shot = { name: 'shot.jpg', mimeType: 'image/jpeg', data: 'aGk=' };
    await phone.answer(await phone.request('pam.message', { text: '', attachments: [shot] }));
    assert.deepEqual(sent.at(-1), { id: 'pam', text: '', attachments: [shot] });
  });

  it('tells the phone when Pam changed', async () => {
    const { phone, bus } = await office();
    bus.emit({ type: 'agent.status', agentId: 'pam', status: 'working', lastError: null });
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.deepEqual(await phone.inbox(), [{ event: 'worker.changed', id: 'pam' }]);
  });

  it('opens her new chat after she is switched to another agent', async () => {
    const { phone, bus, pam, read } = await office();
    // A switch starts a new conversation on the new agent.
    Object.assign(pam, { runnerMode: 'codex', conversationId: pam.conversationId + 1 });
    bus.emit({ type: 'agent.updated', agent: pam });
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.deepEqual(await phone.inbox(), [{ event: 'worker.changed', id: 'pam' }]);
    await phone.answer(await phone.request('worker.messages', { id: 'pam' }));
    assert.equal(read.at(-1), pam.conversationId);
  });
});

describe('Stepping away', () => {
  it('says whether it is on, and turns it on and off from the phone', async () => {
    const { phone, settings } = await office();
    assert.deepEqual((await phone.answer(await phone.request('steppingAway.get'))).result, { since: null });
    assert.deepEqual((await phone.answer(await phone.request('steppingAway.set', { on: true }))).result, { since: '2026-12-04T09:00:00.000Z' });
    assert.deepEqual((await phone.answer(await phone.request('steppingAway.get'))).result, { since: '2026-12-04T09:00:00.000Z' });
    assert.deepEqual((await phone.answer(await phone.request('steppingAway.set', { on: false }))).result, { since: null });
    assert.equal(settings.steppingAway, null);
  });

  it('refuses a request that does not say on or off, and leaves it as it was', async () => {
    const { phone, settings } = await office();
    for (const params of [{}, { on: 'yes' }, { on: 1 }]) {
      assert.equal((await phone.answer(await phone.request('steppingAway.set', params))).error, 'Say whether to keep your Mac awake.');
    }
    assert.equal(settings.steppingAway, null);
  });

  it('tells the phone when it was turned on or off, here or on the Mac', async () => {
    const { phone, bus } = await office();
    bus.emit({ type: 'steppingAway', since: '2026-12-04T09:00:00.000Z' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(await phone.inbox(), [{ event: 'steppingAway.changed', since: '2026-12-04T09:00:00.000Z' }]);
    bus.emit({ type: 'steppingAway', since: null });
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(await phone.inbox(), [{ event: 'steppingAway.changed', since: null }]);
  });
});
