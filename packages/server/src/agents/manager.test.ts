import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it, mock } from 'node:test';
import { EventBus } from '../bus.js';
import { DEFAULT_CONFIG, setActiveUsername } from '../config.js';
import { openDb, Repositories } from '../db/index.js';
import type { Game } from '../game/index.js';
import { autoWorkerName, CLAUDE_MODEL_MENU, INTER_WORKER_LIMITS, isMidTurn, MAX_SPACES, type Agent, type ServerEvent, type BackgroundAgent, type Memory, type ModelMenu, type PreviewState, type QuestionAnswers, type QuestionRequest, type RunnerMode, type SlashCommand, type Ticket, type WorkerSetup, canWatchPr, prWatchLine, reviewActions, viewPrUrl } from '../protocol.js';
import type { WorkSources } from '../sources/work-source.js';
import { makePermissionRequest, NO_WORKTREE_YET, sessionRuleForToolCall, type RunnerEvent } from './events.js';
import { AgentManager, type JobEvent, checkPersonas, checkSetup, CODEX_QUESTIONS, HireError, MESSAGE_LINKS, namedModels, officeToolName, PAM_BRIEF, PAM_ID, PLAIN_AUDIENCE, personaName, PR_STUDY_CHIP, prFixMessage, REVIEWER_TASK } from './manager.js';
import { CHECKPOINT_PROMPT, COMPACT_PROMPT } from './compact.js';
import { officeSecrets } from '../secrets.js';
import { CLI_SHAPES, type CliShape } from './process-tree.js';
import { AcpRunner, claudeAgent } from './acp-runner.js';
import { GitHubNoAnswer } from './pr-watcher.js';
import { BaseRunner, type RunnerOptions, type RunnerProbe } from './runner.js';
import { SecretStore } from '../secrets.js';
import { DriveError, NO_DESKTOP, OffAppError, type DriveAsk, type DriveResult } from '../preview-drive.js';
import { MASK } from '../skills/mcp.js';
import { osVersion } from '../tracking/error-signature.js';
import { PUSH_RECALL } from '../memory/brief.js';

class FakeRunner extends BaseRunner {
  readonly mode: RunnerMode = 'acp';
  readonly answers: Array<{ requestId: string; allow: boolean }> = [];
  readonly prompts: string[] = [];
  readonly questionAnswers: Array<{ requestId: string; answers: QuestionAnswers | null }> = [];
  readonly applied: WorkerSetup[] = [];
  startMenu: ModelMenu | null = null;
  applyError: Error | null = null;
  /** What Check status finds, or what probing throws. */
  found: RunnerProbe | Error = { alive: true, pid: null, answering: 'yes' };
  /** Agents its CLI has sent off. */
  helpers: BackgroundAgent[] = [];
  /** Whether its CLI says it is holding the turn for them. */
  waiting = false;
  starts = 0;
  disposes = 0;

  override get backgroundAgents(): BackgroundAgent[] {
    return this.helpers;
  }

  override get waitingOnAgents(): boolean {
    return this.waiting;
  }

  override async probe(): Promise<RunnerProbe> {
    if (this.found instanceof Error) throw this.found;
    return this.found;
  }

  override async start(): Promise<void> {
    this.starts++;
    this._started = true;
    if (this.startMenu) this.setMenu(this.startMenu);
  }
  override async applySetup(setup: WorkerSetup): Promise<void> {
    this.applied.push(setup);
    if (this.applyError) throw this.applyError;
    await super.applySetup(setup);
  }
  override async prompt(text: string): Promise<void> {
    this.prompts.push(text);
  }
  cancels = 0;
  override async cancel(): Promise<void> {
    this.cancels++;
    this._busy = false;
  }
  override async dispose(): Promise<void> {
    this.disposes++;
  }

  override async answerPermission(requestId: string, allow: boolean): Promise<void> {
    this.answers.push({ requestId, allow });
    this.emit({ kind: 'permission_resolved', requestId });
  }

  override async answerQuestion(requestId: string, answers: QuestionAnswers | null): Promise<void> {
    this.questionAnswers.push({ requestId, answers });
    this.emit({ kind: 'question_resolved', requestId });
  }

  /** Sends an event in the middle of a turn, as a real runner does. */
  send(event: RunnerEvent): void {
    this._busy = event.kind !== 'turn_end';
    this.emit(event);
  }

  /** Reports the slash commands its session offers, as a real runner does on start. */
  offer(commands: SlashCommand[]): void {
    this.setCommands(commands);
  }

  /** Sends an event that arrives after the turn has ended. */
  late(event: RunnerEvent): void {
    this._busy = false;
    this.emit(event);
  }
}

/**
 * Seated workers whose runners are fakes, plus every request the panel was
 * shown. The first worker's handles are spread on top for the common case.
 */
function office(names = ['Ada'], opts: { autoApprove?: boolean; adopted?: boolean } = {}) {
  const repos = new Repositories(openDb(':memory:'));
  const bus = new EventBus();
  const shown: Array<string | null> = [];
  bus.subscribe((e) => {
    if (e.type === 'agent.permission') shown.push(e.request?.title ?? null);
  });
  const game = { onAnswer() {} } as unknown as Game;
  // A copy, because turning auto mode on writes to it.
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.agents.autoApprove = opts.autoApprove ?? false;
  const manager = new AgentManager(cfg, repos, {} as WorkSources, bus, game);

  const ids = names.map((name, i) => {
    const record = seated(name, i);
    record.adopted = opts.adopted ?? false;
    repos.insertAgent(record);
    return record.id;
  });
  manager.restoreFromDb();

  const workers = ids.map((id) => {
    const runner = new FakeRunner({ worktreePath: '/tmp/agent-office-test' });
    const live = manager['live'].get(id)!;
    live.runner = runner;
    manager['wire'](live);
    const view = () => manager.listAgents().find((a) => a.id === id)!;
    return { id, runner, view };
  });

  const said = () => repos.listMessages(0).map((m) => m.text);
  const transcript = () => repos.listMessages(0).map((m) => ({ role: m.role, text: m.text }));
  return { manager, shown, workers, said, transcript, ...workers[0]! };
}

function seated(name: string, deskIndex: number): Agent {
  return {
    id: `a-${name.toLowerCase()}`,
    builtInPam: false,
    ticketKey: `ASK-${deskIndex + 1}`,
    ticketSummary: 'test',
    name,
    deskIndex,
    spaceId: 'main',
    status: 'working',
    bubble: '',
    repoPath: null,
    worktreePath: '/tmp/agent-office-test',
    branch: null,
    baseBranch: null,
    chatId: null,
    prUrl: null,
    runnerMode: 'acp',
    model: null,
    adopted: false,
    kind: 'ticket',
    workPlan: null,
    permission: 'standard',
    chosenModel: null,
    effort: null,
    look: { hair: 'crop', hat: 'none', face: 'none', outfit: 'tee', shirtColor: null, hairColor: null },
    persona: null,
    instructions: null,
    pendingPermission: null,
    pendingQuestion: null,
    suggestions: [],
    grants: [],
    conversationId: 0,
    conversations: [],
    queuedMessages: 0,
    waitingMessages: [],
    sessionLive: false,
    runningSince: null,
    activity: 'idle',
    lastError: null,
    createdAt: new Date().toISOString(),
    endedAt: null,
  };
}

const shell = (command: string, rule: { key: string; label: string } | null = null) =>
  makePermissionRequest({ title: `\`${command}\``, rule });

describe('permission requests that arrive together', () => {
  it('asks about each in turn and answers every one', async () => {
    const { manager, runner, view, shown, id } = office();
    const status = shell('git status -sb; test -f "$(git rev-parse --git-path MERGE_HEAD)"');
    const pr = shell('gh pr view 3203 --json mergeable');

    runner.send({ kind: 'permission_request', request: status });
    runner.send({ kind: 'permission_request', request: pr });
    assert.equal(view().pendingPermission?.id, status.id);
    assert.equal(view().status, 'needs_you');

    await manager.answerPermission(id, status.id, true);
    assert.equal(view().pendingPermission?.id, pr.id);
    assert.equal(view().status, 'needs_you');

    await manager.answerPermission(id, pr.id, true);
    assert.equal(view().pendingPermission, null);
    assert.equal(view().status, 'working');

    assert.deepEqual(runner.answers, [
      { requestId: status.id, allow: true },
      { requestId: pr.id, allow: true },
    ]);
    assert.deepEqual(shown, [status.title, pr.title, null]);
  });

  it('puts a reviewer back to reviewing, and a worker back to fixing, once answered', async () => {
    const { manager, workers } = office(['Ada', 'Wren']);
    const [ada, wren] = workers;
    for (const [w, status] of [[ada!, 'fixing_findings'], [wren!, 'reviewing']] as const) {
      manager['live'].get(w.id)!.record.status = status;
      const request = shell('node --test');
      w.runner.send({ kind: 'permission_request', request });
      assert.equal(w.view().status, 'needs_you');

      await manager.answerPermission(w.id, request.id, true);
      assert.equal(w.view().status, status);
    }
  });

  it('lets a standing approval answer the ones waiting behind it', async () => {
    const { manager, runner, view, id } = office();
    const rg = { key: 'shell:rg', label: 'rg' };
    const first = shell('rg -n TODO src', rg);
    const second = shell('rg -n FIXME src', rg);
    const push = shell('git push origin HEAD');

    runner.send({ kind: 'permission_request', request: first });
    runner.send({ kind: 'permission_request', request: second });
    runner.send({ kind: 'permission_request', request: push });

    await manager.answerPermission(id, first.id, true, 'always');

    assert.deepEqual(runner.answers, [
      { requestId: first.id, allow: true },
      { requestId: second.id, allow: true },
    ]);
    assert.equal(view().pendingPermission?.id, push.id);
    assert.equal(view().status, 'needs_you');
  });

  it('drops whatever is still waiting when the turn ends', async () => {
    const { manager, runner, view, id } = office();
    const a = shell('echo ALPHA');
    const b = shell('echo BETA');

    runner.send({ kind: 'permission_request', request: a });
    runner.send({ kind: 'permission_request', request: b });
    runner.send({ kind: 'turn_end', text: 'end_turn' });

    assert.equal(view().pendingPermission, null);
    await manager.answerPermission(id, b.id, true);
    assert.deepEqual(runner.answers, []);
  });
});

const database: QuestionRequest = {
  id: 'question-1',
  title: 'Which database should we use?',
  questions: [
    {
      key: 'question_0',
      header: 'Database',
      text: null,
      multiple: false,
      options: [
        { value: 'Postgres', label: 'Postgres', description: 'Relational' },
        { value: 'SQLite', label: 'SQLite', description: null },
      ],
      otherKey: 'question_0_custom',
    },
  ],
  createdAt: new Date().toISOString(),
};

describe('a question with answers to pick from', () => {
  it('always waits for the user, even in auto mode', () => {
    const { runner, view } = office(['Ada'], { autoApprove: true });
    runner.send({ kind: 'question_request', request: database });
    assert.equal(view().pendingQuestion?.id, database.id);
    assert.equal(view().status, 'needs_you');
    assert.deepEqual(runner.questionAnswers, []);
  });

  it('sends the answer on and writes it into the chat', async () => {
    const { manager, runner, view, id, transcript } = office();
    runner.send({ kind: 'question_request', request: database });
    const answers = { question_0: { picks: ['SQLite'], other: 'just for tests' } };

    await manager.answerQuestion(id, database.id, answers);

    assert.deepEqual(runner.questionAnswers, [{ requestId: database.id, answers }]);
    assert.equal(view().pendingQuestion, null);
    assert.equal(view().status, 'working');
    assert.deepEqual(transcript().at(-1), { role: 'you', text: 'Which database should we use?\nSQLite, just for tests' });
  });

  it('says so when the user skips it', async () => {
    const { manager, runner, id, transcript } = office();
    runner.send({ kind: 'question_request', request: database });
    await manager.answerQuestion(id, database.id, null);
    assert.deepEqual(runner.questionAnswers, [{ requestId: database.id, answers: null }]);
    assert.deepEqual(transcript().at(-1), { role: 'you', text: 'Skipped: Which database should we use?' });
  });

  it('lets the worker carry on when the agent withdraws it', () => {
    const { runner, view } = office();
    runner.send({ kind: 'question_request', request: database });
    runner.send({ kind: 'question_resolved', requestId: database.id });
    assert.equal(view().pendingQuestion, null);
    assert.equal(view().status, 'working');
  });

  it('goes away when the turn ends', async () => {
    const { manager, runner, view, id } = office();
    runner.send({ kind: 'question_request', request: database });
    runner.send({ kind: 'turn_end', text: 'end_turn' });
    assert.equal(view().pendingQuestion, null);
    await manager.answerQuestion(id, database.id, null);
    assert.deepEqual(runner.questionAnswers, []);
  });
});

describe('a question with options in what the agent wrote', () => {
  /** A worker whose turn ended on a QUESTION: with options. */
  async function asked() {
    const o = office();
    await o.runner.start();
    o.runner.send({
      kind: 'text_delta',
      text: 'The secret scan blocks the merge.\n\nQUESTION: How should I get past it?\n- **A:** Add it to the baseline\n- **B (recommended):** Commit with `--no-verify`\n- **C:** Wait for main',
    });
    o.runner.send({ kind: 'turn_end', text: 'end_turn' });
    return { ...o, request: o.view().pendingQuestion! };
  }

  it('offers every option, B included', async () => {
    const { view, request } = await asked();
    assert.equal(view().status, 'needs_you');
    assert.deepEqual(request.questions[0]!.options.map((o) => o.label), [
      '(A) Add it to the baseline',
      '(B) **Recommended:** Commit with `--no-verify`',
      '(C) Wait for main',
    ]);
  });

  it('sends the answer to the agent as the user’s message, which it never sees otherwise', async () => {
    const { manager, runner, view, id, transcript, request } = await asked();
    await manager.answerQuestion(id, request.id, { choice: { picks: ['B'] } });

    const answer = 'How should I get past it?\n(B) **Recommended:** Commit with `--no-verify`';
    assert.deepEqual(runner.prompts, [answer]);
    assert.deepEqual(runner.questionAnswers, []);
    assert.equal(view().pendingQuestion, null);
    assert.equal(view().status, 'working');
    assert.deepEqual(transcript().at(-1), { role: 'you', text: answer });
  });

  it('tells the agent nothing and leaves the worker idle when the user skips it', async () => {
    const { manager, runner, view, id, said, request } = await asked();
    const before = said();
    await manager.answerQuestion(id, request.id, null);

    assert.deepEqual(runner.prompts, []);
    assert.equal(view().pendingQuestion, null);
    assert.equal(view().status, 'idle');
    assert.deepEqual(said(), before);
  });
});

describe('next messages the agent suggests', () => {
  /** A worker whose turn ended on a SUGGESTIONS: block, with every toast it raised. */
  async function suggested(text = 'Created ASK-12.\n\nSUGGESTIONS:\n- Hire a worker\n- Add to backlog') {
    const o = office();
    const toasts: string[] = [];
    o.manager['bus'].subscribe((e) => {
      if (e.type === 'toast') toasts.push(e.toast.text);
    });
    await o.runner.start();
    o.runner.send({ kind: 'text_delta', text });
    o.runner.send({ kind: 'turn_end', text: 'end_turn' });
    return { ...o, toasts };
  }

  it('offers them as buttons, saves the reply without them, and stays quiet', async () => {
    const { view, said, toasts } = await suggested();
    assert.deepEqual(view().suggestions, ['Hire a worker', 'Add to backlog']);
    assert.equal(said().at(-1), 'Created ASK-12.');
    assert.equal(view().status, 'idle');
    assert.deepEqual(toasts, []);
  });

  it('raise the hand when the reply asks whether to go ahead', async () => {
    const { view, said, toasts } = await suggested('Shall I proceed?\n\nSUGGESTIONS:\n- Go ahead\n- Hold off');
    assert.deepEqual(view().suggestions, ['Go ahead', 'Hold off']);
    assert.equal(said().at(-1), 'Shall I proceed?');
    assert.equal(view().status, 'needs_you');
    assert.equal(view().bubble, 'Shall I proceed?');
    assert.equal(toasts.length, 1);
  });

  it('treat a question the same with or without them', async () => {
    const plain = await suggested('Shall I proceed?');
    const buttons = await suggested('Shall I proceed?\n\nSUGGESTIONS:\n- Go ahead\n- Hold off');
    assert.equal(buttons.view().status, plain.view().status);
    assert.equal(buttons.toasts.length, plain.toasts.length);
  });

  it('are gone once the user sends a message', async () => {
    const { manager, id, view, runner } = await suggested();
    await manager.sendMessage(id, 'Hire a worker');
    assert.equal(runner.prompts.at(-1), 'Hire a worker');
    assert.deepEqual(view().suggestions, []);
  });

  it('are offered beside a QUESTION:, which still raises the hand', async () => {
    const { view, said, toasts } = await suggested('QUESTION: Which repo?\n\nSUGGESTIONS:\n- The site\n- The app');
    assert.deepEqual(view().suggestions, ['The site', 'The app']);
    assert.equal(view().status, 'needs_you');
    assert.equal(said().at(-1), 'QUESTION: Which repo?');
    assert.equal(toasts.length, 1);
  });

  it('are offered beside a QUESTION: with choices, and a click answers the card', async () => {
    const { manager, id, view, runner } = await suggested('QUESTION: Which repo?\n(A) The site\n(B) The app\n\nSUGGESTIONS:\n- Skip it\n- Ask later');
    assert.deepEqual(view().suggestions, ['Skip it', 'Ask later']);
    assert.equal(view().status, 'needs_you');
    assert.deepEqual(view().pendingQuestion?.questions[0]?.options.map((c) => c.label), ['(A) The site', '(B) The app']);
    await manager.sendMessage(id, 'Skip it');
    assert.equal(runner.prompts.at(-1), 'Skip it');
    assert.equal(view().pendingQuestion, null);
    assert.deepEqual(view().suggestions, []);
  });

  it('are gone after a stop or a new chat', async () => {
    const stopped = await suggested();
    await stopped.manager.stop(stopped.id);
    assert.deepEqual(stopped.view().suggestions, []);

    const fresh = await suggested();
    await fresh.manager.newConversation(fresh.id);
    assert.deepEqual(fresh.view().suggestions, []);
  });
});

describe('what a worker is doing', () => {
  const push = { kind: 'tool_start', callId: 'c1', tool: 'execute', label: '`git push`', plain: 'Uploading the changes to GitHub', input: { command: 'git push' } } as const;

  it('follows the turn, and goes back to idle when it ends', () => {
    const { runner, view } = office();
    assert.equal(view().activity, 'idle');

    runner.send(push);
    assert.equal(view().status, 'working');
    assert.equal(view().activity, 'git');

    // The push finishing says nothing about what comes next, so it stays put.
    runner.send({ kind: 'tool_end', callId: 'c1', tool: 'execute', ok: true });
    assert.equal(view().activity, 'git');

    runner.send({ kind: 'thinking' });
    assert.equal(view().activity, 'thinking');

    runner.send({ kind: 'text_delta', text: 'Pushed.' });
    assert.equal(view().activity, 'typing');

    runner.send({ kind: 'turn_end', text: 'end_turn' });
    assert.notEqual(view().status, 'working');
    assert.equal(view().activity, 'idle');
  });

  it('stays waiting on the user when a step starts after its turn has ended', () => {
    const { runner, view, said } = office();
    runner.send(push);
    runner.send({ kind: 'turn_end', text: 'end_turn' });
    const before = said().length;

    runner.late({ kind: 'tool_start', callId: 'c2', tool: 'execute', label: 'Terminal', plain: 'Running a command' });
    assert.notEqual(view().status, 'working');
    assert.equal(view().runningSince, null);
    assert.equal(view().activity, 'idle');
    assert.equal(said().length, before);
  });

  it('reports whether its session is live, so Resume only shows for one that is not', async () => {
    const { runner, view } = office();
    assert.equal(view().sessionLive, false);

    await runner.start();
    runner.send({ kind: 'turn_end', text: 'end_turn' });
    assert.equal(view().status, 'idle');
    assert.equal(view().sessionLive, true);
  });

  it('keeps its place while it waits on an approval', () => {
    const { runner, view } = office();
    runner.send(push);
    runner.send({ kind: 'permission_request', request: shell('git push') });
    assert.equal(view().status, 'needs_you');
    assert.equal(view().activity, 'git');
  });

  it('says so each time it changes, and only then', () => {
    const { manager, runner } = office();
    const seen: string[] = [];
    manager['bus'].subscribe((e) => {
      if (e.type === 'agent.activity') seen.push(e.activity);
    });

    runner.send(push);
    runner.send({ kind: 'tool_start', callId: 'c2', tool: 'execute', label: '`git log`', plain: 'Checking the history of changes', input: { command: 'git log -1' } });
    runner.send({ kind: 'text_delta', text: 'a' });
    runner.send({ kind: 'text_delta', text: 'b' });
    assert.deepEqual(seen, ['thinking', 'git', 'typing']);
  });
});

describe('standing approvals', () => {
  const chain = (command: string, ...programs: string[]) =>
    shell(command, { key: `shell:${programs.join('+')}`, label: programs.join(', ') });

  it('cover each program in an approved command, alone or in another one', async () => {
    const { manager, runner, view, id } = office();
    const first = chain('cd src && git log -5', 'cd', 'git log');
    runner.send({ kind: 'permission_request', request: first });
    await manager.answerPermission(id, first.id, true, 'always');
    assert.deepEqual(view().grants.map((g) => g.label), ['cd', 'git log']);

    const alone = chain('git log -1', 'git log');
    const other = chain('cd lib && git log', 'cd', 'git log');
    const diff = chain('cd src && git diff', 'cd', 'git diff');
    runner.send({ kind: 'permission_request', request: alone });
    runner.send({ kind: 'permission_request', request: other });
    runner.send({ kind: 'permission_request', request: diff });

    assert.deepEqual(runner.answers.map((a) => a.requestId), [first.id, alone.id, other.id]);
    assert.equal(view().pendingPermission?.id, diff.id);
  });

  it('are shared, so a worker already waiting on one goes ahead', async () => {
    const { manager, workers } = office(['Ada', 'Bob']);
    const [ada, bob] = workers as [(typeof workers)[0], (typeof workers)[0]];
    const theirs = chain('rg -n FIXME lib', 'rg');
    bob.runner.send({ kind: 'permission_request', request: theirs });
    assert.equal(bob.view().status, 'needs_you');

    const mine = chain('rg -n TODO src', 'rg');
    ada.runner.send({ kind: 'permission_request', request: mine });
    await manager.answerPermission(ada.id, mine.id, true, 'always');

    assert.deepEqual(bob.runner.answers, [{ requestId: theirs.id, allow: true }]);
    assert.equal(bob.view().pendingPermission, null);
    assert.equal(bob.view().status, 'working');
    assert.deepEqual(bob.view().grants.map((g) => g.label), ['rg']);
  });

  it('ask again once one is taken back', async () => {
    const { manager, runner, view, id } = office();
    const first = chain('rg TODO', 'rg');
    runner.send({ kind: 'permission_request', request: first });
    await manager.answerPermission(id, first.id, true, 'always');

    manager.revokeGrant(id, view().grants[0]!.id);
    assert.deepEqual(view().grants, []);

    const again = chain('rg FIXME', 'rg');
    runner.send({ kind: 'permission_request', request: again });
    assert.equal(view().pendingPermission?.id, again.id);
  });
});

describe('session approvals', () => {
  const install = (command: string) =>
    makePermissionRequest({ title: `\`${command}\``, sessionRule: { key: 'shell:npm install', label: 'npm install' } });

  it('cover the same worker for the rest of its session, and let through what is waiting', async () => {
    const { manager, runner, view, id, said } = office();
    const first = install('npm install');
    const waiting = install('npm install -D vitest');
    const push = shell('git push origin HEAD');
    runner.send({ kind: 'permission_request', request: first });
    runner.send({ kind: 'permission_request', request: waiting });
    runner.send({ kind: 'permission_request', request: push });

    await manager.answerPermission(id, first.id, true, 'session');
    assert.deepEqual(runner.answers.map((a) => a.requestId), [first.id, waiting.id]);
    assert.equal(view().pendingPermission?.id, push.id);
    assert.deepEqual(view().sessionGrants, ['npm install']);
    assert.deepEqual(view().grants, []);
    assert.ok(said().includes('Approved: `npm install`. Go ahead with npm install for the rest of this session.'));
    assert.ok(said().includes('`npm install -D vitest` — you allowed this for this session'));

    const later = install('npm install zod');
    runner.send({ kind: 'permission_request', request: later });
    assert.equal(runner.answers.at(-1)?.requestId, later.id);
  });

  it('cover no other worker', async () => {
    const { manager, workers } = office(['Ada', 'Bob']);
    const [ada, bob] = workers as [(typeof workers)[0], (typeof workers)[0]];
    const theirs = install('npm install');
    bob.runner.send({ kind: 'permission_request', request: theirs });

    const mine = install('npm install');
    ada.runner.send({ kind: 'permission_request', request: mine });
    await manager.answerPermission(ada.id, mine.id, true, 'session');

    assert.deepEqual(bob.runner.answers, []);
    assert.equal(bob.view().pendingPermission?.id, theirs.id);
    assert.deepEqual(bob.view().sessionGrants, []);
    const again = install('npm install zod');
    bob.runner.send({ kind: 'permission_request', request: again });
    assert.deepEqual(bob.runner.answers, []);
  });

  it('count standing approvals towards a command, but not on Ask every time', async () => {
    const { manager, runner, view, id } = office();
    const test = shell('npm test', { key: 'shell:npm test', label: 'npm test' });
    runner.send({ kind: 'permission_request', request: test });
    await manager.answerPermission(id, test.id, true, 'always');
    const first = install('npm install');
    runner.send({ kind: 'permission_request', request: first });
    await manager.answerPermission(id, first.id, true, 'session');

    const both = makePermissionRequest({
      title: '`npm install && npm test`',
      sessionRule: { key: 'shell:npm install+npm test', label: 'npm install, npm test' },
    });
    runner.send({ kind: 'permission_request', request: both });
    assert.equal(runner.answers.at(-1)?.requestId, both.id);

    manager['live'].get(id)!.record.permission = 'ask';
    const again = makePermissionRequest({ title: '`npm install && npm test`', sessionRule: both.sessionRule });
    runner.send({ kind: 'permission_request', request: again });
    assert.equal(view().pendingPermission?.id, again.id);
  });

  it('are never given to a request that always asks', async () => {
    const { manager, runner, view, id } = office();
    const publish = makePermissionRequest({ title: 'Artifact', tool: 'Artifact', rawInput: { action: 'publish' } });
    const request = { ...publish, sessionRule: { key: 'tool:other', label: 'other tools' } };
    runner.send({ kind: 'permission_request', request });
    await manager.answerPermission(id, request.id, true, 'session');
    assert.deepEqual(view().sessionGrants, []);

    const next = { ...makePermissionRequest({ title: 'Artifact', tool: 'Artifact', rawInput: { action: 'publish' } }), sessionRule: request.sessionRule };
    runner.send({ kind: 'permission_request', request: next });
    assert.equal(view().pendingPermission?.id, next.id);
  });

  it('never cover a command that hides another in a process substitution', async () => {
    const { manager, runner, view, id } = office();
    const asked = (command: string) =>
      makePermissionRequest({
        title: `\`${command}\``,
        sessionRule: sessionRuleForToolCall({ tool: 'execute', title: `\`${command}\``, worktreePath: '/tmp/agent-office-test' }),
      });
    for (const [first, hidden] of [
      ['npm install', 'npm install <(rm -rf /tmp/x)'],
      ['npm install zod', 'npm install =(id)'],
      ['curl https://api.example.com', 'curl https://api.example.com <(id)'],
    ] as const) {
      const yes = asked(first);
      runner.send({ kind: 'permission_request', request: yes });
      await manager.answerPermission(id, yes.id, true, 'session');
      const request = asked(hidden);
      assert.equal(request.sessionRule, null, hidden);
      runner.send({ kind: 'permission_request', request });
      assert.equal(view().pendingPermission?.id, request.id, hidden);
      await manager.answerPermission(id, request.id, false);
    }
    assert.deepEqual(view().sessionGrants, ['npm install', 'curl api.example.com']);
  });

  it('are forgotten on Clear', async () => {
    const { manager, runner, view, id, said } = office();
    const first = install('npm install');
    runner.send({ kind: 'permission_request', request: first });
    await manager.answerPermission(id, first.id, true, 'session');

    manager.clearSessionGrants(id);
    assert.deepEqual(view().sessionGrants, []);
    assert.ok(said().includes('Ask me about npm install again.'));
    const again = install('npm install zod');
    runner.send({ kind: 'permission_request', request: again });
    assert.equal(view().pendingPermission?.id, again.id);
  });

  it('are forgotten once the worker is fired, or marked done', async () => {
    const { manager, runner, id } = office();
    const first = install('npm install');
    runner.send({ kind: 'permission_request', request: first });
    await manager.answerPermission(id, first.id, true, 'session');
    runner.send({ kind: 'turn_end', text: 'end_turn' });

    await manager.fire(id, { removeWorktree: false });
    const back = await manager.rehire(id);
    assert.deepEqual(back.sessionGrants, []);
    assert.equal(manager['live'].get(id)!.sessionGrants, undefined);

    const done = office(['Bob']);
    Object.assign(done.manager['game'], { onDone() {}, publish() {} });
    Object.assign(done.manager, { sources: { resolve: (key: string) => ({ key, source: { markDone: async () => {} } }) } });
    const theirs = install('npm install');
    done.runner.send({ kind: 'permission_request', request: theirs });
    await done.manager.answerPermission(done.id, theirs.id, true, 'session');
    done.runner.send({ kind: 'turn_end', text: 'end_turn' });
    await done.manager.markDone(done.id);
    assert.equal(done.manager['live'].has(done.id), false);
  });
});

describe("a worker's GitHub token", () => {
  it("comes from its own repo's account, and a worker with no repo asks for none", async () => {
    const { manager } = office();
    const asked: string[] = [];
    manager.githubEnv = async (repoPath) => (asked.push(repoPath), { GH_TOKEN: `token for ${repoPath}` });
    const env = (record: Agent) => (manager['makeRunner'](record, null) as unknown as { opts: RunnerOptions }).opts.env!();

    assert.deepEqual(await env({ ...seated('Ada', 0), repoPath: '/code/app' }), { GH_TOKEN: 'token for /code/app' });
    assert.deepEqual(await env({ ...seated('Bo', 1), repoPath: null }), {});
    assert.deepEqual(asked, ['/code/app']);
  });
});

describe('auto mode', () => {
  it('approves whatever is asked, and still writes it in the chat', () => {
    const { runner, view, said } = office(['Ada'], { autoApprove: true });
    const push = shell('git push origin HEAD');
    runner.send({ kind: 'permission_request', request: push });

    assert.deepEqual(runner.answers, [{ requestId: push.id, allow: true }]);
    assert.equal(view().pendingPermission, null);
    assert.notEqual(view().status, 'needs_you');
    assert.ok(said().includes('`git push origin HEAD` — auto mode'));
  });

  it('lets through what every worker is waiting on when it is turned on', () => {
    const { manager, workers } = office(['Ada', 'Bob']);
    const [ada, bob] = workers as [(typeof workers)[0], (typeof workers)[0]];
    const push = shell('git push');
    const install = shell('npm install zod');
    ada.runner.send({ kind: 'permission_request', request: push });
    bob.runner.send({ kind: 'permission_request', request: install });
    assert.equal(ada.view().status, 'needs_you');

    manager.setAutoApprove(true);

    assert.deepEqual(ada.runner.answers, [{ requestId: push.id, allow: true }]);
    assert.deepEqual(bob.runner.answers, [{ requestId: install.id, allow: true }]);
    assert.equal(ada.view().status, 'working');
    assert.equal(bob.view().pendingPermission, null);
  });
});

describe('publishing a Claude artifact', () => {
  const publish = () => makePermissionRequest({ title: 'Artifact', tool: 'Artifact', rawInput: { file_path: 'page.html' } });

  it('raises a hand in office auto mode', () => {
    const { runner, view } = office(['Ada'], { autoApprove: true });
    const request = publish();
    runner.send({ kind: 'permission_request', request });
    assert.deepEqual(runner.answers, []);
    assert.equal(view().pendingPermission?.id, request.id);
    assert.equal(view().status, 'needs_you');
  });

  it('raises a hand for a full auto worker, and a read of it does not', async () => {
    const { manager, runner, view, id } = office();
    runner.applySetup = async () => {};
    await manager.updateSetup(id, { permission: 'auto' });
    const request = publish();
    const read = makePermissionRequest({ title: 'Artifact', tool: 'Artifact', rawInput: { action: 'read', url: 'https://claude.ai/artifact/x' } });
    runner.send({ kind: 'permission_request', request });
    runner.send({ kind: 'permission_request', request: read });
    assert.deepEqual(runner.answers, [{ requestId: read.id, allow: true }]);
    assert.equal(view().pendingPermission?.id, request.id);
  });

  it('raises a hand even when a standing approval would cover it', async () => {
    const { manager, runner, view, id } = office();
    const rule = { key: 'tool:other', label: 'other tools' };
    const first = shell('first', rule);
    runner.send({ kind: 'permission_request', request: first });
    await manager.answerPermission(id, first.id, true, 'always');
    const request = { ...publish(), rule };
    runner.send({ kind: 'permission_request', request });
    assert.deepEqual(runner.answers, [{ requestId: first.id, allow: true }]);
    assert.equal(view().pendingPermission?.id, request.id);
  });
});

describe('the brief', () => {
  it('is kept as a brief, not as something the user said, ahead of what they did say', async () => {
    const { manager, id, transcript } = office(['Ada'], { adopted: true });
    const session = new FakeRunner({ worktreePath: '/tmp/agent-office-test' });
    manager['makeRunner'] = () => session;

    await manager.sendMessage(id, 'got more conflicts, resolve them');

    const [brief, typed] = transcript();
    assert.equal(brief?.role, 'brief');
    assert.deepEqual(typed, { role: 'you', text: 'got more conflicts, resolve them' });
    assert.deepEqual(session.prompts, [brief?.text]);
  });

  // Issue #511: one round of questions on an unclear task; a worker's request_hire only asks which repo.
  it("gives Pam an intake rule that skips a worker's hire request", () => {
    assert.match(PAM_BRIEF, /ask questions only when a wrong guess would waste the worker's run; hire a clear task straight away/);
    assert.match(PAM_BRIEF, /Look up facts yourself .* ask only about decisions/);
    assert.match(PAM_BRIEF, /one round, with request_user_input when you have it, and give a recommended answer first/);
    assert.match(PAM_BRIEF, /Put the answers in the worker's task/);
    assert.match(PAM_BRIEF, /ask the user which repo the new worker should start in, with request_user_input/);
    assert.match(PAM_BRIEF, /worker's repo first and mark it as your recommendation/);
    assert.doesNotMatch(PAM_BRIEF, /Never ask before a hire from request_hire/);
    assert.match(PAM_BRIEF, /repo the worker named is only a suggestion: never hire into it until the user has picked/);
    assert.doesNotMatch(PAM_BRIEF, /hires with the repo, task, model and effort the worker gave/);
  });
});

/**
 * Check status only ever reports. Every case below is checked for the same
 * thing: no cancel, no prompt, no "Carry on", no restart and no fail(),
 * whatever the probe found, however often it is pressed.
 */
describe('Check status', () => {
  const busy = (status: 'working' | 'reviewing' | 'fixing_findings' = 'working') => {
    const o = office();
    const live = o.manager['live'].get(o.id)!;
    o.manager['setStatus'](live, status);
    o.runner['_started'] = true;
    const calls = { fail: 0, sendMessage: 0, stop: 0, resume: 0, stopAndRetry: 0 };
    for (const name of Object.keys(calls) as Array<keyof typeof calls>) {
      const real = (o.manager as unknown as Record<string, (...args: unknown[]) => unknown>)[name]!;
      (o.manager as unknown as Record<string, unknown>)[name] = function (this: unknown, ...args: unknown[]) {
        calls[name]++;
        return real.apply(this, args);
      };
    }
    const untouched = () => {
      assert.deepEqual(calls, { fail: 0, sendMessage: 0, stop: 0, resume: 0, stopAndRetry: 0 });
      assert.equal(o.runner.cancels, 0);
      assert.deepEqual(o.runner.prompts, []);
      assert.equal(o.runner.starts, 0);
      assert.equal(o.runner.disposes, 0);
      assert.equal(o.said().some((t) => /carry on/i.test(t)), false);
      assert.equal(o.view().status, status);
      assert.equal(o.view().lastError, null);
    };
    return { ...o, live, untouched };
  };

  it('says the process is responding, without claiming progress', async () => {
    const { manager, id, untouched } = busy();
    assert.deepEqual(await manager.checkStatus(id), { verdict: 'responding', text: "The process is responding; progress isn't confirmed." });
    untouched();
  });

  it('names commands running behind the silence beside the answer', async () => {
    const { manager, runner, id, untouched } = busy();
    runner.found = { alive: true, pid: 4242, answering: 'yes' };
    manager['listCommands'] = async () => [{ command: 'sleep 120', seconds: 40, cpu: 0 }];
    const check = await manager.checkStatus(id);
    assert.equal(check.verdict, 'responding');
    assert.match(check.text, /^The process is responding; progress isn't confirmed\. .*sleep 120/);
    untouched();
  });

  it('says a CLI that did not answer in time may still be busy, and does not call it stuck', async () => {
    const { manager, runner, id, untouched } = busy();
    runner.found = { alive: true, pid: null, answering: 'no_answer' };
    assert.deepEqual(await manager.checkStatus(id), { verdict: 'no_answer', text: "Ada's CLI is running but didn't answer the check. It may still be busy." });
    untouched();
  });

  it('says the CLI has exited only when its exit is confirmed, and leaves recovery to the user', async () => {
    const { manager, runner, id, untouched } = busy();
    runner.found = { alive: false, pid: null, answering: null };
    assert.deepEqual(await manager.checkStatus(id), { verdict: 'exited', text: "Ada's CLI has exited unexpectedly. Stop and retry picks the conversation back up." });
    untouched();
  });

  it('says status could not be confirmed for a runner with no way to check', async () => {
    const { manager, runner, id, untouched } = busy();
    manager['live'].get(id)!.record.runnerMode = 'claude';
    runner.found = { alive: null, pid: null, answering: null };
    assert.deepEqual(await manager.checkStatus(id), { verdict: 'unsupported', text: 'Status could not be confirmed: Claude Code gives the office no way to check on Ada.' });
    runner.found = { alive: true, pid: 4242, answering: null };
    const check = await manager.checkStatus(id);
    assert.equal(check.verdict, 'unsupported');
    assert.match(check.text, /status could not be confirmed\.$/);
    untouched();
  });

  it('says status could not be confirmed when the check itself is refused, which is not exit evidence', async () => {
    const { manager, runner, id, untouched } = busy();
    runner.found = Object.assign(new Error('kill EPERM'), { code: 'EPERM' });
    assert.deepEqual(await manager.checkStatus(id), {
      verdict: 'unknown',
      text: "Status could not be confirmed: the office could not check on Ada's CLI (kill EPERM).",
    });
    untouched();
  });

  it('says background agents are running, and that it waits on them only when its CLI says so', async () => {
    const { manager, runner, id, untouched } = busy();
    const since = new Date().toISOString();
    runner.helpers = [
      { name: 'Sleep A', task: '', since, state: 'running' },
      { name: 'Sleep B', task: '', since, state: 'running' },
      { name: 'Lost one', task: '', since, state: 'unknown' },
    ];
    assert.deepEqual(await manager.checkStatus(id), { verdict: 'helpers_running', text: 'Background agents are running. Ada started 2 background agents: Sleep A; Sleep B.' });
    runner.waiting = true;
    assert.deepEqual(await manager.checkStatus(id), { verdict: 'helpers_running', text: 'Background agents are running. Ada is waiting on 2 background agents: Sleep A; Sleep B.' });
    untouched();
  });

  it('does not count a helper of unknown state as running', async () => {
    const { manager, runner, id, untouched } = busy();
    runner.helpers = [{ name: 'Lost one', task: '', since: new Date().toISOString(), state: 'unknown' }];
    assert.equal((await manager.checkStatus(id)).verdict, 'responding');
    untouched();
  });

  it('touches nothing however often it is pressed, whatever each press finds', async () => {
    const { manager, runner, id, untouched } = busy();
    const probes: Array<RunnerProbe | Error> = [
      { alive: true, pid: null, answering: 'yes' },
      { alive: true, pid: null, answering: 'no_answer' },
      { alive: false, pid: null, answering: null },
      { alive: null, pid: null, answering: null },
      new Error('EPERM'),
    ];
    let i = 0;
    runner.probe = async () => {
      const found = probes[i++ % probes.length]!;
      await new Promise((resolve) => setTimeout(resolve, 1));
      if (found instanceof Error) throw found;
      return found;
    };
    const checks = await Promise.all(Array.from({ length: 10 }, () => manager.checkStatus(id)));
    assert.deepEqual(new Set(checks.map((c) => c.verdict)), new Set(['responding', 'no_answer', 'exited', 'unsupported', 'unknown']));
    untouched();
  });

  it('reports on a turn that ends while it checks, and does nothing to the worker', async () => {
    const { manager, runner, id, view } = busy();
    let answer!: (p: RunnerProbe) => void;
    runner.probe = () => new Promise((resolve) => (answer = resolve));
    const check = manager.checkStatus(id);
    runner.send({ kind: 'turn_end', text: '' });
    answer({ alive: true, pid: null, answering: 'no_answer' });
    assert.equal((await check).verdict, 'no_answer');
    assert.equal(runner.cancels, 0);
    assert.deepEqual(runner.prompts, []);
    assert.notEqual(view().status, 'error');
  });

  it('leaves a reviewer reviewing and a fixer fixing', async () => {
    for (const status of ['reviewing', 'fixing_findings'] as const) {
      const { manager, runner, id, untouched } = busy(status);
      runner.found = { alive: true, pid: null, answering: 'no_answer' };
      assert.equal((await manager.checkStatus(id)).verdict, 'no_answer');
      untouched();
    }
  });

  it('only says so of a worker that is not in the middle of anything', async () => {
    const { manager, runner, view, id } = office();
    manager['live'].get(id)!.record.status = 'review';
    runner.found = { alive: false, pid: null, answering: null };
    assert.equal((await manager.checkStatus(id)).verdict, 'idle');
    assert.equal(view().status, 'review');
  });
});

/** Stop and retry: what the user confirms, aimed at one turn, done at most once. */
describe('Stop and retry', () => {
  const busy = (status: 'working' | 'reviewing' | 'fixing_findings' = 'working') => {
    const o = office();
    const live = o.manager['live'].get(o.id)!;
    o.manager['setStatus'](live, status);
    o.runner['_started'] = true;
    const fresh: FakeRunner[] = [];
    o.manager['makeRunner'] = () => {
      const next = new FakeRunner({ worktreePath: '/tmp/agent-office-test' });
      fresh.push(next);
      return next;
    };
    return { ...o, live, fresh, runId: o.view().run!.id };
  };

  it('gives every turn its own id, from the moment it starts until it ends', () => {
    const { runner, view, runId } = busy();
    assert.ok(runId);
    assert.ok(!Number.isNaN(Date.parse(view().run!.startedAt)));
    runner.send({ kind: 'turn_end', text: '' });
    assert.equal(view().run, null);
  });

  it('stops the turn and picks the same conversation back up, once', async () => {
    const { manager, runner, view, fresh, id, runId } = busy();
    assert.deepEqual(await manager.stopAndRetry(id, runId), { retried: true });
    assert.equal(runner.disposes, 1);
    assert.equal(fresh.length, 1);
    assert.equal(fresh[0]!.starts, 1);
    assert.deepEqual(fresh[0]!.prompts, ['Carry on with the work order.']);
    assert.equal(view().status, 'working');
    assert.ok(view().run && view().run!.id !== runId);
  });

  it('retries once for a double click, or two requests at the same moment', async () => {
    const { manager, fresh, id, runId } = busy();
    const results = await Promise.all([manager.stopAndRetry(id, runId), manager.stopAndRetry(id, runId)]);
    assert.deepEqual(results.map((r) => r.retried).sort(), [false, true]);
    assert.equal(fresh.length, 1);
    assert.equal(fresh[0]!.prompts.length, 1);
  });

  it('does nothing to the run that replaced it', async () => {
    const { manager, fresh, id, runId } = busy();
    await manager.stopAndRetry(id, runId);
    assert.deepEqual(await manager.stopAndRetry(id, runId), { retried: false });
    assert.equal(fresh.length, 1);
    assert.equal(fresh[0]!.disposes, 0);
  });

  it('does nothing once the turn it was aimed at has ended', async () => {
    const { manager, runner, view, fresh, id, runId } = busy();
    runner.send({ kind: 'turn_end', text: 'All done.' });
    const after = view().status;
    assert.deepEqual(await manager.stopAndRetry(id, runId), { retried: false });
    assert.equal(fresh.length, 0);
    assert.equal(runner.disposes, 0);
    assert.equal(view().status, after);
  });

  it('does nothing for a run id that is not the one in flight', async () => {
    const { manager, runner, fresh, id } = busy();
    assert.deepEqual(await manager.stopAndRetry(id, 'not-this-one'), { retried: false });
    assert.equal(fresh.length, 0);
    assert.equal(runner.disposes, 0);
  });

  it('keeps a reviewer reviewing, and a fixer fixing', async () => {
    const reviewer = busy('reviewing');
    reviewer.live.record.reviewingId = 'a-bo';
    await reviewer.manager.stopAndRetry(reviewer.id, reviewer.runId);
    assert.equal(reviewer.view().status, 'reviewing');

    const fixer = busy('fixing_findings');
    fixer.live.record.reviewerId = 'a-bo';
    await fixer.manager.stopAndRetry(fixer.id, fixer.runId);
    assert.equal(fixer.view().status, 'fixing_findings');
  });

  it('cannot be started again, or fail the worker, while the retry is still starting', async () => {
    const { manager, runner, view, fresh, id, runId } = busy();
    let accept!: () => void;
    manager['makeRunner'] = () => {
      const next = new FakeRunner({ worktreePath: '/tmp/agent-office-test' });
      next.prompt = (text: string) => new Promise<void>((resolve) => {
        next.prompts.push(text);
        accept = resolve;
      });
      fresh.push(next);
      return next;
    };
    const first = manager.stopAndRetry(id, runId);
    while (!fresh[0]?.prompts.length) await new Promise((resolve) => setImmediate(resolve));

    // No stoppable run is published until the retry's prompt is in.
    assert.equal(view().run, null);
    assert.deepEqual(await manager.stopAndRetry(id, runId), { retried: false });
    // Another client that saw a run id meanwhile gets nowhere either.
    manager['live'].get(id)!.run = { id: 'seen-elsewhere', startedAt: new Date().toISOString() };
    assert.deepEqual(await manager.stopAndRetry(id, 'seen-elsewhere'), { retried: false });
    manager['live'].get(id)!.run = null;
    // What the old runner says on its way out is not the worker's.
    runner.send({ kind: 'error', message: 'The agent process was killed with SIGTERM.' });
    runner.send({ kind: 'turn_end', text: 'cancelled' });

    accept();
    assert.deepEqual(await first, { retried: true });
    assert.equal(fresh.length, 1);
    assert.equal(fresh[0]!.disposes, 0);
    assert.equal(view().status, 'working');
    assert.equal(view().lastError, null);
    assert.ok(view().run && view().run!.id !== runId);
  });

  it("ends the CLI's agents and commands too, not only the CLI", async () => {
    const { manager, runner, id, runId } = busy();
    // A CLI with a command of its own running under it.
    const cli = spawn('sh', ['-c', 'sleep 60 & wait'], { stdio: 'ignore' });
    try {
      let child: number | undefined;
      for (let i = 0; i < 50 && !child; i++) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        try {
          child = Number(execFileSync('pgrep', ['-P', String(cli.pid)], { encoding: 'utf8' }).trim().split('\n')[0]) || undefined;
        } catch {
          // pgrep exits 1 until the command has started.
        }
      }
      assert.ok(child, 'the command under the CLI started');
      runner.found = { alive: true, pid: cli.pid!, answering: 'no_answer' };

      await manager.stopAndRetry(id, runId);
      await new Promise((resolve) => setTimeout(resolve, 100));
      const alive = (pid: number) => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      };
      assert.equal(alive(child!), false);
    } finally {
      cli.kill('SIGKILL');
    }
  });
});

/** When a busy worker looks stuck, which is when the panel offers Stop and retry. */
describe('a worker that looks stuck', () => {
  // Its checks run on real timers, which would go on probing after the test.
  let stop = () => {};
  afterEach(() => {
    stop();
    mock.timers.reset();
  });

  const busy = (found: RunnerProbe) => {
    mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 1, 12) });
    const o = office();
    const live = o.manager['live'].get(o.id)!;
    o.manager['setStatus'](live, 'working');
    stop = () => o.manager['stopWatching'](live);
    o.runner.send({ kind: 'text_delta', text: 'Starting.' });
    o.runner.found = found;
    // What ps finds under its CLI: nothing, unless a test says otherwise.
    let underCli: Array<{ command: string; seconds: number; cpu: number }> | Error = [];
    o.manager['listCommands'] = async () => {
      if (underCli instanceof Error) throw underCli;
      return underCli;
    };
    const check = () => o.manager['checkStuck'](live);
    const after = async (ms: number) => {
      mock.timers.tick(ms);
      await check();
    };
    return { ...o, live, check, after, ps: (r: typeof underCli) => (underCli = r) };
  };

  it('looks stuck at the first check once its CLI has exited', async () => {
    const { check, view } = busy({ alive: false, pid: null, answering: null });
    await check();
    assert.deepEqual(view().looksStuck, { reason: 'exited', since: new Date(Date.UTC(2026, 11, 1, 12)).toISOString() });
  });

  it('does not look stuck while its CLI has answered no check for under five minutes', async () => {
    const { check, after, view } = busy({ alive: true, pid: 4242, answering: 'no_answer' });
    await check();
    await after(5 * 60_000 - 1);
    assert.equal(view().looksStuck, null);
  });

  it('looks stuck once its CLI has answered no check for five minutes, timed from the first', async () => {
    const { check, after, view } = busy({ alive: true, pid: 4242, answering: 'no_answer' });
    await check();
    await after(5 * 60_000);
    assert.deepEqual(view().looksStuck, { reason: 'no_answer', since: new Date(Date.UTC(2026, 11, 1, 12)).toISOString() });
  });

  it('starts the five minutes again once its CLI answers', async () => {
    const { runner, check, after, view } = busy({ alive: true, pid: 4242, answering: 'no_answer' });
    await check();
    runner.found = { alive: true, pid: 4242, answering: 'yes' };
    await after(4 * 60_000);
    runner.found = { alive: true, pid: 4242, answering: 'no_answer' };
    await after(60_000);
    await after(4 * 60_000);
    assert.equal(view().looksStuck, null);
  });

  it('looks stuck when its CLI cannot be asked and nothing has been heard for fifteen minutes', async () => {
    const { after, view } = busy({ alive: true, pid: 4242, answering: null });
    await after(15 * 60_000 - 1);
    assert.equal(view().looksStuck, null);
    await after(1);
    assert.deepEqual(view().looksStuck, { reason: 'silent', since: new Date(Date.UTC(2026, 11, 1, 12)).toISOString() });
  });

  it('does not call a CLI that cannot be asked stuck while a step of its own runs, however long', async () => {
    // A print-mode worker on a long test run: alive, silent, and busy.
    const { runner, after, view } = busy({ alive: true, pid: 4242, answering: null });
    runner.send({ kind: 'tool_start', callId: 'c1', tool: 'Bash', label: 'Running npm test', plain: 'Running the tests' });
    await after(60 * 60_000);
    assert.equal(view().looksStuck, null);
  });

  it('does not call a CLI that cannot be asked stuck while an agent it sent off runs', async () => {
    const { runner, after, view } = busy({ alive: true, pid: 4242, answering: null });
    runner.helpers = [{ name: 'Explore', task: '', since: new Date().toISOString(), state: 'running' }];
    await after(60 * 60_000);
    assert.equal(view().looksStuck, null);
  });

  it('does not call a CLI that cannot be asked stuck while ps finds a command under it', async () => {
    const { ps, after, view } = busy({ alive: true, pid: 4242, answering: null });
    ps([{ command: 'npm run build', seconds: 1200, cpu: 90 }]);
    await after(60 * 60_000);
    assert.equal(view().looksStuck, null);
  });

  it('does not call a CLI that cannot be asked stuck when ps cannot say what runs under it', async () => {
    const { ps, after, view } = busy({ alive: true, pid: 4242, answering: null });
    ps(new Error('ps failed'));
    await after(60 * 60_000);
    assert.equal(view().looksStuck, null);
  });

  it('says nothing when the check itself fails', async () => {
    const { runner, after, view } = busy({ alive: true, pid: 4242, answering: null });
    runner.found = new Error('kill EPERM');
    await after(60 * 60_000);
    assert.equal(view().looksStuck, null);
  });

  it('stops looking stuck the moment anything is heard from it', async () => {
    const { runner, check, view } = busy({ alive: false, pid: null, answering: null });
    await check();
    assert.ok(view().looksStuck);
    runner.send({ kind: 'text_delta', text: 'Still here.' });
    assert.equal(view().looksStuck, null);
  });

  it('stops looking stuck when the turn ends', async () => {
    const { runner, check, view } = busy({ alive: false, pid: null, answering: null });
    await check();
    assert.ok(view().looksStuck);
    runner.send({ kind: 'turn_end', text: '' });
    assert.equal(view().looksStuck, null);
  });

  it('does not count a check that something was heard during', async () => {
    const { manager, runner, live, view } = busy({ alive: false, pid: null, answering: null });
    let answer!: (p: RunnerProbe) => void;
    runner.probe = () => new Promise((resolve) => (answer = resolve));
    mock.timers.tick(1);
    const check = manager['checkStuck'](live);
    runner.send({ kind: 'text_delta', text: 'Still here.' });
    answer({ alive: false, pid: null, answering: null });
    await check;
    assert.equal(view().looksStuck, null);
  });
});

describe('a worker thinking', () => {
  const thinking = () => {
    const o = office();
    o.manager['live'].get(o.id)!.record.status = 'working';
    const thoughts: Array<string | null> = [];
    o.manager['bus'].subscribe((e) => {
      if (e.type === 'agent.thought') thoughts.push(e.text);
    });
    return { ...o, thoughts, live: o.manager['live'].get(o.id)! };
  };

  it('is heard from every time it thinks, at most once a second, with the latest of the thought', async () => {
    const { runner, thoughts, view } = thinking();
    runner.send({ kind: 'thinking', text: 'Reading the retry path. ' });
    runner.send({ kind: 'thinking', text: 'The backoff never resets.' });
    assert.deepEqual(thoughts, ['Reading the retry path.']);

    await new Promise((resolve) => setTimeout(resolve, 1100));
    assert.deepEqual(thoughts, ['Reading the retry path.', 'Reading the retry path. The backoff never resets.']);
    assert.equal(view().thought, 'Reading the retry path. The backoff never resets.');
  });

  it('is heard from while it thinks even when its CLI shows none of the thought', () => {
    const { runner, thoughts, live } = thinking();
    runner.send({ kind: 'thinking' });
    live.thoughtSentAt = 0;
    runner.send({ kind: 'thinking' });
    assert.deepEqual(thoughts, [null, null]);
  });

  it('starts a new thought after a step, and drops the old one when the step starts', () => {
    const { runner, thoughts, view, live } = thinking();
    runner.send({ kind: 'thinking', text: 'First idea' });
    runner.send({ kind: 'tool_start', callId: 'c1', tool: 'Bash', label: 'Running npm test', plain: 'Running the tests' });
    assert.equal(view().thought, null);
    runner.send({ kind: 'tool_end', callId: 'c1', tool: 'Bash', ok: true });
    live.thoughtSentAt = 0;
    runner.send({ kind: 'thinking', text: 'Second idea' });
    assert.deepEqual(thoughts, ['First idea', null, 'Second idea']);
  });

  it('keeps no thought from a turn its CLI started by itself, but still counts it as a sign of life', () => {
    const { runner, thoughts, view, live } = thinking();
    live.record.status = 'idle';
    runner.late({ kind: 'thinking', text: 'The background task finished' });
    assert.deepEqual(thoughts, [null]);
    assert.equal(view().thought, null);
  });

  it('shows only the end of a long thought', () => {
    const { runner, view } = thinking();
    runner.send({ kind: 'thinking', text: `**Planning** ${'word '.repeat(100)}the end` });
    const thought = view().thought!;
    assert.ok(thought.startsWith('…'));
    assert.ok(thought.endsWith('word the end'));
    assert.ok(thought.length <= 241);
  });
});

describe('a worker gone silent with no step running', () => {
  const silent = () => {
    const o = office();
    const live = o.manager['live'].get(o.id)!;
    o.runner.send({ kind: 'text_delta', text: 'Starting the sleep.' });
    live.record.status = 'working';
    o.manager['watch'](live);
    live.lastEventAt = Date.now() - 30_000;
    o.runner.found = { alive: true, pid: 4242, answering: 'yes' };
    const asked: Array<{ pid: number; shape: CliShape | undefined }> = [];
    let running = [{ command: 'sleep 120', seconds: 40, cpu: 0 }];
    o.manager['listCommands'] = async (pid: number, shape?: CliShape) => {
      asked.push({ pid, shape });
      return running;
    };
    const look = () => o.manager['lookAround'](live);
    return { ...o, live, asked, look, set: (r: typeof running) => (running = r) };
  };

  it('shows what its CLI has running, timed from when it started', async () => {
    const { look, view, asked } = silent();
    const before = Date.now();
    await look();
    const [command] = view().backgroundCommands!;
    assert.equal(command?.command, 'sleep 120');
    assert.equal(command?.cpu, 0);
    const since = new Date(command!.since).getTime();
    assert.ok(since <= before - 39_000 && since >= before - 41_000 - 1000);
    assert.deepEqual(asked, [{ pid: 4242, shape: undefined }]);
  });

  it('looks under the CLI an adapter starts, for each runner that has one', async () => {
    for (const mode of ['claude', 'copilot', 'codex'] as const) {
      const { manager, look, asked, id } = silent();
      Object.defineProperty(manager['live'].get(id)!.runner, 'mode', { value: mode });
      await look();
      assert.deepEqual(asked, [{ pid: 4242, shape: CLI_SHAPES[mode] }], mode);
    }
  });

  it('does not look before the silence has gone on a while', async () => {
    const { look, live, asked } = silent();
    live.lastEventAt = Date.now();
    await look();
    assert.deepEqual(asked, []);
  });

  it('does not look while a step of its own is running', async () => {
    const { look, runner, asked, view } = silent();
    runner.send({ kind: 'tool_start', callId: 'c1', tool: 'Bash', label: 'Running npm test', plain: 'Running the tests' });
    await look();
    assert.deepEqual(asked, []);
    assert.deepEqual(view().backgroundCommands, []);
  });

  it('clears them when a step starts', async () => {
    const { look, runner, view } = silent();
    await look();
    runner.send({ kind: 'tool_start', callId: 'c1', tool: 'Bash', label: 'Running npm test', plain: 'Running the tests' });
    assert.deepEqual(view().backgroundCommands, []);
  });

  it('keeps a command on the same clock from one look to the next, and drops it once it is gone', async () => {
    const { look, view, set } = silent();
    await look();
    const first = view().backgroundCommands![0]!.since;
    set([{ command: 'sleep 120', seconds: 56, cpu: 0 }]);
    await look();
    assert.equal(view().backgroundCommands![0]!.since, first);
    set([]);
    await look();
    assert.deepEqual(view().backgroundCommands, []);
  });

  it('stops looking, and clears what it found, when the turn ends', async () => {
    const { look, runner, live, view } = silent();
    await look();
    assert.equal(view().backgroundCommands!.length, 1);
    runner.send({ kind: 'turn_end', text: '' });
    assert.equal(live.lookTimer, null);
    assert.deepEqual(view().backgroundCommands, []);
  });
});

describe('a worker waiting on agents it sent off', () => {
  it('says so on its desk and in its record, and moves on once they are back', () => {
    const { runner, view, manager, id } = office();
    manager['live'].get(id)!.record.status = 'working';
    const helper = { name: 'Sleep A', task: 'sleep 60', since: new Date().toISOString() };

    runner.helpers = [helper, { ...helper, name: 'Sleep B' }];
    runner.send({ kind: 'background', agents: runner.helpers, waiting: true });
    assert.equal(view().bubble, 'Waiting on 2 background agents');
    assert.deepEqual(view().backgroundAgents?.map((h) => h.name), ['Sleep A', 'Sleep B']);

    // Their own steps go into the chat, and leave the bubble on the wait.
    runner.send({ kind: 'tool_start', callId: 'c1', tool: 'execute', label: '`sleep 60`', plain: 'Running a command' });
    assert.equal(view().bubble, 'Waiting on 2 background agents');

    runner.helpers = [helper];
    runner.send({ kind: 'background', agents: runner.helpers, waiting: true });
    assert.equal(view().bubble, 'Waiting on 1 background agent');

    runner.helpers = [];
    runner.send({ kind: 'background', agents: [], waiting: false });
    assert.equal(view().bubble, 'Going through what they found');
    assert.deepEqual(view().backgroundAgents, []);
  });

  it('says so on the desk of a reviewer, and of one whose agents are of unknown status', () => {
    const { runner, view, manager, id } = office();
    const live = manager['live'].get(id)!;
    live.record.status = 'reviewing';
    live.record.reviewingId = 'a-bo';
    const since = new Date().toISOString();

    runner.helpers = [{ name: 'Explore', task: '', since, state: 'running' }];
    runner.send({ kind: 'background', agents: runner.helpers, waiting: false });
    assert.equal(view().bubble, '1 background agent running');

    runner.helpers = [{ name: 'Explore', task: '', since, state: 'unknown' }];
    runner.send({ kind: 'background', agents: runner.helpers, waiting: false });
    assert.equal(view().bubble, '1 background agent with unknown status');
  });

  it('leaves the bubble of a worker whose turn is over alone', () => {
    const { runner, view, manager, id } = office();
    manager['live'].get(id)!.record.status = 'review';
    manager['live'].get(id)!.record.bubble = 'Done';
    runner.late({ kind: 'background', agents: [], waiting: false });
    assert.equal(view().bubble, 'Done');
  });
});

describe('telling a chat from before the update who the user is', () => {
  const rule = (name: string) => `You work for ${name}. Call them ${name} when you talk to them here.`;

  afterEach(() => setActiveUsername(null));

  function asleep() {
    const o = office();
    o.runner['_started'] = false;
    o.manager['live'].get(o.id)!.record.status = 'idle';
    const next = new FakeRunner({ worktreePath: '/tmp/agent-office-test' });
    o.manager['makeRunner'] = () => next;
    return { ...o, next };
  }

  it('tells a woken chat once, and again when the name changes', async () => {
    setActiveUsername('sebastian');
    const { manager, id, next, transcript } = asleep();

    await manager.sendMessage(id, 'hi');
    await manager.sendMessage(id, 'again');
    setActiveUsername('seb');
    await manager.sendMessage(id, 'and again');

    assert.deepEqual(next.prompts, [`${rule('sebastian')}\n\nhi`, 'again', `${rule('seb')}\n\nand again`]);
    assert.deepEqual(transcript(), [
      { role: 'brief', text: rule('sebastian') },
      { role: 'you', text: 'hi' },
      { role: 'you', text: 'again' },
      { role: 'brief', text: rule('seb') },
      { role: 'you', text: 'and again' },
    ]);
  });

  it('tells a chat picked back up before its nudge', async () => {
    setActiveUsername('sebastian');
    const { manager, id, next, transcript } = asleep();

    await manager.resume(id);
    assert.deepEqual(next.prompts, [`${rule('sebastian')}\n\nYou were interrupted. Re-read your worktree to see where you got to, then carry on with the work order.`]);
    assert.deepEqual(transcript().map((m) => m.role), ['brief', 'you']);
  });

  it('leaves a chat whose brief already names the user alone', async () => {
    setActiveUsername('sebastian');
    const { manager, id, next } = asleep();
    manager['repos'].addMessage(id, 0, 'brief', `## House rules\n- ${rule('sebastian')}`, []);
    manager['repos'].addMessage(id, 0, 'agent', 'On it.', []);

    await manager.sendMessage(id, 'hi');
    assert.deepEqual(next.prompts, ['hi']);
  });

  it('tells it again on a rename back to an earlier name, before and after a restart', async () => {
    const { manager, id, next } = asleep();
    const repos = manager['repos'];
    for (const name of ['sebastian', 'seb', 'sebastian']) {
      setActiveUsername(name);
      await manager.sendMessage(id, name);
      repos.addMessage(id, 0, 'agent', `Hi ${name}.`, []);
    }
    assert.deepEqual(next.prompts, ['sebastian', 'seb', 'sebastian'].map((name) => `${rule(name)}\n\n${name}`));

    setActiveUsername('seb');
    const restarted = new AgentManager(structuredClone(DEFAULT_CONFIG), repos, {} as WorkSources, new EventBus(), { onAnswer() {} } as unknown as Game);
    restarted.restoreFromDb();
    const after = new FakeRunner({ worktreePath: '/tmp/agent-office-test' });
    restarted['makeRunner'] = () => after;
    await restarted.sendMessage(id, 'back again');
    assert.deepEqual(after.prompts, [`${rule('seb')}\n\nback again`]);
  });

  it('tells it again after a wake that failed to start', async () => {
    setActiveUsername('sebastian');
    const { manager, id } = asleep();
    const broken = new FakeRunner({ worktreePath: '/tmp/agent-office-test' });
    broken.start = async () => { throw new Error('CLI missing'); };
    const next = new FakeRunner({ worktreePath: '/tmp/agent-office-test' });
    const runners = [broken, next];
    manager['makeRunner'] = () => runners.shift()!;

    await manager.sendMessage(id, 'hi');
    assert.deepEqual(broken.prompts, []);
    await manager.resume(id);
    assert.match(next.prompts[0]!, new RegExp(`^${rule('sebastian').replace(/\./g, '\\.')}\n\nYou were interrupted\\.`));
  });
});

describe('resuming a worker', () => {
  function resumable(started: boolean, status: Agent['status']) {
    const o = office();
    o.runner['_started'] = started;
    o.manager['live'].get(o.id)!.record.status = status;
    const next = new FakeRunner({ worktreePath: '/tmp/agent-office-test' });
    o.manager['makeRunner'] = () => next;
    return { ...o, next };
  }

  it('tells one whose turn simply ended to carry on', async () => {
    const { manager, next, id } = resumable(true, 'idle');

    await manager.resume(id);
    assert.deepEqual(next.prompts, ['Carry on with the work order.']);
  });

  it('tells one whose session was gone that it was interrupted', async () => {
    const { manager, next, id } = resumable(false, 'idle');

    await manager.resume(id);
    assert.match(next.prompts[0]!, /^You were interrupted\./);
  });

  it('tells one that errored that it was interrupted', async () => {
    const { manager, next, id } = resumable(true, 'error');

    await manager.resume(id);
    assert.match(next.prompts[0]!, /^You were interrupted\./);
  });

  it('offers Retry when the CLI answers a turn with a failed request', async () => {
    const { manager, runner, next, view, said, id } = resumable(true, 'working');
    const error = 'Error: RetriableError: [aborted] Client network socket disconnected before secure TLS connection was established';

    runner.send({ kind: 'text_delta', text: error });
    runner.send({ kind: 'turn_end', text: 'end_turn' });

    assert.equal(view().status, 'error');
    assert.equal(view().errorAction, 'retry');
    assert.equal(view().lastError, error);
    assert.ok(!said().includes(error));

    await manager.resume(id);
    assert.equal(view().status, 'working');
    assert.match(next.prompts[0]!, /^You were interrupted\./);
  });

  it('offers Retry when a failed request ends what the worker said', async () => {
    const { manager, runner, next, view, said, id } = resumable(true, 'working');
    const error = 'Error: RetriableError: [unavailable] Error';

    runner.send({ kind: 'text_delta', text: 'Let me check the test file:' });
    runner.send({ kind: 'text_delta', text: `Let me run it.\n\n${error}` });
    runner.send({ kind: 'turn_end', text: 'end_turn' });

    assert.equal(view().status, 'error');
    assert.equal(view().errorAction, 'retry');
    assert.equal(view().lastError, error);
    assert.ok(said().includes('Let me check the test file:Let me run it.'));
    assert.ok(!said().some((t) => t.includes(error)));

    await manager.resume(id);
    assert.equal(view().status, 'working');
    assert.match(next.prompts[0]!, /^You were interrupted\./);
  });
});

describe('switching a worker to another agent', () => {
  it('saves the destination setup before building its runner, while handing off with the old setup', async () => {
    const o = office();
    const live = o.manager['live'].get(o.id)!;
    Object.assign(live.record, { status: 'idle', chatId: 'cursor-chat', chosenModel: 'old-model', effort: 'high' });
    o.manager['cfg'].agents.runnerDefaults = { claude: { model: 'sonnet', effort: 'low' } };
    const next = new FakeRunner({ worktreePath: '/tmp/agent-office-test' });
    let built: unknown;
    let handedOff: unknown;
    o.manager['makeRunner'] = (record) => {
      built = { model: record.chosenModel, effort: record.effort, permission: record.permission };
      return next;
    };
    o.manager['askHandoff'] = async (record) => {
      handedOff = { model: record.chosenModel, effort: record.effort };
      return 'Carry on.';
    };

    const switched = await o.manager.switchRunner(o.id, 'claude');
    assert.deepEqual(built, { model: 'sonnet', effort: 'low', permission: 'standard' });
    assert.deepEqual(handedOff, { model: 'old-model', effort: 'high' });
    for (const record of [switched, o.view(), o.manager['repos'].getAgent(o.id)!]) {
      assert.equal(record.chosenModel, 'sonnet');
      assert.equal(record.effort, 'low');
    }
  });

  it('uses the destination menu when it has no saved default, and leaves a same-agent switch alone', async () => {
    const o = office();
    const live = o.manager['live'].get(o.id)!;
    Object.assign(live.record, { status: 'idle', chosenModel: 'opus', effort: 'high' });
    o.manager['menus'].set('codex', {
      models: [{ value: 'gpt-test', label: 'Test model' }],
      efforts: [{ value: 'medium', label: 'Medium' }],
      startedOn: { model: 'gpt-test', effort: 'medium' },
    });
    o.manager['makeRunner'] = () => new FakeRunner({ worktreePath: '/tmp/agent-office-test' });
    const unchanged = await o.manager.switchRunner(o.id, 'acp');
    assert.equal(unchanged.chosenModel, 'opus');
    assert.equal(unchanged.effort, 'high');

    const switched = await o.manager.switchRunner(o.id, 'codex');
    assert.equal(switched.chosenModel, 'gpt-test');
    assert.equal(switched.effort, 'medium');
  });

  /** Ada mid-ticket on her own chat, then switched to Claude Code. */
  async function switched(opts: { handoff?: () => Promise<string>; setup?: (record: Agent) => void } = {}) {
    const o = office();
    const live = o.manager['live'].get(o.id)!;
    live.record.status = 'idle';
    live.record.chatId = 'cursor-chat';
    const repos = o.manager['repos'];
    repos.addMessage(o.id, live.record.conversationId, 'you', 'Use the blue button, not the red one.');
    repos.addMessage(o.id, live.record.conversationId, 'agent', 'Done the form; the button is next.');
    opts.setup?.(live.record);
    const next = new FakeRunner({ worktreePath: '/tmp/agent-office-test' });
    o.manager['makeRunner'] = () => next;
    const asked: Array<{ mode: RunnerMode; chatId: string; prompt: string }> = [];
    o.manager['askHandoff'] = async (_record: Agent, mode: RunnerMode, chatId: string, prompt: string) => {
      asked.push({ mode, chatId, prompt });
      return (opts.handoff ?? (async () => 'The form is done. Next: the blue button.'))();
    };
    await o.manager.switchRunner(o.id, 'claude');
    // The switch opened a new conversation, so read that one.
    const transcript = () => repos.listMessages(o.view().conversationId).map((m) => ({ role: m.role, text: m.text }));
    return { ...o, next, transcript, asked };
  }

  it('asks the old agent for a handoff on its own chat, and briefs the new one with it', async () => {
    const { manager, next, id, transcript, asked } = await switched();
    assert.equal(asked.length, 1);
    assert.equal(asked[0]!.mode, 'acp');
    assert.equal(asked[0]!.chatId, 'cursor-chat');
    assert.match(asked[0]!.prompt, /switching this work to Claude Code/);
    assert.deepEqual(transcript()[0], { role: 'brief', text: 'Handoff from Cursor:\n\nThe form is done. Next: the blue button.' });

    await manager.resume(id);
    assert.match(next.prompts[0]!, /here is what it left you\.\n\nHandoff from Cursor:\n\nThe form is done/);
  });

  it('sends a recap of the old chat instead when the old agent is out of credits', async () => {
    const { manager, next, id, transcript, asked } = await switched({
      setup: (record) => {
        record.status = 'error';
        record.errorType = 'quota';
        record.lastError = 'You are out of usage credits.';
      },
    });
    assert.equal(asked.length, 0);
    const note = transcript()[0]!;
    assert.equal(note.role, 'brief');
    assert.match(note.text, /^Recap of the last chat with Cursor\. It could not write a handoff: You are out of usage credits\./);
    assert.match(note.text, /User: Use the blue button, not the red one\.\n\nAda: Done the form; the button is next\.$/);

    await manager.resume(id);
    assert.match(next.prompts[0]!, /Recap of the last chat with Cursor/);
  });

  it('sends the recap when the handoff fails or comes back empty', async () => {
    for (const handoff of [async () => { throw new Error('Cursor did not answer within 90 seconds.'); }, async () => '  ']) {
      const { transcript, asked } = await switched({ handoff });
      assert.equal(asked.length, 1);
      assert.match(transcript()[0]!.text, /^Recap of the last chat with Cursor\. It could not write a handoff: (Cursor did not answer within 90 seconds|Cursor sent back an empty one)\./);
    }
  });

  it('hands nothing off when the worker had no chat yet', async () => {
    const o = office();
    const live = o.manager['live'].get(o.id)!;
    live.record.status = 'idle';
    o.manager['makeRunner'] = () => new FakeRunner({ worktreePath: '/tmp/agent-office-test' });
    let asked = 0;
    o.manager['askHandoff'] = async () => { asked++; return 'x'; };
    await o.manager.switchRunner(o.id, 'claude');
    assert.equal(asked, 0);
    assert.deepEqual(o.manager['repos'].listMessages(o.view().conversationId), []);
  });

  it('makes a message sent during the handoff wait for it', async () => {
    const o = office();
    const live = o.manager['live'].get(o.id)!;
    live.record.status = 'idle';
    live.record.chatId = 'cursor-chat';
    const next = new FakeRunner({ worktreePath: '/tmp/agent-office-test' });
    o.manager['makeRunner'] = () => next;
    let release!: (text: string) => void;
    o.manager['askHandoff'] = () => new Promise<string>((r) => (release = r));
    const updates: Agent[] = [];
    o.manager['bus'].subscribe((event) => {
      if (event.type === 'agent.updated' && event.agent.id === o.id) updates.push(event.agent);
    });
    const switching = o.manager.switchRunner(o.id, 'claude');
    await new Promise((r) => setImmediate(r));
    assert.equal(o.view().status, 'starting');
    assert.equal(updates.at(-1)?.chosenModel, 'opus', 'publish the destination model while the handoff is still running');
    assert.equal(updates.at(-1)?.effort, 'medium');
    assert.equal(updates.at(-1)?.status, 'starting');
    const sending = o.manager.sendMessage(o.id, 'keep going');
    release('Halfway through.');
    await Promise.all([switching, sending]);
    assert.match(next.prompts[0]!, /Handoff from Cursor:\n\nHalfway through\./);
  });

  it('keeps a message pending while the old runner is being disposed', async () => {
    const o = office();
    const live = o.manager['live'].get(o.id)!;
    live.record.status = 'idle';
    live.record.chatId = 'cursor-chat';
    await o.runner.start();
    let releaseDispose!: () => void;
    o.runner.dispose = () => new Promise<void>((resolve) => { releaseDispose = resolve; });
    const next = new FakeRunner({ worktreePath: '/tmp/agent-office-test' });
    o.manager['makeRunner'] = () => next;
    o.manager['askHandoff'] = async () => 'Carry on.';

    const switching = o.manager.switchRunner(o.id, 'claude');
    assert.equal(o.view().status, 'starting');
    const sending = o.manager.sendMessage(o.id, 'keep going');
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(o.runner.prompts, []);
    releaseDispose();
    await Promise.all([switching, sending]);
    assert.match(next.prompts[0]!, /Carry on/);
    assert.equal(o.view().queuedMessages, 1);
    next.send({ kind: 'turn_end', text: 'end_turn' });
    assert.ok(next.prompts.some((prompt) => prompt.includes('keep going')));
  });

  it('can retry when building the destination runner fails', async () => {
    const o = office();
    o.manager['live'].get(o.id)!.record.status = 'idle';
    o.manager['makeRunner'] = () => { throw new Error('Could not build the destination runner'); };
    await assert.rejects(() => o.manager.switchRunner(o.id, 'claude'), /Could not build/);
    assert.notEqual(o.view().status, 'starting');
    o.manager['makeRunner'] = () => new FakeRunner({ worktreePath: '/tmp/agent-office-test' });
    await assert.doesNotReject(() => o.manager.switchRunner(o.id, 'acp'));
  });

  it('briefs the new agent on the work order when it is resumed, not just nudges it', async () => {
    const { manager, next, id, view, transcript } = await switched();
    assert.equal(view().needsBrief, true);

    await manager.resume(id);
    assert.equal(next.prompts.length, 1);
    assert.match(next.prompts[0]!, /^Carry on with ASK-1: test/);
    assert.equal(transcript().at(-1)?.role, 'brief');
  });

  it('briefs it first when it is woken by a message instead', async () => {
    const { manager, next, id, transcript } = await switched();

    await manager.sendMessage(id, 'keep going');
    const [brief, typed] = transcript().slice(-2);
    assert.equal(brief?.role, 'brief');
    assert.deepEqual(typed, { role: 'you', text: 'keep going' });
    assert.deepEqual(next.prompts, [brief?.text]);
  });

  it('remembers across a restart, and stops once the new chat has started', async () => {
    const { manager, next, id, view } = await switched();
    assert.equal(manager['repos'].getAgent(id)?.needsBrief, true);

    await manager.resume(id);
    next.late({ kind: 'session', chatId: 'claude-chat' });
    assert.equal(view().needsBrief, false);
    assert.equal(manager['repos'].getAgent(id)?.needsBrief, false);
  });
});

describe('picking workers back up after a restart', () => {
  /** An office reopened over these workers, each left as the last run saved it. */
  function reopened(left: Array<Pick<Agent, 'name' | 'status'> & Partial<Pick<Agent, 'errorType' | 'reviewerId' | 'reviewingId'>>>, setup: (cfg: typeof DEFAULT_CONFIG) => void = () => {}) {
    const repos = new Repositories(openDb(':memory:'));
    const bus = new EventBus();
    const toasts: string[] = [];
    bus.subscribe((e) => {
      if (e.type === 'toast') toasts.push(e.toast.text);
    });
    const cfg = structuredClone(DEFAULT_CONFIG);
    setup(cfg);
    left.forEach((w, i) => repos.insertAgent({
      ...seated(w.name, i), status: w.status, errorType: w.errorType ?? null,
      reviewerId: w.reviewerId ?? null, reviewingId: w.reviewingId ?? null, createdAt: new Date(Date.UTC(2026, 9, 17, 0, i)).toISOString(),
    }));
    const manager = new AgentManager(cfg, repos, {} as WorkSources, bus, { onAnswer() {} } as unknown as Game);
    manager.restoreFromDb();
    const started: string[] = [];
    const runners = new Map<string, FakeRunner>();
    manager['makeRunner'] = (record: Agent) => {
      started.push(record.name);
      const runner = new FakeRunner({ worktreePath: '/tmp/agent-office-test' });
      runners.set(record.name, runner);
      return runner;
    };
    const status = (name: string) => manager.listAgents().find((a) => a.name === name)!.status;
    return { manager, repos, toasts, started, status, runners };
  }

  it('resumes the ones the restart cut off mid-turn', async () => {
    const { manager, started, status, toasts } = reopened([
      { name: 'Ada', status: 'working' },
      { name: 'Bo', status: 'needs_you' },
      { name: 'Cy', status: 'idle' },
    ]);

    await manager.resumeCrashed();
    assert.deepEqual(started, ['Ada', 'Bo']);
    assert.equal(status('Ada'), 'working');
    assert.equal(status('Cy'), 'idle');
    assert.deepEqual(toasts, ['Picked 2 workers back up where they left off.']);
  });

  it('tells a worker with no worktree yet so, not to re-read its worktree', async () => {
    const { manager, runners } = reopened([{ name: 'Ada', status: 'working' }]);
    manager['live'].get('a-ada')!.record.repoPath = '/repos/web';

    await manager.resumeCrashed();
    const [told] = runners.get('Ada')!.prompts;
    assert.match(told!, /You have no worktree yet, so nothing can change outside your notes folder/);
    assert.doesNotMatch(told!, /Re-read your worktree|carry on with the work order/);
  });

  it("leaves a worker alone whose repo's automation is stopped, so a restart cannot bypass Stop now", async () => {
    const { manager, started } = reopened([
      { name: 'Ada', status: 'working' },
      { name: 'Bo', status: 'working' },
    ]);
    const ada = manager.listAgents().find((a) => a.name === 'Ada')!;
    manager.automation = { autoStarts: () => false, onTurnEnd: () => undefined, mayResume: (r) => r.id !== ada.id, onWorkerLeft: () => undefined, onReviewed: () => false, jobHold: () => null, publishNow: async () => ({ prUrl: null }) };
    await manager.resumeCrashed();
    assert.deepEqual(started, ['Bo']);
  });

  it('tells automation when a worker is fired, so the work it held is let go', async () => {
    const { manager } = reopened([{ name: 'Ada', status: 'idle' }]);
    const ada = manager.listAgents().find((a) => a.name === 'Ada')!;
    const left: string[] = [];
    manager.automation = { autoStarts: () => false, onTurnEnd: () => undefined, mayResume: () => true, onWorkerLeft: (id, how) => void left.push(`${id}:${how}`), onReviewed: () => false, jobHold: () => null, publishNow: async () => ({ prUrl: null }) };
    await manager.fire(ada.id, { removeWorktree: false });
    assert.deepEqual(left, [`${ada.id}:fired`]);
  });

  it('puts a reviewer back to reviewing, and a worker back to fixing its findings', async () => {
    const { manager, started, status, runners } = reopened([
      { name: 'Ada', status: 'fixing_findings', reviewerId: 'a-wren' },
      { name: 'Wren', status: 'reviewing', reviewingId: 'a-ada' },
    ]);
    assert.equal(status('Wren'), 'idle');

    await manager.resumeCrashed();
    assert.deepEqual(started, ['Ada', 'Wren']);
    assert.equal(status('Ada'), 'fixing_findings');
    assert.equal(status('Wren'), 'reviewing');
    // The reviewer is told to finish its review, not to carry on with a work order.
    const [told] = runners.get('Wren')!.prompts;
    assert.match(told!, /finish the review with one call to the office `send_findings` tool/);
    assert.doesNotMatch(told!, /work order/);
  });

  it('still goes back to fixing on Retry when the restart resume would not start', async () => {
    const { manager, status, runners } = reopened([
      { name: 'Ada', status: 'fixing_findings', reviewerId: 'a-wren' },
      { name: 'Wren', status: 'reviewing', reviewingId: 'a-ada' },
    ]);
    const makeRunner = manager['makeRunner'];
    let first = true;
    manager['makeRunner'] = (record: Agent, chatId: string | null) => {
      const runner = makeRunner(record, chatId) as FakeRunner;
      if (record.name === 'Ada' && first) {
        first = false;
        runner.start = async () => { throw new Error('spawn failed'); };
      }
      return runner;
    };

    await manager.resume('a-ada');
    assert.equal(status('Ada'), 'error');
    await manager.resume('a-ada');
    assert.equal(status('Ada'), 'fixing_findings');
    assert.ok(runners.get('Ada'));
  });

  it('retries a crash, but not a sign-in or quota error', async () => {
    const { manager, started, toasts } = reopened([
      { name: 'Ada', status: 'error', errorType: 'process' },
      { name: 'Bo', status: 'error', errorType: 'auth' },
      { name: 'Cy', status: 'error', errorType: 'quota' },
    ]);

    await manager.resumeCrashed();
    assert.deepEqual(started, ['Ada']);
    assert.deepEqual(toasts, ['Picked Ada back up where they left off.']);
  });

  it('never resumes Pam', async () => {
    const { manager, repos, started } = reopened([]);
    repos.updateAgent(PAM_ID, { status: 'error', errorType: 'process' });
    manager['interrupted'] = [PAM_ID];

    await manager.resumeCrashed();
    assert.deepEqual(started, []);
  });

  it('stops once the desks are full', async () => {
    const { manager, started } = reopened(
      [{ name: 'Ada', status: 'working' }, { name: 'Bo', status: 'working' }, { name: 'Cy', status: 'working' }],
      (cfg) => { cfg.agents.maxConcurrent = 2; },
    );

    await manager.resumeCrashed();
    assert.deepEqual(started, ['Ada', 'Bo']);
  });

  it('resumes nobody when resumeOnStart is off', async () => {
    const { manager, started, toasts } = reopened(
      [{ name: 'Ada', status: 'working' }, { name: 'Bo', status: 'error', errorType: 'process' }],
      (cfg) => { cfg.agents.resumeOnStart = false; },
    );

    await manager.resumeCrashed();
    assert.deepEqual(started, []);
    assert.deepEqual(toasts, []);
  });
});

describe('picking a desk', () => {
  it('seats new workers at random free desks, never a taken one', () => {
    const { manager } = office(['Ada', 'Bo']);
    const picks = new Set<number>();
    for (let i = 0; i < 200; i++) picks.add(manager['freeDesk']('main'));

    assert.ok(!picks.has(0) && !picks.has(1));
    assert.ok(picks.size > 5);
  });
});

describe('analyzing before a worktree exists', () => {
  function analyzing(opts: { kind?: Agent['kind']; autoApprove?: boolean } = {}) {
    const root = mkdtempSync(join(tmpdir(), 'ao-lazy-'));
    const repo = join(root, 'repo');
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    execFileSync('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']);

    const o = office(['Ada'], { autoApprove: opts.autoApprove ?? false });
    const l = o.manager['live'].get(o.id)!;
    const job = {
      kind: opts.kind ?? 'ask',
      ticketKey: opts.kind === 'ticket' ? 'jira:MP-9' : 'ASK-1',
      repoPath: repo,
      baseBranch: 'main',
      branch: null,
      worktreePath: join(root, 'notes'),
    };
    Object.assign(l.record, job);
    // Saved too, so an office reopened on the same database finds it.
    o.manager['repos'].updateAgent(o.id, job);
    o.manager['cfg'].worktrees.root = join(root, 'worktrees');

    const moved: string[] = [];
    (o.manager as unknown as { sources: WorkSources }).sources = {
      resolve: (id: string) => ({
        key: id.split(':')[1],
        source: {
          name: 'Jira',
          markInProgress: async (key: string) => void moved.push(key),
          get: async (key: string) => {
            if (!/^MP-\d+$/.test(key)) throw new Error(`${key} not found`);
            return { ticket: { key, summary: `Title of ${key}` }, body: 'Fix it', pullRequestUrls: [] };
          },
          brief: (_d: unknown, ctx: { note?: string; branch: string | null }) => `brief on ${ctx.branch}\n${ctx.note}`,
        },
      }),
      all: () => [],
    } as unknown as WorkSources;

    const made: Array<{ readOnlyRepo: string | null; runner: FakeRunner }> = [];
    const real = o.manager['makeRunner'].bind(o.manager);
    o.manager['makeRunner'] = (record: Agent, chatId: string | null) => {
      const readOnlyRepo = (real(record, chatId) as unknown as { opts: { readOnlyRepo: string | null } }).opts.readOnlyRepo;
      const runner = new FakeRunner({ worktreePath: record.worktreePath });
      runner['_started'] = true;
      made.push({ readOnlyRepo, runner });
      return runner;
    };

    const finish = (text: string) => {
      o.runner.send({ kind: 'text_delta', text });
      o.runner.send({ kind: 'turn_end', text: 'end_turn' });
    };
    return { ...o, l, repo, root, moved, made, finish };
  }

  it('holds a plan for the user and creates nothing yet', () => {
    const { finish, view, root } = analyzing();
    finish('Read it all.\n\nSTART_WORK: change a.ts to fix the bug, then run the tests.');

    assert.equal(view().workPlan, 'change a.ts to fix the bug, then run the tests.');
    assert.equal(view().status, 'needs_you');
    assert.equal(view().branch, null);
    assert.equal(existsSync(join(root, 'worktrees')), false);
  });

  it('holds a plan written after a command in the same turn', () => {
    const { runner, manager, view } = analyzing();
    const toasts: string[] = [];
    manager['bus'].subscribe((e) => {
      if (e.type === 'toast') toasts.push(e.toast.text);
    });
    runner.send({ kind: 'text_delta', text: 'Let me check one thing.' });
    runner.send({ kind: 'tool_start', callId: 'c1', tool: 'Bash', label: '`git log`', plain: 'Checking the history of changes' });
    runner.send({ kind: 'tool_end', callId: 'c1', tool: 'Bash', ok: true });
    runner.send({ kind: 'text_delta', text: 'START_WORK: fix the modal' });
    runner.send({ kind: 'turn_end', text: 'end_turn' });

    assert.equal(view().workPlan, 'fix the modal');
    assert.equal(view().status, 'needs_you');
    assert.ok(toasts.some((t) => /wants to start work/.test(t)));
  });

  it('creates the worktree on approval and briefs a fresh session with the plan', async () => {
    const { finish, manager, id, view, made, moved } = analyzing({ kind: 'ticket' });
    finish('START_WORK: fix it');

    await manager.startWork(id);

    const agent = view();
    assert.match(agent.branch ?? '', /^MP-9-/);
    assert.ok(existsSync(agent.worktreePath));
    assert.equal(agent.workPlan, null);
    assert.equal(agent.status, 'working');
    assert.deepEqual(moved, ['MP-9']);
    const next = made.at(-1)!;
    assert.equal(next.readOnlyRepo, null);
    assert.match(next.runner.prompts[0]!, /The user approved this plan of yours[\s\S]*fix it/);
  });

  /** The office reopened on the same database, as after an update restarts it. */
  function restarted(o: ReturnType<typeof analyzing>) {
    const manager = new AgentManager(o.manager['cfg'], o.manager['repos'], o.manager['sources'], new EventBus(), { onAnswer() {} } as unknown as Game);
    manager.restoreFromDb();
    const runners: FakeRunner[] = [];
    manager['makeRunner'] = (record: Agent) => {
      const runner = new FakeRunner({ worktreePath: record.worktreePath });
      runners.push(runner);
      return runner;
    };
    const view = () => manager.listAgents().find((a) => a.id === o.id)!;
    return { manager, view, runners };
  }

  /** Holds Start work in the middle of setting up the worktree, as a restart there would. */
  const stuckInSetup = (o: ReturnType<typeof analyzing>) => {
    o.manager['existingWorktreeFor'] = () => new Promise(() => {});
  };

  it('keeps the plan through a restart in the middle of setting up the worktree, with Start work back', async () => {
    const o = analyzing();
    o.finish('START_WORK: fix it');
    stuckInSetup(o);
    void o.manager.startWork(o.id);
    assert.equal(o.view().status, 'starting');
    assert.equal(o.view().workPlan, null, 'the plan leaves the screen once Start work is clicked');

    const { manager, view } = restarted(o);
    assert.equal(view().workPlan, 'fix it');
    assert.equal(view().branch, null);
    assert.equal(view().status, 'needs_you');
    assert.equal(view().bubble, 'Wants to start work');

    await manager.startWork(o.id);
    assert.match(view().branch ?? '', /^agent-office-ask-1-/);
    assert.ok(existsSync(view().worktreePath));
    assert.equal(view().workPlan, null);
    assert.equal(manager['repos'].getAgent(o.id)?.workPlan, null);
  });

  it('keeps the worktree, not the plan, through a restart once it is set up', async () => {
    const o = analyzing();
    o.finish('START_WORK: fix it');
    await o.manager.startWork(o.id);

    const { view } = restarted(o);
    assert.match(view().branch ?? '', /^agent-office-ask-1-/);
    assert.equal(view().workPlan, null);
  });

  it('does not tell a worker cut off while starting its plan to carry on', async () => {
    const o = analyzing();
    o.finish('START_WORK: fix it');
    stuckInSetup(o);
    void o.manager.startWork(o.id);

    const { manager, view, runners } = restarted(o);
    await manager.resumeCrashed();
    assert.deepEqual(runners, []);
    assert.equal(view().status, 'needs_you');
  });

  it("starts an automatic job's plan again by itself after a restart", async () => {
    const o = analyzing();
    o.l.record.autoStart = true;
    o.manager['repos'].updateAgent(o.id, { autoStart: true });
    stuckInSetup(o);
    o.finish('START_WORK: fix it');
    assert.equal(o.view().status, 'starting');

    const { manager, view, runners } = restarted(o);
    await manager.resumeCrashed();
    assert.match(view().branch ?? '', /^agent-office-ask-1-/);
    assert.equal(view().status, 'working');
    assert.match(runners.at(-1)!.prompts[0]!, /## Your approved plan\n\nfix it/);
  });

  describe('an edit refused for having no worktree', () => {
    const note = `[Office note: an edit of yours was refused. ${NO_WORKTREE_YET}]`;
    const refused = (runner: FakeRunner, reply = 'I could not write it.') => {
      runner.send({ kind: 'tool_start', callId: 'c1', tool: 'edit', label: 'Edit a.ts', plain: 'Editing a.ts' });
      runner.send({ kind: 'tool_end', callId: 'c1', tool: 'edit', ok: false, output: NO_WORKTREE_YET });
      runner.send({ kind: 'text_delta', text: reply });
      runner.send({ kind: 'turn_end', text: 'end_turn' });
    };

    const tick = () => new Promise((resolve) => setImmediate(resolve));

    it('tells the agent why as soon as its turn ends, once, and with the next message after that', async () => {
      const { runner, manager, id, said, view } = analyzing();
      runner['_started'] = true;
      refused(runner);
      await tick();
      assert.ok(said().includes(NO_WORKTREE_YET), 'the step in chat says why');
      assert.deepEqual(runner.prompts, [note]);
      assert.equal(view().status, 'working');

      // Refused again in the turn it was told: no second note on its own.
      refused(runner);
      await tick();
      assert.deepEqual(runner.prompts, [note]);

      await manager.sendMessage(id, 'try again');
      await manager.sendMessage(id, 'and again');
      assert.deepEqual(runner.prompts.slice(1), [`${note}\n\ntry again`, 'and again']);
    });

    it('waits for the answer when the turn ends on a question', async () => {
      const { runner } = analyzing();
      runner['_started'] = true;
      refused(runner, 'Should I try another way?');
      await tick();
      assert.deepEqual(runner.prompts, []);
    });

    it('waits for the answer when the question has buttons under it', async () => {
      const { runner, view } = analyzing();
      runner['_started'] = true;
      refused(runner, 'Shall I try another way?\n\nSUGGESTIONS:\n- Go ahead\n- Hold off');
      await tick();
      assert.deepEqual(runner.prompts, []);
      assert.equal(view().status, 'needs_you');
    });

    it('keeps the explanation to itself once the plan in the same turn has its worktree', async () => {
      const { runner, manager, id, made } = analyzing();
      runner['_started'] = true;
      refused(runner, 'START_WORK: fix the test');
      await tick();
      assert.deepEqual(runner.prompts, []);

      await manager.startWork(id);
      const worktree = made.at(-1)!.runner;
      worktree.send({ kind: 'text_delta', text: 'Fixed it.' });
      worktree.send({ kind: 'turn_end', text: 'end_turn' });
      await tick();
      await manager.sendMessage(id, 'thanks');
      assert.equal(worktree.prompts.length, 2);
      assert.ok(worktree.prompts.every((p) => !p.includes('Office note')));
    });

    it("still files a research worker's ticket draft from the same turn", async () => {
      const { runner, manager, id } = analyzing({ kind: 'research' });
      runner['_started'] = true;
      const heard: string[] = [];
      manager.onTicketDraft = (_agentId, raw) => heard.push(raw);
      refused(runner, 'TICKET_DRAFT: Title: Add a bye file');
      await tick();
      assert.deepEqual(heard, ['Title: Add a bye file']);
      assert.deepEqual(runner.prompts, []);
      assert.notEqual(manager.listAgents().find((a) => a.id === id)!.status, 'working');
    });

    it('starts the explanation after the runner has gone idle, so it is busy with it', async () => {
      const { runner } = analyzing();
      runner['_started'] = true;
      const prompt = runner.prompt.bind(runner);
      runner.prompt = async (text: string) => {
        runner['_busy'] = true;
        return prompt(text);
      };
      refused(runner);
      // As the ACP runner does: idle only once turn_end has been handled.
      runner['_busy'] = false;
      await tick();
      assert.deepEqual(runner.prompts, [note]);
      assert.equal(runner.isBusy, true);
    });

    it("words a research worker's refused step without a plan to write", async () => {
      const { runner, said } = analyzing({ kind: 'research' });
      runner['_started'] = true;
      refused(runner);
      await tick();
      const step = said().find((t) => /outside your notes folder/.test(t));
      assert.ok(step);
      assert.doesNotMatch(step, /START_WORK/);
      assert.doesNotMatch(runner.prompts[0]!, /START_WORK/);
    });
  });

  it("does not tell a research worker resumed without a worktree to write a plan", async () => {
    const { manager, id, l, runner } = analyzing({ kind: 'research' });
    l.record.chatId = 'chat-1';
    manager['makeRunner'] = () => runner;
    await manager.resume(id);
    assert.match(runner.prompts.at(-1)!, /nothing can change outside your notes folder/);
    assert.doesNotMatch(runner.prompts.at(-1)!, /START_WORK|Re-read your worktree/);
  });

  it('names an ask after the Jira ticket its task links to', async () => {
    const { finish, manager, id, view, l } = analyzing();
    l.record.ticketSummary = 'investigate https://meltwater.atlassian.net/browse/MP-513';
    finish('START_WORK: fix it');

    await manager.startWork(id);

    assert.equal(view().branch, 'MP-513-title-of-mp-513');
    assert.equal(view().worktreePath, join(manager['cfg'].worktrees.root, 'repo', 'MP-513-title-of-mp-513'));
  });

  it('takes a bare ticket key only when Jira knows it', async () => {
    const { finish, manager, id, view, l } = analyzing();
    l.record.ticketSummary = 'Upgrade to UTF-8 for MP-77';
    finish('START_WORK: fix it');

    await manager.startWork(id);

    assert.equal(view().branch, 'MP-77-title-of-mp-77');
  });

  it('names an ask agent-office-ask-n with a description when the task names no ticket', async () => {
    const { finish, manager, id, view, l } = analyzing();
    l.record.ticketSummary = 'Upgrade to UTF-8 everywhere';
    finish('START_WORK: fix it');

    await manager.startWork(id);

    assert.equal(view().branch, 'agent-office-ask-1-upgrade-to-utf-8-everywhere');
    assert.equal(view().ticketKey, 'ASK-1');
  });

  /** A worktree the user made by hand, outside the office's worktree root. */
  function existingWorktree(repo: string, root: string, branch = 'RPT-8259-ai-report-modal') {
    const path = join(root, 'by-hand', branch);
    execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', '-b', branch, path]);
    return realpathSync(path);
  }
  const worktreeCount = (repo: string) =>
    execFileSync('git', ['-C', repo, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' }).match(/^worktree /gm)!.length;

  it('carries on in the worktree a WORKTREE: line names, and makes no new one', async () => {
    const { finish, manager, id, view, repo, root } = analyzing();
    const path = existingWorktree(repo, root);
    finish(`START_WORK: fix the modal\nWORKTREE: ${path}`);

    await manager.startWork(id);

    assert.equal(realpathSync(view().worktreePath), path);
    assert.equal(view().branch, 'RPT-8259-ai-report-modal');
    assert.equal(view().adopted, true);
    assert.equal(view().status, 'working');
    assert.equal(existsSync(join(root, 'worktrees')), false);
    assert.equal(worktreeCount(repo), 2);
    assert.doesNotMatch(execFileSync('git', ['-C', repo, 'branch'], { encoding: 'utf8' }), /agent-office-ask/);
  });

  it('carries on in the worktree on the head branch of a PR the task links to', async () => {
    const { finish, manager, id, view, l, repo, root } = analyzing();
    const path = existingWorktree(repo, root);
    execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'git@github.com:Acme/web-app.git']);
    l.record.ticketSummary = 'find the worktree we used for this pr https://github.com/acme/web-app/pull/24746';
    const asked: string[] = [];
    manager['prHeadBranch'] = async (url: string) => (asked.push(url), 'RPT-8259-ai-report-modal');
    finish('START_WORK: fix the modal');

    await manager.startWork(id);

    assert.deepEqual(asked, ['https://github.com/acme/web-app/pull/24746']);
    assert.equal(realpathSync(view().worktreePath), path);
    assert.equal(view().branch, 'RPT-8259-ai-report-modal');
    assert.equal(worktreeCount(repo), 2);
  });

  it('skips a PR on another repo, even when its head branch is here too', async () => {
    const { finish, manager, id, view, l, repo, root } = analyzing();
    existingWorktree(repo, root);
    execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://github.com/acme/web-app.git']);
    l.record.ticketSummary = 'port what https://github.com/someone/else/pull/7 did';
    const asked: string[] = [];
    manager['prHeadBranch'] = async (url: string) => (asked.push(url), 'RPT-8259-ai-report-modal');
    finish('START_WORK: port it');

    await manager.startWork(id);

    assert.deepEqual(asked, []);
    assert.match(view().branch ?? '', /^agent-office-ask-1-/);
  });

  it('reads a relative WORKTREE: path from the repo', async () => {
    const { finish, manager, id, view, repo, root } = analyzing();
    const path = existingWorktree(repo, root);
    finish('START_WORK: fix the modal\nWORKTREE: ../by-hand/RPT-8259-ai-report-modal');

    await manager.startWork(id);

    assert.equal(realpathSync(view().worktreePath), path);
  });

  it('will not put a second worker in a worktree another one is using', async () => {
    const { finish, manager, id, view, repo, root } = analyzing();
    const path = existingWorktree(repo, root);
    const bob = { ...seated('Bob', 5), id: 'a-bob', branch: 'RPT-8259-ai-report-modal', worktreePath: path, repoPath: repo };
    manager['repos'].insertAgent(bob);
    const toasts: string[] = [];
    manager['bus'].subscribe((e) => {
      if (e.type === 'toast') toasts.push(e.toast.text);
    });
    finish('START_WORK: fix the modal\nWORKTREE: RPT-8259-ai-report-modal');

    await manager.startWork(id);

    assert.match(view().branch ?? '', /^agent-office-ask-1-/);
    assert.equal(view().adopted, false);
    assert.ok(toasts.some((t) => /Bob is already working in/.test(t)));
  });

  it('does not seat a ticket worker in a worktree an ask is carrying on in', async () => {
    const { finish, manager, id, repo, root } = analyzing();
    existingWorktree(repo, root);
    finish('START_WORK: fix the modal\nWORKTREE: RPT-8259-ai-report-modal');
    await manager.startWork(id);
    Object.assign(manager['cfg'].agents, { adoptExistingWorktrees: true, adoptStatuses: ['in_progress'] });
    const before = manager.listAgents().length;

    await manager.adoptWorktrees([
      {
        key: 'jira:RPT-8259',
        source: 'jira',
        summary: 'AI report modal',
        description: null,
        type: null,
        status: 'in_progress',
        phase: null,
        points: null,
        url: null,
        assignees: [],
        assignedToMe: null,
        repo,
        fetchedAt: new Date().toISOString(),
      },
    ]);

    assert.equal(manager.listAgents().length, before);
  });

  /** The in-progress ticket existingWorktree's branch is named after. */
  const inProgress = (repo: string): Ticket => ({
    key: 'jira:RPT-8259',
    source: 'jira',
    summary: 'AI report modal',
    description: null,
    type: null,
    status: 'in_progress',
    phase: null,
    points: null,
    url: null,
    assignees: [],
    assignedToMe: null,
    repo,
    fetchedAt: new Date().toISOString(),
  });

  it('does not seat anyone again in a worktree the user fired a worker out of', async () => {
    const { manager, repo, root } = analyzing();
    const path = existingWorktree(repo, root);
    Object.assign(manager['cfg'].agents, { adoptExistingWorktrees: true, adoptStatuses: ['in_progress'] });
    const ticket = inProgress(repo);
    const adopted = () => manager.listAgents().filter((a) => a.ticketKey === ticket.key);

    await manager.adoptWorktrees([ticket]);
    const hana = adopted()[0]!;
    assert.equal(realpathSync(hana.worktreePath), path);

    await manager.fire(hana.id, { removeWorktree: true });
    assert.ok(existsSync(path));
    await manager.adoptWorktrees([ticket]);
    assert.deepEqual(adopted(), []);

    const back = await manager.rehire(hana.id);
    assert.equal(back.id, hana.id);
    assert.deepEqual(adopted().map((a) => a.id), [hana.id]);

    await manager.fire(hana.id, { removeWorktree: false });
    const fresh = existingWorktree(repo, root, 'RPT-8259-second-go');
    await manager.adoptWorktrees([ticket]);
    assert.deepEqual(adopted().map((a) => realpathSync(a.worktreePath)), [fresh]);
  });

  it('seats one worker when polls land together', async () => {
    const { manager, repo, root } = analyzing();
    existingWorktree(repo, root);
    Object.assign(manager['cfg'].agents, { adoptExistingWorktrees: true, adoptStatuses: ['in_progress'] });
    const ticket = inProgress(repo);

    await Promise.all([1, 2, 3].map(() => manager.adoptWorktrees([ticket])));

    assert.equal(manager.listAgents().filter((a) => a.ticketKey === ticket.key).length, 1);
  });

  it('makes a new worktree when nothing matches the hint', async () => {
    const { finish, manager, id, view, repo, root } = analyzing();
    existingWorktree(repo, root);
    finish('START_WORK: fix it\nWORKTREE: no-such-branch');

    await manager.startWork(id);

    assert.match(view().branch ?? '', /^agent-office-ask-1-/);
    assert.equal(view().adopted, false);
    assert.ok(existsSync(view().worktreePath));
  });

  it('leaves a worktree it carried on in alone at Mark done', async () => {
    const { finish, manager, id, repo, root } = analyzing();
    const path = existingWorktree(repo, root);
    finish(`START_WORK: fix it\nWORKTREE: RPT-8259-ai-report-modal`);
    await manager.startWork(id);
    Object.assign(manager['game'], { onDone() {}, publish() {} });
    const toasts: string[] = [];
    manager['bus'].subscribe((e) => {
      if (e.type === 'toast') toasts.push(e.toast.text);
    });

    await manager.markDone(id);

    assert.ok(toasts.some((t) => /you set that one up/.test(t)));
    assert.ok(existsSync(path));
    assert.equal(worktreeCount(repo), 2);
  });

  it('holds a plain hire\'s plan for Start work, even in auto mode or on Full auto', async () => {
    const { finish, view, manager, id, l, root } = analyzing({ autoApprove: true });
    l.record.permission = 'auto';
    finish('START_WORK: fix it\nPERMISSION: Standard');
    manager.setAutoApprove(true);
    await manager.updateSetup(id, { permission: 'auto' });
    await new Promise((r) => setTimeout(r, 100));

    assert.equal(view().workPlan, 'fix it');
    assert.equal(view().status, 'needs_you');
    assert.equal(view().branch, null);
    assert.equal(existsSync(join(root, 'worktrees')), false);
  });

  it('starts straight away for a job that authorised the work: automation, or a Slack job', async () => {
    for (const hire of ['automation', 'slack'] as const) {
      const { finish, view, manager, l } = analyzing();
      if (hire === 'automation') manager.automation = { autoStarts: () => true, onTurnEnd: () => undefined, mayResume: () => true, onWorkerLeft: () => undefined, onReviewed: () => false, jobHold: () => null, publishNow: async () => ({ prUrl: null }) };
      else l.record.autoStart = true;
      finish('START_WORK: fix it');
      // A real `git worktree add`, which takes longer on a busy machine.
      for (let waited = 0; !view().branch && waited < 10_000; waited += 25) await new Promise((r) => setTimeout(r, 25));

      assert.ok(view().branch, hire);
      assert.ok(existsSync(view().worktreePath), hire);
    }
  });

  it("holds a Discuss hire's plan for Start work, even in auto mode", async () => {
    const { finish, view, l, root } = analyzing({ kind: 'ticket', autoApprove: true });
    l.record.discuss = true;
    finish('START_WORK: fix it');
    await new Promise((r) => setTimeout(r, 100));

    assert.equal(view().workPlan, 'fix it');
    assert.equal(view().status, 'needs_you');
    assert.equal(view().branch, null);
    assert.equal(existsSync(join(root, 'worktrees')), false);
  });

  it('keeps holding a Discuss plan when auto mode or auto permission is turned on', async () => {
    const { finish, manager, id, view, l } = analyzing({ kind: 'ticket' });
    l.record.discuss = true;
    finish('START_WORK: fix it');

    manager.setAutoApprove(true);
    await manager.updateSetup(id, { permission: 'auto' });
    await new Promise((r) => setTimeout(r, 100));

    assert.equal(view().workPlan, 'fix it');
    assert.equal(view().branch, null);
  });

  it('ends the discussion once the user starts the work', async () => {
    const { finish, manager, id, view, l } = analyzing({ kind: 'ticket' });
    l.record.discuss = true;
    finish('START_WORK: fix it');

    await manager.startWork(id);

    assert.ok(view().branch);
    assert.equal(view().discuss, false);
    assert.equal(manager['repos'].getAgent(id)?.discuss, false);
  });

  it("holds the plan's recommended model and effort, and takes the line out of the plan", () => {
    const { finish, view, manager, id } = analyzing();
    finish('START_WORK: fix it\nMODEL: `sonnet high`');

    assert.equal(view().workPlan, 'fix it');
    assert.deepEqual(view().workSetup, { model: 'sonnet', effort: 'high' });
    assert.deepEqual(manager['repos'].getAgent(id)?.workSetup, { model: 'sonnet', effort: 'high' });
  });

  it('starts work on the model and effort picked on the plan', async () => {
    const { finish, manager, id, view, l } = analyzing();
    l.record.chosenModel = 'opus';
    l.record.effort = 'medium';
    finish('START_WORK: fix it\nMODEL: sonnet high');

    await manager.startWork(id, { model: 'haiku', effort: 'low' });

    assert.ok(view().branch);
    assert.equal(view().chosenModel, 'haiku');
    assert.equal(view().effort, null);
    assert.equal(view().workSetup, null);
    assert.equal(manager['repos'].getAgent(id)?.chosenModel, 'haiku');
  });

  it("holds the plan's recommended permission, and starts work on the one picked", async () => {
    const { finish, manager, id, view, l } = analyzing();
    l.record.permission = 'standard';
    finish('START_WORK: fix it\nMODEL: sonnet high\nPERMISSION: Ask first');
    assert.deepEqual(view().workSetup, { model: 'sonnet', effort: 'high', permission: 'ask' });
    assert.deepEqual(manager['repos'].getAgent(id)?.workSetup, { model: 'sonnet', effort: 'high', permission: 'ask' });

    await manager.startWork(id, { permission: 'auto' });

    assert.ok(view().branch);
    assert.equal(view().permission, 'auto');
    assert.equal(manager['repos'].getAgent(id)?.permission, 'auto');
  });

  it('keeps the worker on its own settings when nothing was picked, as auto mode and the phone start it', async () => {
    const { finish, manager, id, view, l } = analyzing();
    l.record.chosenModel = 'opus';
    l.record.effort = 'medium';
    finish('START_WORK: fix it\nMODEL: sonnet high');

    await manager.startWork(id);

    assert.ok(view().branch);
    assert.equal(view().chosenModel, 'opus');
    assert.equal(view().effort, 'medium');
  });

  it("takes an effort only the worker's own agent offers, when another agent is the office's default", async () => {
    const { finish, manager, id, view, l } = analyzing();
    l.record.runnerMode = 'codex';
    manager['menus'].set('codex', {
      models: [{ value: 'gpt-6-sol', label: 'GPT-6 Sol' }],
      efforts: [{ value: 'medium', label: 'Medium' }, { value: 'ultra', label: 'Ultra' }],
    });
    finish('START_WORK: fix it\nMODEL: gpt-6-sol ultra');
    assert.deepEqual(view().workSetup, { model: 'gpt-6-sol', effort: 'ultra' });

    await manager.startWork(id, { model: 'gpt-6-sol', effort: 'ultra' });

    assert.ok(view().branch);
    assert.equal(view().chosenModel, 'gpt-6-sol');
    assert.equal(view().effort, 'ultra');
  });

  it("saves an effort only the worker's own agent offers from its settings too", async () => {
    const { manager, id, view, l } = analyzing();
    l.record.runnerMode = 'codex';
    manager['menus'].set('codex', { models: [{ value: 'gpt-6-sol', label: 'GPT-6 Sol' }], efforts: [{ value: 'ultra', label: 'Ultra' }] });

    await manager.updateSetup(id, { model: 'gpt-6-sol', effort: 'ultra' });

    assert.equal(view().effort, 'ultra');
    await assert.rejects(() => manager.updateSetup(id, { effort: 'ludicrous' }), /not an effort level/);
  });

  it('keeps the worker on its own settings when the plan recommends nothing it offers', async () => {
    const { finish, manager, id, view, l } = analyzing();
    l.record.chosenModel = 'opus';
    l.record.effort = 'medium';
    finish('START_WORK: fix it\nMODEL: gpt-9 turbo');

    assert.equal(view().workPlan, 'fix it');
    assert.equal(view().workSetup, null);
    await manager.startWork(id);

    assert.ok(view().branch);
    assert.equal(view().chosenModel, 'opus');
    assert.equal(view().effort, 'medium');
  });

  it('refuses a picked effort that is not one, and leaves the plan waiting', async () => {
    const { finish, manager, id, view } = analyzing();
    finish('START_WORK: fix it');

    await assert.rejects(() => manager.startWork(id, { model: 'opus', effort: 'ludicrous' }), /not an effort level/);
    assert.equal(view().workPlan, 'fix it');
    assert.equal(view().branch, null);
  });

  it('forgets the recommendation with the plan when the user writes back', async () => {
    const { finish, manager, id, view } = analyzing();
    finish('START_WORK: fix it\nMODEL: sonnet high');

    await manager.sendMessage(id, 'not quite, look at b.ts too');

    assert.equal(view().workPlan, null);
    assert.equal(view().workSetup, null);
  });

  it('drops the plan when the user says not yet', () => {
    const { finish, manager, id, view } = analyzing();
    finish('START_WORK: fix it');

    manager.declineWork(id);
    assert.equal(view().workPlan, null);
    assert.equal(view().status, 'idle');
  });

  it('keeps a researcher out of the worktree business', () => {
    const { finish, view } = analyzing({ kind: 'research' });
    finish('START_WORK: fix it');

    assert.equal(view().workPlan, null);
    assert.equal(view().status, 'idle');
  });

  it('gives an analyzing worker the repo read-only', () => {
    const { manager, l, repo } = analyzing();
    const runner = manager['makeRunner'];
    manager['makeRunner'] = AgentManager.prototype['makeRunner'].bind(manager);
    const opts = (manager['makeRunner'](l.record, null) as unknown as { opts: { readOnlyRepo: string | null } }).opts;
    manager['makeRunner'] = runner;
    assert.equal(opts.readOnlyRepo, repo);
  });
});

describe('renaming a worker', () => {
  it('saves the new name and tells the browser', () => {
    const { manager, id, view } = office();
    const updates: string[] = [];
    manager['bus'].subscribe((e) => {
      if (e.type === 'agent.updated') updates.push(e.agent.name);
    });

    manager.rename(id, '  Grace   Hopper ');

    assert.equal(view().name, 'Grace Hopper');
    assert.equal(manager['repos'].getAgent(id)?.name, 'Grace Hopper');
    assert.deepEqual(updates, ['Grace Hopper']);
  });

  it('refuses a blank, overlong or taken name and keeps the old one', () => {
    const { manager, workers } = office(['Ada', 'Bob']);
    const [ada] = workers as [(typeof workers)[0]];
    assert.throws(() => manager.rename(ada.id, '   '), /needs a name/);
    assert.throws(() => manager.rename(ada.id, 'x'.repeat(25)), /24 characters/);
    assert.throws(() => manager.rename(ada.id, 'bob'), /Bob is already working here/);
    assert.equal(ada.view().name, 'Ada');
  });
});

class SwitchingRunner extends FakeRunner {
  override readonly mode: RunnerMode = 'claude';
  readonly switches: Array<string | null> = [];
  disposed = 0;

  override async switchSession(chatId: string | null): Promise<boolean> {
    this.switches.push(chatId);
    this._chatId = chatId;
    return true;
  }

  override async dispose(): Promise<void> {
    this.disposed++;
  }
}

describe('changing conversation', () => {
  const switching = () => {
    const o = office();
    const live = o.manager['live'].get(o.id)!;
    live.record.runnerMode = 'claude';
    live.record.conversationId = o.manager['repos'].startConversation(o.id);
    const runner = new SwitchingRunner({ worktreePath: '/tmp/agent-office-test' });
    live.runner = runner;
    o.manager['wire'](live);
    return { ...o, live, runner };
  };

  it('keeps the same process for a new chat and for reopening the old one', async () => {
    const { manager, id, live, runner } = switching();
    await runner.start();
    runner.send({ kind: 'session', chatId: 'first' });
    const first = live.record.conversationId;

    await manager.newConversation(id);
    assert.equal(live.runner, runner);
    assert.notEqual(live.record.conversationId, first);
    assert.equal(live.record.chatId, null);

    await manager.openConversation(id, first);
    assert.equal(live.runner, runner);
    assert.equal(live.record.chatId, 'first');

    assert.deepEqual(runner.switches, [null, 'first']);
    assert.equal(runner.disposed, 0);
    await manager.newConversation(id);
    const agent = manager.listAgents().find((a) => a.id === id)!;
    assert.equal(agent.status, 'idle');
    assert.equal(agent.sessionLive, true);
  });

  it('rebuilds the runner when it cannot switch in place', async () => {
    const { manager, id, runner } = office();
    const live = manager['live'].get(id)!;
    live.record.conversationId = manager['repos'].startConversation(id);
    await runner.start();
    await manager.newConversation(id);
    assert.notEqual(live.runner, runner);
  });

  it('keeps the agent a worker was hired with when the office picks another', async () => {
    const { manager, id } = office();
    const live = manager['live'].get(id)!;
    live.record.conversationId = manager['repos'].startConversation(id);
    live.record.chatId = 'cursor-chat';
    manager['cfg'].agents.runnerMode = 'codex';
    await manager.newConversation(id);
    assert.equal(live.runner.mode, 'acp');
    assert.equal(manager['makeRunner'](live.record, 'cursor-chat').chatId, 'cursor-chat');
  });

  it("starts a new chat's context empty, and brings the old one's back on reopening", async () => {
    const { manager, id, live, runner, view } = switching();
    const first = live.record.conversationId;
    runner.send({ kind: 'context', used: 45213, size: 200000 });
    runner.send({ kind: 'turn_end', text: 'end_turn' });

    await manager.newConversation(id);
    assert.equal(view().context, null);
    await manager.openConversation(id, first);
    assert.deepEqual(view().context, { used: 45213, size: 200000 });
  });
});

describe("a worker's context usage", () => {
  const updates = (o: ReturnType<typeof office>) => {
    const sent: unknown[] = [];
    o.manager['bus'].subscribe((e) => {
      if (e.type === 'agent.updated' && e.agent.id === o.id) sent.push(e.agent.context);
    });
    return sent;
  };

  it('sends the first report at once, holds the rest back, and saves the last at turn end', () => {
    const o = office();
    const live = o.manager['live'].get(o.id)!;
    live.record.conversationId = o.manager['repos'].startConversation(o.id);
    const sent = updates(o);

    o.runner.send({ kind: 'context', used: 1000, size: 200000 });
    o.runner.send({ kind: 'context', used: 2000, size: 200000 });
    o.runner.send({ kind: 'context', used: 3000, size: 200000 });
    assert.deepEqual(sent, [{ used: 1000, size: 200000 }]);
    assert.equal(o.manager['repos'].conversationContext(live.record.conversationId), null);

    o.runner.send({ kind: 'turn_end', text: 'end_turn' });
    assert.deepEqual(sent.slice(0, 2), [{ used: 1000, size: 200000 }, { used: 3000, size: 200000 }]);
    assert.equal(live.contextTimer, null);
    assert.deepEqual(o.manager['repos'].conversationContext(live.record.conversationId), { used: 3000, size: 200000 });
  });

  it('clears it when the model changes, but not the effort', async () => {
    const o = office();
    const live = o.manager['live'].get(o.id)!;
    live.record.conversationId = o.manager['repos'].startConversation(o.id);
    o.runner.send({ kind: 'context', used: 1000, size: 200000 });
    o.runner.send({ kind: 'turn_end', text: 'end_turn' });

    await o.manager.updateSetup(o.id, { effort: 'high' });
    assert.deepEqual(o.view().context, { used: 1000, size: 200000 });
    await o.manager.updateSetup(o.id, { model: 'sonnet' });
    assert.equal(o.view().context, null);
    assert.equal(o.manager['repos'].conversationContext(live.record.conversationId), null);
  });

  it('starts empty on another runner', async () => {
    const o = office();
    const live = o.manager['live'].get(o.id)!;
    live.record.status = 'idle';
    live.record.conversationId = o.manager['repos'].startConversation(o.id);
    o.runner.send({ kind: 'context', used: 1000, size: 200000 });
    o.runner.send({ kind: 'turn_end', text: 'end_turn' });
    o.manager['makeRunner'] = () => new FakeRunner({ worktreePath: '/tmp/agent-office-test' });

    await o.manager.switchRunner(o.id, 'claude');
    assert.equal(o.view().context, null);
  });

  it('is still there after a restart', () => {
    const o = office();
    const live = o.manager['live'].get(o.id)!;
    live.record.conversationId = o.manager['repos'].startConversation(o.id);
    o.manager['repos'].updateAgent(o.id, { conversationId: live.record.conversationId });
    o.runner.send({ kind: 'context', used: 1000, size: 200000 });
    o.runner.send({ kind: 'turn_end', text: 'end_turn' });

    const restarted = new AgentManager(structuredClone(DEFAULT_CONFIG), o.manager['repos'], {} as WorkSources, new EventBus(), { onAnswer() {} } as unknown as Game);
    restarted.restoreFromDb();
    assert.deepEqual(restarted.listAgents().find((a) => a.id === o.id)!.context, { used: 1000, size: 200000 });
  });
});

describe('compacting a full context', () => {
  const full = async (commands: SlashCommand[] = [{ name: 'compact', description: 'Compact', hint: null }]) => {
    const o = office();
    await o.runner.start();
    o.runner.offer(commands);
    const live = o.manager['live'].get(o.id)!;
    const turn = async (used: number) => {
      o.runner.send({ kind: 'context', used, size: 200_000 });
      o.runner.send({ kind: 'turn_end', text: 'end_turn' });
      await Promise.resolve();
    };
    return { ...o, live, turn };
  };

  it("sends the session's own compact command once a turn ends past the percent, once each time it gets there", async () => {
    const { runner, view, turn } = await full();
    await turn(100_000);
    assert.deepEqual(runner.prompts, []);

    await turn(140_000);
    assert.deepEqual(runner.prompts, [COMPACT_PROMPT]);
    assert.match(COMPACT_PROMPT, /ticket requirements.*decisions.*remains/);
    assert.equal(view().status, 'working');
    assert.equal(view().bubble, 'Compacting its context');
    runner.send({ kind: 'turn_end', text: 'end_turn' });
    assert.equal(view().status, 'idle');
    assert.equal(view().bubble, 'Compacted its context');

    // It did not get under the percent, so it is not compacted again.
    await turn(150_000);
    assert.equal(runner.prompts.length, 1);
    // Once it has been under it, the next crossing compacts again.
    await turn(20_000);
    await turn(140_000);
    assert.equal(runner.prompts.length, 2);
  });

  it("leaves it alone when left to the agent's own default, and gives Claude Code room to compact by itself", async () => {
    const off = await full();
    off.manager['cfg'].agents.autoCompact = { percent: null };
    await off.turn(190_000);
    assert.deepEqual(off.runner.prompts, []);

    const claude = await full();
    claude.live.record.runnerMode = 'claude';
    await claude.turn(140_000);
    assert.deepEqual(claude.runner.prompts, []);
    await claude.turn(160_000);
    assert.deepEqual(claude.runner.prompts, [COMPACT_PROMPT]);
  });

  it('waits for an ACP runner to finish ending its turn, which it reports while still busy', async () => {
    const { runner } = await full();
    runner.send({ kind: 'context', used: 140_000, size: 200_000 });
    runner['_busy'] = true;
    runner['emit']({ kind: 'turn_end', text: 'end_turn' });
    runner['_busy'] = false;
    await Promise.resolve();
    assert.deepEqual(runner.prompts, [COMPACT_PROMPT]);
  });

  it('waits while the worker is asking the user something', async () => {
    const { runner, view } = await full();
    runner.send({ kind: 'context', used: 140_000, size: 200_000 });
    runner.send({ kind: 'text_delta', text: 'Which database should I use?\n\nQUESTION: Postgres or SQLite?' });
    runner.send({ kind: 'turn_end', text: 'end_turn' });
    await Promise.resolve();
    assert.equal(view().status, 'needs_you');
    assert.deepEqual(runner.prompts, []);
  });

  it('without one, asks for a checkpoint and starts a fresh session on the brief and the checkpoint', async () => {
    const { manager, id, live, runner, view, turn, transcript } = await full([]);
    manager['say'](id, 'brief', 'Ticket ASK-1: add the slider.');
    live.record.chatId = 'old-chat';
    const next = new FakeRunner({ worktreePath: '/tmp/agent-office-test' });
    const made: Array<string | null> = [];
    manager['makeRunner'] = (_record: Agent, chatId: string | null) => {
      made.push(chatId);
      return next;
    };

    await turn(140_000);
    assert.deepEqual(runner.prompts, [CHECKPOINT_PROMPT]);
    assert.equal(view().bubble, 'Writing a checkpoint');
    runner.send({ kind: 'text_delta', text: 'Done: the setting. Left: the meter.' });
    runner.send({ kind: 'turn_end', text: 'end_turn' });
    await new Promise((r) => setImmediate(r));

    assert.deepEqual(made, [null]);
    assert.equal(live.runner, next);
    assert.equal(next.isStarted, true);
    assert.equal(next.prompts.length, 1);
    assert.match(next.prompts[0]!, /^Ticket ASK-1: add the slider\.[\s\S]*Done: the setting\. Left: the meter\./);
    assert.equal(live.record.chatId, null);
    assert.equal(view().context, null);
    assert.equal(view().status, 'working');
    assert.ok(transcript().some((m) => m.role === 'agent' && m.text === 'Done: the setting. Left: the meter.'));
  });

  it('does not restart a worker the user stopped while it wrote the checkpoint', async () => {
    const { manager, runner, view, turn } = await full([]);
    let made = 0;
    manager['makeRunner'] = () => {
      made++;
      return new FakeRunner({ worktreePath: '/tmp/agent-office-test' });
    };
    await turn(140_000);
    runner.send({ kind: 'text_delta', text: 'Half a checkpoint' });
    runner.send({ kind: 'turn_end', text: 'cancelled' });
    await new Promise((r) => setImmediate(r));
    assert.equal(made, 0);
    assert.equal(view().status, 'idle');
    // It never compacted, so the next turn that ends full tries again.
    await turn(150_000);
    assert.deepEqual(runner.prompts, [CHECKPOINT_PROMPT, CHECKPOINT_PROMPT]);
  });

  it('tries again after a compact that was stopped or a checkpoint that came back empty, without saying it is waiting on the user', async () => {
    const stopped = await full();
    await stopped.turn(140_000);
    stopped.runner.send({ kind: 'turn_end', text: 'cancelled' });
    assert.equal(stopped.view().bubble, 'Could not compact its context');
    await stopped.turn(140_000);
    assert.deepEqual(stopped.runner.prompts, [COMPACT_PROMPT, COMPACT_PROMPT]);

    const empty = await full([]);
    await empty.turn(140_000);
    empty.runner.send({ kind: 'turn_end', text: 'end_turn' });
    assert.equal(empty.view().bubble, 'Could not compact its context');
    await empty.turn(140_000);
    assert.deepEqual(empty.runner.prompts, [CHECKPOINT_PROMPT, CHECKPOINT_PROMPT]);
  });

  it('tries again after the compact prompt fails to send', async () => {
    const { runner, view, turn } = await full();
    const prompt = runner.prompt.bind(runner);
    runner.prompt = async () => { throw new Error('The agent session is not started.'); };
    await turn(140_000);
    await new Promise((r) => setImmediate(r));
    assert.equal(view().status, 'error');
    runner.prompt = prompt;
    await turn(140_000);
    assert.deepEqual(runner.prompts, [COMPACT_PROMPT]);
  });

  it('clears a request or question the compacting turn left behind', async () => {
    const { runner, view, turn } = await full();
    await turn(140_000);
    runner.send({ kind: 'permission_request', request: shell('rm -rf build') });
    assert.ok(view().pendingPermission);
    runner.send({ kind: 'question_request', request: database });
    assert.ok(view().pendingQuestion);
    runner.send({ kind: 'turn_end', text: 'end_turn' });
    assert.equal(view().pendingPermission, null);
    assert.equal(view().pendingQuestion, null);
    assert.equal(view().runningSince, null);
    assert.equal(view().status, 'idle');
  });

  it('compacts a fresh session that fills in its first turn, and never nests an earlier restart in the next', async () => {
    const { manager, id, live, runner, turn, said } = await full([]);
    // A switched worker's chat starts with the old agent's handoff, not a ticket brief.
    manager['say'](id, 'brief', 'Handoff from Codex:\n\nHalfway there.');
    const runners = [new FakeRunner({ worktreePath: '/tmp/agent-office-test' }), new FakeRunner({ worktreePath: '/tmp/agent-office-test' })];
    manager['makeRunner'] = () => runners.shift()!;
    const checkpoint = async (r: FakeRunner, text: string) => {
      r.send({ kind: 'text_delta', text });
      r.send({ kind: 'turn_end', text: 'end_turn' });
      await new Promise((resolve) => setImmediate(resolve));
    };

    await turn(140_000);
    await checkpoint(runner, 'First checkpoint.');
    const second = live.runner as FakeRunner;
    assert.equal(second.prompts.length, 1);
    // The fresh session fills up in its first turn, and is compacted all the same.
    second.send({ kind: 'context', used: 150_000, size: 200_000 });
    second.send({ kind: 'turn_end', text: 'end_turn' });
    await Promise.resolve();
    assert.deepEqual(second.prompts.slice(1), [CHECKPOINT_PROMPT]);
    await checkpoint(second, 'Second checkpoint.');

    const third = live.runner as FakeRunner;
    assert.equal(third.prompts.length, 1);
    assert.match(third.prompts[0]!, /Second checkpoint\./);
    assert.doesNotMatch(third.prompts[0]!, /First checkpoint|Handoff from/);
    assert.ok(said().includes(third.prompts[0]!));
  });
});

describe('offering Mark done', () => {
  const pr = 'https://github.com/acme/app/pull/12';
  const withPr = () => {
    const o = office();
    const live = o.manager['live'].get(o.id)!;
    live.record.prUrl = pr;
    live.record.conversationId = o.manager['repos'].startConversation(o.id);
    const toasts: string[] = [];
    o.manager['bus'].subscribe((e: { type: string; toast?: { text: string } }) => {
      if (e.type === 'toast' && e.toast) toasts.push(e.toast.text);
    });
    const reply = (text: string) => {
      o.runner.send({ kind: 'text_delta', text });
      o.runner.send({ kind: 'turn_end', text: 'end_turn' });
    };
    return { ...o, toasts, reply };
  };

  it('holds it back while the worker is asking something, even about its PR', () => {
    const { view, reply, toasts } = withPr();
    reply(`Checks pass on ${pr}.\n\nShall I commit and push?`);
    assert.equal(view().status, 'needs_you');
    assert.equal(view().prUrl, pr);
    assert.deepEqual(toasts, ['Ada has a question about ASK-1.']);

    reply('Pushed.');
    assert.equal(view().status, 'review');
  });

  it('records a new PR it is asking about without offering Mark done yet', () => {
    const { view, reply, toasts } = withPr();
    const next = 'https://github.com/acme/app/pull/13';
    reply(`Opened ${next}. Want me to update the ticket too?`);
    assert.equal(view().prUrl, next);
    assert.equal(view().status, 'needs_you');
    assert.equal(toasts.length, 2);
  });

  it('tracks a pull request once, when it first appears', () => {
    const { manager, reply } = withPr();
    const facts: Array<{ name: string; hasPr: boolean | null; workerId: string | null }> = [];
    manager['bus'].subscribe((e) => {
      if (e.type === 'tracking') facts.push(e.fact);
    });
    reply(`Still on ${pr}.`);
    const next = 'https://github.com/acme/app/pull/13';
    reply(`Opened ${next}.`);
    reply(`Opened ${next}.`);
    const opened = facts.filter((fact) => fact.name === 'pr_opened');
    assert.equal(opened.length, 1);
    assert.equal(opened[0]?.hasPr, true);
    assert.equal(opened[0]?.workerId, 'a-ada');
  });

  it('does not offer it in a brand new chat', async () => {
    const { manager, id, view } = withPr();
    await manager.newConversation(id);
    assert.equal(view().status, 'idle');
    assert.equal(view().prUrl, pr);
    assert.equal(view().chatId, null);
    assert.equal(view().sessionLive, false);
  });
});

describe("a worker's own setup", () => {
  it('takes the hire defaults from config and checks what it is given', () => {
    const { manager } = office();
    assert.deepEqual(manager['setupFor']({}), { permission: 'standard', model: 'opus', effort: 'medium' });
    manager['cfg'].agents.runnerDefaults = { claude: { model: 'opus', effort: null } };
    manager['cfg'].agents.permission = 'ask';
    assert.deepEqual(manager['setupFor']({}), { permission: 'ask', model: 'opus', effort: 'medium' });
    assert.deepEqual(manager['setupFor']({ model: null, effort: 'high', permission: 'auto' }), {
      permission: 'auto',
      model: 'opus',
      effort: 'high',
    });
    assert.equal(manager['setupFor']({ model: 'haiku', effort: 'max' }).effort, null);
    assert.throws(() => manager['setupFor']({ permission: 'yolo' as never }), /not a permission level/);
    assert.throws(() => manager['setupFor']({ effort: 'huge' }), /not an effort level/);
    assert.throws(() => manager['setupFor']({ effort: 'ultra' }), /not an effort level/);
    manager.modelMenu = { models: [], efforts: [{ value: 'ultra', label: 'Ultra' }] };
    assert.equal(manager['setupFor']({ effort: 'ultra' }).effort, 'ultra');
  });

  it("starts a hire on its own agent's model and effort, checked against that agent's efforts", () => {
    const { manager } = office();
    manager['cfg'].agents.runnerDefaults = { codex: { model: 'gpt-5.5', effort: 'xhigh' } };
    assert.deepEqual(manager['setupFor']({}, undefined, 'codex'), { permission: 'standard', model: 'gpt-5.5', effort: 'xhigh' });
    assert.deepEqual(manager['setupFor']({}, undefined, 'copilot'), { permission: 'standard', model: null, effort: null });
  });

  it('fills a blank model and effort from what the agent starts on, then its first model', () => {
    const { manager } = office();
    const codex: ModelMenu = {
      models: [{ value: 'gpt-6-sol', label: 'GPT-6 Sol' }, { value: 'gpt-6-luna', label: 'GPT-6 Luna' }],
      efforts: [{ value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }],
      startedOn: { model: 'gpt-6-luna', effort: 'high' },
    };
    manager['menus'].set('codex', codex);
    assert.deepEqual(manager['setupFor']({}, undefined, 'codex'), { permission: 'standard', model: 'gpt-6-luna', effort: 'high' });
    assert.deepEqual(manager['setupFor']({ model: null, effort: null }, undefined, 'codex'), { permission: 'standard', model: 'gpt-6-luna', effort: 'high' });
    manager['menus'].set('codex', { ...codex, startedOn: undefined });
    assert.deepEqual(manager['setupFor']({}, undefined, 'codex'), { permission: 'standard', model: 'gpt-6-sol', effort: 'medium' });
    manager['cfg'].agents.runnerDefaults = { codex: { model: 'gpt-6-luna', effort: null } };
    assert.deepEqual(manager['setupFor']({}, undefined, 'codex'), { permission: 'standard', model: 'gpt-6-luna', effort: 'medium' });
    assert.deepEqual(manager['setupFor']({}, { permission: 'auto', model: null, effort: 'low' }, 'codex'), { permission: 'auto', model: 'gpt-6-luna', effort: 'low' });
    assert.deepEqual(manager['setupFor']({}, undefined, 'acp'), { permission: 'standard', model: 'opus', effort: 'medium' });
    assert.deepEqual(manager['setupFor']({}, undefined, 'claude'), { permission: 'standard', model: 'opus', effort: 'medium' });
    assert.throws(() => manager['setupFor']({ effort: 'turbo' }, undefined, 'codex'), /not an effort level/);
    manager['menus'].set('codex', { models: [], efforts: [{ value: 'turbo', label: 'Turbo' }] });
    assert.equal(manager['setupFor']({ effort: 'turbo' }, undefined, 'codex').effort, 'turbo');
  });

  it('saves a change, hands it to the runner and lets through what full auto covers', async () => {
    const { manager, runner, id, view } = office();
    const push = shell('git push');
    runner.send({ kind: 'permission_request', request: push });
    assert.equal(view().status, 'needs_you');

    const applied: unknown[] = [];
    runner.applySetup = async (s) => void applied.push(s);
    await manager.updateSetup(id, { permission: 'auto', model: 'sonnet' });

    assert.deepEqual(applied, [{ permission: 'auto', model: 'sonnet', effort: null }]);
    assert.deepEqual(runner.answers, [{ requestId: push.id, allow: true }]);
    assert.equal(manager['repos'].getAgent(id)?.chosenModel, 'sonnet');
    assert.equal(view().permission, 'auto');
  });

  it('lets through a read it was waiting on once taken off Ask first, and still asks about the rest', async () => {
    const { manager, runner, id, view } = office();
    runner.applySetup = async () => {};
    await manager.updateSetup(id, { permission: 'ask' });
    const read = makePermissionRequest({ title: '`git diff --stat`', readOnly: true });
    const push = shell('git push');
    runner.send({ kind: 'permission_request', request: read });
    runner.send({ kind: 'permission_request', request: push });
    assert.equal(view().pendingPermission?.id, read.id);

    await manager.updateSetup(id, { permission: 'standard' });
    assert.deepEqual(runner.answers, [{ requestId: read.id, allow: true }]);
    assert.equal(view().pendingPermission?.id, push.id);
    assert.equal(view().status, 'needs_you');
  });

  it('asks on Ask first even for what the office always allows', async () => {
    const chain = (command: string, program: string) => shell(command, { key: `shell:${program}`, label: program });
    const { manager, workers } = office(['Ada', 'Bob']);
    const [ada, bob] = workers as [(typeof workers)[0], (typeof workers)[0]];
    const first = chain('rg TODO', 'rg');
    ada.runner.send({ kind: 'permission_request', request: first });
    await manager.answerPermission(ada.id, first.id, true, 'always');

    await manager.updateSetup(bob.id, { permission: 'ask' });
    const again = chain('rg FIXME', 'rg');
    bob.runner.send({ kind: 'permission_request', request: again });
    assert.equal(bob.view().pendingPermission?.id, again.id);
  });
});

describe("a worker's look", () => {
  it('changes only the parts given, saves them and tells the browser', () => {
    const { manager, id, view } = office();
    const seen: string[] = [];
    manager['bus'].subscribe((e) => {
      if (e.type === 'agent.updated') seen.push(e.agent.look.hat);
    });
    manager.updateLook(id, { hat: 'wizard', face: 'beard', shirtColor: '#4f7fe0' });
    manager.updateLook(id, { shirtColor: null });
    assert.deepEqual(view().look, {
      hair: 'crop',
      hat: 'wizard',
      face: 'beard',
      outfit: 'tee',
      shirtColor: null,
      hairColor: null,
    });
    assert.deepEqual(manager['repos'].getAgent(id)?.look, view().look);
    assert.deepEqual(seen, ['wizard', 'wizard']);
  });

  it('refuses a part or a choice it does not know', () => {
    const { manager, id, view } = office();
    assert.throws(() => manager.updateLook(id, { hat: 'fedora' as never }), /not a hat choice/);
    assert.throws(() => manager.updateLook(id, { shirtColor: '#123456' }), /not a shirtColor choice/);
    assert.throws(() => manager.updateLook(id, { cape: 'red' } as never), /not part of a worker's look/);
    assert.equal(view().look.hat, 'none');
  });
});

describe('marking a worker done', () => {
  const closingOffice = (markDone: () => Promise<void>) => {
    const o = office();
    Object.assign(o.manager['game'], { onDone() {}, publish() {} });
    Object.assign(o.manager, { sources: { resolve: (key: string) => ({ key, source: { markDone } }) } });
    o.runner.send({ kind: 'turn_end', text: 'end_turn' });
    const tools = () => o.transcript().filter((m) => m.role === 'tool').map((m) => m.text);
    return { ...o, tools };
  };

  it('says each step in the chat', async () => {
    const { manager, id, tools } = closingOffice(async () => {});
    await manager.markDone(id);
    assert.deepEqual(tools().slice(-4), [
      'Moving ASK-1 to review in the tracker',
      'Stopping Ada',
      'Keeping the notes in /tmp/agent-office-test',
      'Freeing the desk',
    ]);
    assert.equal(manager.listAgents().some((a) => a.id === id), false);
  });

  it('tells automation the worker was marked done, so the work it held is let go', async () => {
    const { manager, id } = closingOffice(async () => {});
    const left: string[] = [];
    manager.automation = { autoStarts: () => false, onTurnEnd: () => undefined, mayResume: () => true, onWorkerLeft: (agent, how) => void left.push(`${agent}:${how}`), onReviewed: () => false, jobHold: () => null, publishNow: async () => ({ prUrl: null }) };
    await manager.markDone(id);
    assert.deepEqual(left, [`${id}:done`]);
  });

  it('still frees the desk when the tracker cannot be updated', async () => {
    const { manager, id, tools } = closingOffice(async () => {
      throw new Error('8090 is down');
    });
    await manager.markDone(id);
    assert.ok(tools().includes('Could not move ASK-1 in the tracker: 8090 is down'), tools().join('\n'));
    assert.equal(tools().at(-1), 'Freeing the desk');
    assert.equal(manager.listAgents().some((a) => a.id === id), false);
    assert.equal(manager.listPrevious()[0]?.status, 'done');
  });

  it('refuses messages and a second Mark done while it is closing', async () => {
    let release = () => {};
    const { manager, id, view, said } = closingOffice(() => new Promise<void>((resolve) => (release = resolve)));
    const closing = manager.markDone(id);
    assert.equal(view().closing, true);
    await assert.rejects(() => manager.sendMessage(id, 'one more thing'), /being marked done/);
    await assert.rejects(() => manager.markDone(id), /already being marked done/);
    release();
    await closing;
    assert.equal(said().includes('one more thing'), false);
  });

  it('keeps its chat where it is while it is closing', async () => {
    let release = () => {};
    const { manager, id, tools } = closingOffice(() => new Promise<void>((resolve) => (release = resolve)));
    const other = manager['repos'].startConversation(id);
    const closing = manager.markDone(id);
    await assert.rejects(() => manager.openConversation(id, other), /being marked done/);
    await assert.rejects(() => manager.newConversation(id), /being marked done/);
    release();
    await closing;
    assert.equal(manager.listPrevious()[0]?.conversationId, 0);
    assert.equal(manager.listPrevious()[0]?.status, 'done');
    assert.equal(tools().at(-1), 'Freeing the desk');
  });

  it('keeps its runner and chat when asked to switch agents while it is closing', async () => {
    let release = () => {};
    const { manager, id, runner, tools } = closingOffice(() => new Promise<void>((resolve) => (release = resolve)));
    let built = 0;
    manager['makeRunner'] = (r: Agent) => {
      built++;
      return new FakeRunner({ worktreePath: r.worktreePath });
    };
    manager['ensureRunnerEnabled'] = () => {};
    const closing = manager.markDone(id);
    await assert.rejects(() => manager.switchRunner(id, 'claude'), /being marked done/);
    assert.equal(manager['live'].get(id)!.runner, runner);
    release();
    await closing;
    assert.equal(built, 0);
    assert.equal(manager.listPrevious()[0]?.runnerMode, 'acp');
    assert.equal(manager.listPrevious()[0]?.conversationId, 0);
    assert.equal(tools().at(-1), 'Freeing the desk');
  });

  it('refuses Resume, Fire, repo and setup changes, and a review while it is closing', async () => {
    let release = () => {};
    const { manager, id, runner } = closingOffice(() => new Promise<void>((resolve) => (release = resolve)));
    const closing = manager.markDone(id);
    await assert.rejects(() => manager.resume(id), /being marked done/);
    await assert.rejects(() => manager.fire(id, { removeWorktree: false }), /being marked done/);
    await assert.rejects(() => manager.setRepos(id, { extra: [] }), /being marked done/);
    await assert.rejects(() => manager.updateSetup(id, { effort: 'high' }), /being marked done/);
    await assert.rejects(() => manager.requestReview(id), /being marked done/);
    await assert.rejects(() => manager.setPrWatch(id, true), /being marked done/);
    release();
    await closing;
    assert.deepEqual(runner.prompts, []);
    assert.equal(manager.listPrevious()[0]?.status, 'done');
  });

  it('turns away a coworker message while it is closing, and never restarts it', async () => {
    let release = () => {};
    const { manager, id, runner, said } = closingOffice(() => new Promise<void>((resolve) => (release = resolve)));
    const closing = manager.markDone(id);
    const sent = await manager.officeTools(PAM_ID)!.callTool('message_worker', { worker_id: 'Ada', message: 'one more thing' });
    assert.equal(sent.isError, true);
    assert.match((sent.content[0] as { text: string }).text, /being marked done/);
    await assert.rejects(() => manager['promptWith'](manager['live'].get(id)!, 'late'), /being marked done/);
    release();
    await closing;
    assert.deepEqual(runner.prompts, []);
    assert.equal(said().some((t) => t.includes('one more thing')), false);
  });
});

describe('personas', () => {
  it('name their hires after the persona and a first name nobody at a desk has', () => {
    const first = () => 0;
    assert.equal(personaName('Frontend Engineer', [], first), 'Frontend Engineer - Ada');
    assert.equal(personaName('Hacker', ['Frontend Engineer - Ada', 'Bo', 'Hacker - Cy'], first), 'Hacker - Dee');
    const named = personaName('QA', ['Ada']);
    assert.match(named, /^QA - /);
    assert.notEqual(named, 'QA - Ada');
  });

  it('fit every starter hire inside the 24 characters a worker name may have', () => {
    for (const p of DEFAULT_CONFIG.personas) assert.ok(`${p.name} - Wren`.length <= 24, p.name);
  });

  it('ship with starters that pass the same checks as a hand-made one', () => {
    assert.deepEqual(checkPersonas(DEFAULT_CONFIG.personas), DEFAULT_CONFIG.personas);
  });

  it('are checked as a list: names, setup and look, with ids made when missing', () => {
    const [made] = checkPersonas([{ name: '  Docs   writer ', model: 'haiku', effort: 'max', look: { hat: 'cap', cape: 1 } }]);
    assert.deepEqual(made, {
      id: 'docs-writer',
      name: 'Docs writer',
      permission: 'standard',
      model: 'haiku',
      effort: null,
      look: { hair: 'crop', hat: 'cap', face: 'none', outfit: 'tee', shirtColor: null, hairColor: null },
      instructions: '',
    });
    assert.throws(() => checkPersonas([{ name: '' }]), /needs a name/);
    assert.throws(() => checkPersonas([{ name: 'x'.repeat(18) }]), /too long/);
    assert.throws(() => checkPersonas([{ name: 'Ops' }, { name: 'ops' }]), /two agents called/);
    assert.throws(() => checkPersonas([{ name: 'Ops', permission: 'root' }]), /not a permission level/);
  });

  it('keep a description for the tools, trimmed, and only when there is one', () => {
    const [described, plain] = checkPersonas([{ name: 'Ops', description: '  Runs   the deploys. ' }, { name: 'Dev', description: ' ' }]);
    assert.equal(described!.description, 'Runs the deploys.');
    assert.ok(!('description' in plain!));
    assert.throws(() => checkPersonas([{ name: 'Ops', description: 'x'.repeat(301) }]), /description is too long/);
  });

  it("set a hire's setup, which the hire's own choices still override", () => {
    const { manager } = office();
    const [reviewer] = checkPersonas([{ name: 'Reviewer', permission: 'ask', model: 'opus', effort: 'high' }]);
    assert.deepEqual(manager['setupFor']({}, reviewer), { permission: 'ask', model: 'opus', effort: 'high' });
    assert.deepEqual(manager['setupFor']({ model: 'sonnet' }, reviewer), { permission: 'ask', model: 'sonnet', effort: 'high' });
  });
});

describe('a name typed at hire', () => {
  it('is tidied and checked like a rename, against everyone at a desk', () => {
    const { manager } = office(['Ada']);
    assert.equal(manager['checkName']('  Sam   the  QA '), 'Sam the QA');
    assert.throws(() => manager['checkName']('ada'), /Ada is already working here/);
    assert.throws(() => manager['checkName']('   '), /needs a name/);
    assert.throws(() => manager['checkName']('x'.repeat(25)), /24 characters/);
  });

  it('falls back to the shared automatic name the hire panel shows', () => {
    const first = () => 0;
    assert.equal(autoWorkerName(null, ['Hacker - Ada'], first), 'Bo');
    assert.equal(autoWorkerName('QA', ['Ada', 'Frontend Engineer - Bo'], first), 'QA - Cy');
  });
});

describe('an Ask chat title', () => {
  /** An office whose Ada is on ASK-1 in a real conversation, with a fake runner for titles. */
  function asking(answer: (prompt: string) => Promise<string>) {
    const o = office();
    const repos = o.manager['repos'] as Repositories;
    const live = o.manager['live'].get(o.id)!;
    live.record.kind = 'ask';
    live.record.ticketSummary = 'are we not allowing swtiching runners in chat?';
    live.record.conversationId = repos.startConversation(o.id, live.record.ticketSummary);
    const prompts: string[] = [];
    o.manager.retitle = (prompt) => {
      prompts.push(prompt);
      return answer(prompt);
    };
    const updated: string[] = [];
    o.manager['bus'].subscribe((e) => {
      if (e.type === 'agent.updated' && e.agent.id === o.id) updated.push(e.agent.ticketSummary);
    });
    /** The user says something and Ada answers it. */
    // A new chat may build a new runner; it is a fake too.
    o.manager['makeRunner'] = () => new FakeRunner({ worktreePath: '/tmp/agent-office-test' });
    const turn = async (text: string) => {
      const runner = live.runner as FakeRunner;
      await runner.start();
      await o.manager.sendMessage(o.id, text);
      runner.send({ kind: 'text_delta', text: `On it: ${text}` });
      runner.send({ kind: 'turn_end', text: 'end_turn' });
      await new Promise((resolve) => setImmediate(resolve));
    };
    const title = () => repos.getConversation(o.id, live.record.conversationId)?.title;
    return { ...o, repos, live, prompts, updated, turn, title };
  }

  it('follows what the chat is about, in the card, the header and History', async () => {
    const a = asking(async () => '"Switching runners mid-chat."');
    await a.turn('are we not allowing swtiching runners in chat? like from claude to codex?');

    assert.equal(a.view().ticketSummary, 'Switching runners mid-chat');
    assert.equal(a.title(), 'Switching runners mid-chat');
    // The turn's context estimate sends the card once more under its old title.
    assert.deepEqual(a.updated.filter((t) => t !== 'are we not allowing swtiching runners in chat?'), ['Switching runners mid-chat']);
    assert.equal(a.repos.getAgent(a.id)?.ticketSummary, 'Switching runners mid-chat');
    assert.match(a.prompts[0]!, /Current title: are we not allowing/);
    assert.match(a.prompts[0]!, /User: are we not allowing swtiching runners/);
    assert.match(a.prompts[0]!, /Assistant: On it:/);
  });

  it('is retitled after the 1st, 2nd, 4th and 8th message, then every 8th', async () => {
    let n = 0;
    const a = asking(async () => `Title ${++n}`);
    for (let i = 1; i <= 16; i++) await a.turn(`message ${i}`);
    assert.equal(a.prompts.length, 5);
    assert.equal(a.view().ticketSummary, 'Title 5');
  });

  it("keeps the user's first message in, and asks for their request, not the worker's diagnosis", async () => {
    const a = asking(async () => 'Chat title off topic');
    await a.turn('the title of the chat has nothing to do with the issue');
    for (let i = 2; i <= 8; i++) await a.turn(`could the cause be thing ${i}?`);
    const last = a.prompts.at(-1)!;
    assert.equal(a.prompts.length, 4, 'retitled after the 8th message');
    assert.match(last, /User: the title of the chat has nothing to do with the issue/);
    assert.match(last, /User: could the cause be thing 8\?/);
    assert.doesNotMatch(last, /thing 2\?/, 'older exchanges still fall out');
    assert.match(last, /Leave out the assistant's diagnosis or guessed cause/);
  });

  it('runs one at a time and once per message', async () => {
    let finish: (title: string) => void = () => undefined;
    const a = asking(() => new Promise((resolve) => (finish = resolve)));
    await a.turn('first');
    await a.turn('second');
    assert.equal(a.prompts.length, 1, 'the second waits out the first');
    finish('Runner switching');
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(a.view().ticketSummary, 'Runner switching');

    // The next turn catches up on the second message, and only once.
    a.runner.send({ kind: 'turn_end', text: 'end_turn' });
    a.runner.send({ kind: 'turn_end', text: 'end_turn' });
    assert.equal(a.prompts.length, 2);
  });

  it('counts only what the user typed, not the permission answers written as theirs', async () => {
    const a = asking(async () => 'Dark mode toggle');
    await a.turn('quick question about something in here');
    const request = shell('cat package.json');
    a.runner.send({ kind: 'permission_request', request });
    await a.manager.answerPermission(a.id, request.id, true);
    a.runner.send({ kind: 'turn_end', text: 'end_turn' });
    assert.equal(a.prompts.length, 1, 'an approval is not a message');

    await a.turn('how would you add a dark mode toggle?');
    assert.equal(a.prompts.length, 2, 'the second message the user typed is retitled');
    assert.doesNotMatch(a.prompts[1]!, /Approved:/);
  });

  it('starts the count again in a new chat, and titles it from its own title', async () => {
    let n = 0;
    const a = asking(async () => `Title ${++n}`);
    for (let i = 1; i <= 5; i++) await a.turn(`message ${i}`);
    assert.equal(a.prompts.length, 3);
    const first = a.live.record.conversationId;

    await a.manager.newConversation(a.id);
    await a.turn('how do I rotate the API keys?');
    assert.equal(a.prompts.length, 4, "the new chat's first message is retitled");
    assert.match(a.prompts[3]!, /Current title: how do I rotate the API keys\?/);
    assert.equal(a.view().ticketSummary, 'Title 4');

    // Reopening the first chat puts its title back on the card.
    await a.manager.openConversation(a.id, first);
    assert.equal(a.view().ticketSummary, 'Title 3');
    await a.turn('back to this one');
    assert.equal(a.prompts.length, 5);
    assert.match(a.prompts[4]!, /Current title: Title 3/);
  });

  it('keeps the title when the runner fails or answers with something that is not one', async () => {
    for (const answer of [
      () => Promise.reject(new Error('timed out')),
      async () => '',
      async () => 'Line one\nLine two',
      async () => 'x'.repeat(81),
    ]) {
      const a = asking(answer);
      await a.turn('are we not allowing swtiching runners in chat?');
      assert.equal(a.view().ticketSummary, 'are we not allowing swtiching runners in chat?');
      assert.equal(a.title(), 'are we not allowing swtiching runners in chat?');
      assert.deepEqual(a.updated.filter((t) => t !== a.view().ticketSummary), []);
    }
  });

  it('leaves tickets, reviewers and Pam alone', async () => {
    for (const make of [
      (r: Agent) => Object.assign(r, { ticketKey: 'PROJ-12', kind: 'ticket' }),
      (r: Agent) => Object.assign(r, { ticketKey: 'REVIEW-ASK-1', reviewingId: 'a-bob' }),
      (r: Agent) => Object.assign(r, { builtInPam: true }),
    ]) {
      const a = asking(async () => 'New title');
      make(a.live.record);
      await a.turn('hello');
      assert.equal(a.prompts.length, 0);
    }
  });
});

describe('a ticket draft from a research worker', () => {
  it('goes to the Idea board, and only from research', () => {
    const { manager, workers } = office(['Ada', 'Bob']);
    const [ada, bob] = workers as [(typeof workers)[0], (typeof workers)[0]];
    manager['live'].get(ada.id)!.record.kind = 'research';
    const heard: Array<[string, string]> = [];
    manager.onTicketDraft = (agentId, raw) => heard.push([agentId, raw]);

    for (const w of [ada, bob]) {
      w.runner.send({ kind: 'text_delta', text: 'Here it is.\n\nTICKET_DRAFT:\nTitle: X\n---\nBody' });
      w.runner.send({ kind: 'turn_end', text: 'end_turn' });
    }
    assert.deepEqual(heard, [[ada.id, 'Title: X\n---\nBody']]);
    assert.equal(ada.view().status, 'idle');
  });

  it('is heard again for each revision, and a plain reply in between is not a draft', () => {
    const { manager, runner, view, id } = office();
    manager['live'].get(id)!.record.kind = 'research';
    const heard: string[] = [];
    manager.onTicketDraft = (_agentId, raw) => heard.push(raw);

    runner.send({ kind: 'text_delta', text: 'Draft is ready: see the card.\n\nTICKET_DRAFT:\nTitle: X\n---\nOne' });
    runner.send({ kind: 'turn_end', text: 'end_turn' });
    runner.send({ kind: 'text_delta', text: 'Should the filters be shared?' });
    runner.send({ kind: 'turn_end', text: 'end_turn' });
    assert.equal(view().status, 'needs_you', 'a question without QUESTION: is still one for the user');
    runner.send({ kind: 'text_delta', text: 'Done.\n\nTICKET_DRAFT:\nTitle: X\n---\nTwo' });
    runner.send({ kind: 'turn_end', text: 'end_turn' });
    assert.deepEqual(heard, ['Title: X\n---\nOne', 'Title: X\n---\nTwo']);
    assert.equal(view().status, 'idle');
  });

  it('lets a research worker read without asking, and still asks before anything else', () => {
    const { manager, runner, view, id } = office();
    manager['live'].get(id)!.record.kind = 'research';
    const read = makePermissionRequest({ title: '`rg foo /repo`', readOnly: true });
    runner.send({ kind: 'permission_request', request: read });
    assert.deepEqual(runner.answers, [{ requestId: read.id, allow: true }]);
    const write = makePermissionRequest({ title: '`rm -rf /repo/x`' });
    runner.send({ kind: 'permission_request', request: write });
    assert.equal(view().pendingPermission?.id, write.id);
  });

  it('lets any worker read its own folders without asking, as Claude Code does, and says so in the chat', () => {
    const { runner, view, said } = office();
    const read = makePermissionRequest({ title: '`git diff --stat`', readOnly: true });
    runner.send({ kind: 'permission_request', request: read });
    assert.deepEqual(runner.answers, [{ requestId: read.id, allow: true }]);
    assert.ok(said().includes('`git diff --stat` — read-only'));
    const write = makePermissionRequest({ title: '`npm install zod`' });
    runner.send({ kind: 'permission_request', request: write });
    assert.equal(view().pendingPermission?.id, write.id);
  });

  it('still asks about reads for a worker set to Ask every time', () => {
    const { manager, runner, view, id } = office();
    manager['live'].get(id)!.record.permission = 'ask';
    const read = makePermissionRequest({ title: '`rg foo src`', readOnly: true });
    runner.send({ kind: 'permission_request', request: read });
    assert.deepEqual(runner.answers, []);
    assert.equal(view().pendingPermission?.id, read.id);
  });
});

describe('a reply split by a step', () => {
  const step = { kind: 'tool_start', callId: 'c1', tool: 'Bash', label: '`ls`', plain: 'Looking at the files' } as const;
  const toasts = (manager: ReturnType<typeof office>['manager']) => {
    const heard: string[] = [];
    manager['bus'].subscribe((e) => {
      if (e.type === 'toast') heard.push(e.toast.text);
    });
    return heard;
  };

  it('starts the text after a step on a new paragraph, and joins text with no step between', () => {
    const { runner, said } = office();
    runner.send({ kind: 'text_delta', text: 'Looking.' });
    runner.send(step);
    runner.send({ kind: 'text_delta', text: 'Found it.' });
    runner.send({ kind: 'text_delta', text: ' All good.' });
    runner.send({ kind: 'turn_end', text: 'end_turn' });
    assert.ok(said().includes('Looking.\n\nFound it. All good.'));
  });

  it('gives the first text of a turn no break, even after a step', () => {
    const { runner, said } = office();
    runner.send(step);
    runner.send({ kind: 'text_delta', text: 'Done.' });
    runner.send({ kind: 'turn_end', text: 'end_turn' });
    assert.ok(said().includes('Done.'));
  });

  it('sees a QUESTION: written after a step', () => {
    const { runner, view } = office();
    runner.send({ kind: 'text_delta', text: 'Checking.' });
    runner.send(step);
    runner.send({ kind: 'text_delta', text: 'QUESTION: Which branch?' });
    runner.send({ kind: 'turn_end', text: 'end_turn' });
    assert.equal(view().status, 'needs_you');
  });

  it('needs the user for a reply ending in a question, and not for one that does not', () => {
    const { manager, runner, view } = office();
    const heard = toasts(manager);
    runner.send({ kind: 'text_delta', text: 'I read the code.\n\nShould I fix both files?' });
    runner.send({ kind: 'turn_end', text: 'end_turn' });
    assert.equal(view().status, 'needs_you');
    assert.equal(view().bubble, 'Should I fix both files?');
    assert.ok(heard.some((t) => /has a question/.test(t)));

    runner.send({ kind: 'text_delta', text: 'Both are fixed.' });
    runner.send({ kind: 'turn_end', text: 'end_turn' });
    assert.equal(view().status, 'idle');
  });
});

describe('Plain mode in the office', () => {
  it("keeps each step's plain words beside the exact command, in the bubble and the chat", () => {
    const { runner, view, said, manager } = office();
    const heard: Array<string | null> = [];
    manager['bus'].subscribe((e) => {
      if (e.type === 'agent.bubble') heard.push(e.plain);
    });
    runner.send({ kind: 'tool_start', callId: 'c9', tool: 'execute', label: '`git push`', plain: 'Uploading the changes to GitHub', input: { command: 'git push' } });
    assert.equal(view().bubble, '`git push`');
    assert.equal(view().bubblePlain, 'Uploading the changes to GitHub');
    assert.deepEqual(heard, ['Uploading the changes to GitHub']);
    assert.ok(said().includes('`git push`'));
    const step = manager['repos'].listMessages(0).find((m) => m.role === 'tool');
    assert.equal(step?.plain, 'Uploading the changes to GitHub');
  });

  it('tells workers who reads their messages, only in Plain mode', () => {
    const { manager, id } = office();
    const record = manager['live'].get(id)!.record;
    assert.ok(!manager['briefFor'](record, 'Brief').includes("don't read code"));
    manager['cfg'].messageStyle = 'plain';
    assert.ok(manager['briefFor'](record, 'Brief').endsWith(PLAIN_AUDIENCE));
  });

  it('tells ticket workers, ad-hoc jobs and Pam how to write links, in both message styles', () => {
    const { manager, id } = office();
    const record = manager['live'].get(id)!.record;
    const kinds: Agent[] = [record, { ...record, kind: 'ask' }, { ...record, builtInPam: true }];
    for (const style of ['technical', 'plain'] as const) {
      manager['cfg'].messageStyle = style;
      for (const r of kinds) assert.ok(manager['briefFor'](r, 'Brief').includes(MESSAGE_LINKS), `${style} ${r.kind} pam=${r.builtInPam}`);
    }
    assert.match(MESSAGE_LINKS, /code style/);
    assert.match(MESSAGE_LINKS, /full path/);
    assert.match(MESSAGE_LINKS, /\[the pull request\]\(https:/);
    assert.match(MESSAGE_LINKS, /Folders never become links/);
    assert.doesNotMatch(PLAIN_AUDIENCE, /file paths out/);
  });

  it('says a request plainly in its notification, only in Plain mode', () => {
    const { manager } = office();
    const request = makePermissionRequest({ title: '`git push origin HEAD`', plain: 'Uploading the changes to GitHub' });
    assert.equal(manager['said'](request), '`git push origin HEAD`');
    manager['cfg'].messageStyle = 'plain';
    assert.equal(manager['said'](request), 'Uploading the changes to GitHub');
  });
});

describe('runner-specific brief instructions', () => {
  it('tells Codex to use clickable choices for every blocking question, including installs and commands', () => {
    const { manager, id } = office();
    const record = manager['live'].get(id)!.record;

    assert.ok(!manager['briefFor'](record, 'Brief').includes('request_user_input'));
    record.runnerMode = 'codex';

    const brief = manager['briefFor'](record, 'Brief');
    assert.ok(brief.endsWith(CODEX_QUESTIONS));
    assert.match(brief, /install something or run or authorize a command/);
    assert.match(brief, /Do not ask a blocking question only in prose/);
  });
});

describe('previous workers and rehiring', () => {
  it('brings a fired worker back with the same name, look, setup and chats', async () => {
    const repos = new Repositories(openDb(':memory:'));
    const bus = new EventBus();
    const game = { onAnswer() {} } as unknown as Game;
    const cfg = structuredClone(DEFAULT_CONFIG);
    const manager = new AgentManager(cfg, repos, {} as WorkSources, bus, game);

    const record = seated('Ada', 3);
    record.look = { ...record.look, hair: 'mohawk', hat: 'wizard', outfit: 'labcoat', face: 'beard' };
    record.permission = 'auto';
    record.chosenModel = 'opus';
    record.effort = 'high';
    record.persona = 'Frontend Engineer';
    record.instructions = 'Prefer small diffs.';
    record.chatId = 'chat-1';
    repos.insertAgent(record);
    const conversationId = repos.startConversation(record.id, 'the filters');
    repos.updateAgent(record.id, { conversationId, chatId: 'chat-1' });
    repos.setConversationChatId(conversationId, 'chat-1');
    repos.addMessage(record.id, conversationId, 'you', 'Add a status filter');
    repos.addMessage(record.id, conversationId, 'agent', 'Done.');
    repos.startConversation(record.id, 'the follow-up');

    manager.restoreFromDb();
    const live = manager['live'].get(record.id)!;
    const runner = new FakeRunner({ worktreePath: record.worktreePath, chatId: 'chat-1' });
    live.runner = runner;
    live.record.conversationId = conversationId;
    live.record.chatId = 'chat-1';

    await manager.fire(record.id, { removeWorktree: false });

    assert.deepEqual(manager.listAgents().map((a) => a.id), [PAM_ID]);
    const fired = manager.listPrevious();
    assert.equal(fired.length, 1);
    assert.equal(fired[0]!.name, 'Ada');
    assert.equal(fired[0]!.look.hat, 'wizard');
    assert.equal(fired[0]!.look.outfit, 'labcoat');
    assert.equal(fired[0]!.permission, 'auto');
    assert.equal(fired[0]!.chosenModel, 'opus');
    assert.equal(fired[0]!.effort, 'high');
    assert.equal(fired[0]!.instructions, 'Prefer small diffs.');
    assert.equal(fired[0]!.conversations.length, 2);
    assert.equal(fired[0]!.conversations.find((c) => c.id === conversationId)?.chatId, 'chat-1');
    assert.equal(manager.listAgents().some((a) => a.id === record.id), false);

    const back = await manager.rehire(record.id);
    assert.equal(back.name, 'Ada');
    assert.equal(back.deskIndex, 3);
    assert.equal(back.look.hair, 'mohawk');
    assert.equal(back.look.face, 'beard');
    assert.equal(back.permission, 'auto');
    assert.equal(back.chosenModel, 'opus');
    assert.equal(back.effort, 'high');
    assert.equal(back.persona, 'Frontend Engineer');
    assert.equal(back.instructions, 'Prefer small diffs.');
    assert.equal(back.status, 'idle');
    assert.equal(back.endedAt, null);
    assert.equal(back.chatId, 'chat-1');
    assert.equal(back.conversationId, conversationId);
    assert.equal(back.conversations.length, 2);
    assert.equal(manager.listPrevious().length, 0);
    assert.deepEqual(
      repos.listMessages(conversationId).map((m) => m.text),
      ['Add a status filter', 'Done.'],
    );

    await manager.fire(record.id, { removeWorktree: false });
    const other = manager.listPrevious()[0]!.conversations.find((c) => c.id !== conversationId)!;
    const shown: string[][] = [];
    bus.subscribe((e) => {
      if (e.type === 'agent.messages' && e.agentId === record.id) shown.push(e.messages.map((m) => m.text));
    });
    await manager.openConversation(record.id, other.id);
    assert.deepEqual(manager.listAgents().map((a) => a.id), [PAM_ID]);
    assert.equal(manager.listPrevious()[0]!.conversationId, other.id);
    assert.deepEqual(shown.at(-1), []);
    await manager.openConversation(record.id, conversationId);
    assert.deepEqual(shown.at(-1), ['Add a status filter', 'Done.']);

    const restarted = new AgentManager(cfg, repos, {} as WorkSources, bus, game);
    restarted.restoreFromDb();
    assert.deepEqual(restarted.listAgents().map((a) => a.id), [PAM_ID]);
    assert.equal(restarted.listPrevious()[0]?.name, 'Ada');
    assert.equal(restarted.listPrevious()[0]?.conversations.length, 2);
  });

  it('keeps completed workers and opens their saved chats', async () => {
    const repos = new Repositories(openDb(':memory:'));
    const bus = new EventBus();
    const game = { onAnswer() {}, onDone() {}, publish() {} } as unknown as Game;
    const manager = new AgentManager(structuredClone(DEFAULT_CONFIG), repos, {} as WorkSources, bus, game);
    const record = seated('Bea', 1);
    record.kind = 'ask';
    repos.insertAgent(record);
    const conversationId = repos.startConversation(record.id, 'the finished work');
    repos.updateAgent(record.id, { conversationId });
    repos.addMessage(record.id, conversationId, 'agent', 'All finished.');
    manager.restoreFromDb();
    manager['live'].get(record.id)!.runner = new FakeRunner({ worktreePath: record.worktreePath });

    const ended: Agent[] = [];
    bus.subscribe((event) => {
      if (event.type === 'agent.ended') ended.push(event.agent);
    });
    await manager.markDone(record.id);

    const previous = manager.listPrevious();
    assert.deepEqual(manager.listAgents().map((a) => a.id), [PAM_ID]);
    assert.equal(previous.length, 1);
    assert.equal(previous[0]?.name, 'Bea');
    assert.equal(previous[0]?.status, 'done');
    assert.equal(previous[0]?.conversations.length, 1);
    assert.equal(ended[0]?.id, record.id);
    assert.equal(ended[0]?.status, 'done');

    const shown: string[][] = [];
    bus.subscribe((event) => {
      if (event.type === 'agent.messages') shown.push(event.messages.map((message) => message.text));
    });
    await manager.openConversation(record.id, conversationId);
    assert.deepEqual(shown, [['All finished.', 'Stopping Bea', 'Keeping the notes in /tmp/agent-office-test', 'Freeing the desk']]);

    const back = await manager.rehire(record.id);
    assert.equal(back.name, 'Bea');
    assert.equal(back.status, 'idle');
    assert.equal(back.endedAt, null);
    assert.equal(manager.listPrevious().length, 0);
    assert.equal(manager.listAgents().some((agent) => agent.id === record.id), true);
  });

  it('gives a rehired worker a unique name when someone else has its old name', async () => {
    const { manager, workers } = office(['Ada', 'Bea']);
    const ada = workers[0]!.id;
    const bea = workers[1]!.id;
    await manager.fire(ada, { removeWorktree: false });
    manager.rename(bea, 'Ada');
    const back = await manager.rehire(ada);
    assert.equal(back.name, 'Ada 2');
    assert.equal(manager.listPrevious().map((a) => a.id).includes(ada), false);
  });

  /** A fired worker whose worktree has since been deleted from disk. */
  async function firedWithoutWorktree() {
    const root = mkdtempSync(join(tmpdir(), 'ao-rehire-'));
    const repo = join(root, 'repo');
    const worktree = join(root, 'worktrees', 'ASK-7');
    const branch = 'agent-office/ask-7';
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    execFileSync('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']);
    execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', '-b', branch, worktree]);

    const repos = new Repositories(openDb(':memory:'));
    const bus = new EventBus();
    const toasts: string[] = [];
    bus.subscribe((e) => {
      if (e.type === 'toast') toasts.push(e.toast.text);
    });
    const game = { onAnswer() {} } as unknown as Game;
    const manager = new AgentManager(structuredClone(DEFAULT_CONFIG), repos, {} as WorkSources, bus, game);
    const record = seated('Ada', 0);
    Object.assign(record, { runnerMode: 'claude', repoPath: repo, worktreePath: worktree, branch, baseBranch: 'main' });
    repos.insertAgent(record);
    manager.restoreFromDb();
    manager['live'].get(record.id)!.runner = new FakeRunner({ worktreePath: worktree });
    // Skills come from the real ~/.agent-office; they are not what is tested.
    manager['linkSkills'] = () => {};
    const given: string[] = [];
    manager['makeRunner'] = (r: Agent) => {
      given.push(r.worktreePath);
      return new FakeRunner({ worktreePath: r.worktreePath });
    };

    await manager.fire(record.id, { removeWorktree: false });
    rmSync(worktree, { recursive: true, force: true });
    return { manager, record, repo, worktree, branch, given, toasts, root };
  }

  it('puts a deleted worktree back, on its branch, when the worker is rehired', async () => {
    const { manager, record, worktree, branch, given, root } = await firedWithoutWorktree();
    try {
      const back = await manager.rehire(record.id);
      assert.ok(existsSync(worktree));
      assert.equal(execFileSync('git', ['-C', worktree, 'branch', '--show-current'], { encoding: 'utf8' }).trim(), branch);
      assert.deepEqual(given, [worktree]);
      assert.equal(back.worktreePath, worktree);
      assert.equal(back.bubble, 'Back again. I put the worktree back. Resume me?');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('still rehires, and says why, when the branch is gone too', async () => {
    const { manager, record, repo, worktree, branch, toasts, root } = await firedWithoutWorktree();
    try {
      execFileSync('git', ['-C', repo, 'worktree', 'prune']);
      execFileSync('git', ['-C', repo, 'branch', '-q', '-D', branch]);
      const back = await manager.rehire(record.id);
      assert.equal(existsSync(worktree), false);
      assert.equal(back.status, 'idle');
      assert.equal(back.bubble, 'Back again. The worktree is gone, but the chats are here.');
      assert.ok(toasts.includes(`Could not put ${worktree} back: the branch ${branch} no longer exists in ${repo}.`), toasts.join('\n'));
      // No new branch made off main in its place.
      assert.equal(execFileSync('git', ['-C', repo, 'branch', '--list', branch], { encoding: 'utf8' }).trim(), '');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('cleaning up a worker\'s worktree', () => {
  /** An ask worker on a fresh branch off a bare origin's main, with nothing of its own yet. */
  function seatedInClone() {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'ao-cleanup-')));
    const origin = join(root, 'origin.git');
    const repo = join(root, 'repo');
    const worktree = join(root, 'worktrees', 'ASK-9');
    const branch = 'agent-office/ask-9';
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { stdio: 'pipe' });
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
    execFileSync('git', ['clone', '-q', origin, repo], { stdio: 'pipe' });
    git('commit', '-q', '--allow-empty', '-m', 'init');
    git('push', '-q', 'origin', 'HEAD:main');
    git('worktree', 'add', '-q', '-b', branch, worktree, 'origin/main');

    const repos = new Repositories(openDb(':memory:'));
    const bus = new EventBus();
    const toasts: string[] = [];
    bus.subscribe((e) => {
      if (e.type === 'toast') toasts.push(e.toast.text);
    });
    const game = { onAnswer() {}, onDone() {}, publish() {} } as unknown as Game;
    const manager = new AgentManager(structuredClone(DEFAULT_CONFIG), repos, {} as WorkSources, bus, game);
    const record = seated('Ada', 0);
    Object.assign(record, { kind: 'ask', runnerMode: 'claude', repoPath: repo, worktreePath: worktree, branch, baseBranch: 'main' });
    repos.insertAgent(record);
    manager.restoreFromDb();
    manager['live'].get(record.id)!.runner = new FakeRunner({ worktreePath: worktree });
    return { manager, record, worktree, toasts, root };
  }

  it('removes the worktree on Mark done when the branch never left main', async () => {
    const { manager, record, worktree, root } = seatedInClone();
    try {
      await manager.markDone(record.id);
      assert.equal(existsSync(worktree), false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('says the worktree is gone on Fire only when it is', async () => {
    const { manager, record, worktree, toasts, root } = seatedInClone();
    try {
      writeFileSync(join(worktree, 'notes.md'), 'half done\n');
      await manager.fire(record.id, { removeWorktree: true });
      assert.equal(existsSync(worktree), true);
      assert.ok(toasts.includes(`Left ${worktree} in place: uncommitted changes to notes.md.`), toasts.join('\n'));
      assert.ok(toasts.includes('Ada is off ASK-1.'), toasts.join('\n'));
      assert.equal(toasts.some((t) => t.includes('worktree is gone')), false, toasts.join('\n'));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('says the worktree is gone on Fire once it is removed', async () => {
    const { manager, record, worktree, toasts, root } = seatedInClone();
    try {
      await manager.fire(record.id, { removeWorktree: true });
      assert.equal(existsSync(worktree), false);
      assert.ok(toasts.some((t) => t.endsWith(', and the worktree is gone.')), toasts.join('\n'));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

const OPEN_PR_NOW = 'Push your branch and open the PR now, then print its link on its own line.';
const PUSH_LESSON = { id: 9, lesson: 'Push over SSH with the github.com-personal alias', kind: 'gotcha', source: 'worker', files: [] } as unknown as Memory;

/** What the lessons on pushing search finds, what the message then ends with, and the lessons noted as read. */
const PUSH_SEARCHES = [
  { found: 'a lesson', search: async () => [{ memory: PUSH_LESSON, score: 0.6 }], note: `\n\n## Before you push\n\n- [id=9] ${PUSH_LESSON.lesson}`, read: [[9]] },
  { found: 'no lesson', search: async () => [], note: `\n\n${PUSH_RECALL}`, read: [] },
  { found: 'the search failing', search: async () => { throw new Error('database is locked'); }, note: '', read: [] },
];

/** Answers the memory search with `search`, and returns the lessons the worker is noted as reading. */
function stubPushSearch(manager: AgentManager, search: () => Promise<unknown>): number[][] {
  const memory = manager['repos'].memory;
  memory.search = search as typeof memory.search;
  const read: number[][] = [];
  memory.recordUsage = (ids) => { read.push(ids); };
  return read;
}

describe('PR watcher integration', () => {
  const PR3 = 'https://github.com/acme/app/pull/3';

  it('watches nothing until the user turns it on, even once the worker opens a PR', () => {
    const { manager, runner, view, id } = office();
    manager['live'].get(id)!.record.branch = 'fix-x';
    manager.initPrWatcher({ fetch: async () => null, patch: async () => null as never });
    try {
      runner.send({ kind: 'text_delta', text: `Done! PR is at ${PR3}` });
      runner.send({ kind: 'turn_end', text: 'end_turn' });
      assert.equal(view().prUrl, PR3);
      assert.equal(view().prWatch?.on ?? false, false);
      assert.deepEqual(manager['prWatcher']!.watchedPrs, []);
    } finally {
      manager.stopPrWatcher();
    }
  });

  it("records a PR as the worker's own only when its head is the worker's branch (View PR)", async () => {
    for (const [head, owned] of [['fix-x', true], ['someone-elses', false]] as const) {
      const { manager, runner, view, id } = office();
      manager['live'].get(id)!.record.branch = 'fix-x';
      manager.initPrWatcher(githubOn(head));
      let checked: Promise<void> | null = null;
      const confirm = manager['confirmPrOwner'].bind(manager);
      manager['confirmPrOwner'] = (l, url) => (checked = confirm(l, url));
      try {
        runner.send({ kind: 'text_delta', text: `Mentioning ${PR3}` });
        runner.send({ kind: 'turn_end', text: 'end_turn' });
        assert.equal(view().prUrl, PR3);
        assert.equal(view().prOwned, false);
        await until(() => checked !== null);
        await checked;
        assert.equal(view().prOwned, owned, head);
        assert.equal(manager['repos'].getAgent(id)?.prOwned, owned, head);
        assert.equal(viewPrUrl(view()), owned ? PR3 : null, head);
      } finally {
        manager.stopPrWatcher();
      }
    }
  });

  it("takes the PR the office opened for the worker as its own, and checks the ones saved before ownership was recorded", async () => {
    const { manager, workers } = office(['Ada', 'Bo']);
    const [ada, bo] = workers as [(typeof workers)[0], (typeof workers)[0]];
    manager['live'].get(ada.id)!.record.branch = 'fix-x';
    manager.linkPr(ada.id, PR3);
    assert.equal(ada.view().prOwned, true);
    assert.equal(manager['repos'].getAgent(ada.id)?.prOwned, true);

    Object.assign(manager['live'].get(bo.id)!.record, { prUrl: 'https://github.com/acme/app/pull/8', branch: 'fix-y' });
    manager.initPrWatcher(githubOn('fix-y'));
    try {
      await until(() => bo.view().prOwned === true);
      assert.equal(manager['repos'].getAgent(bo.id)?.prOwned, true);
    } finally {
      manager.stopPrWatcher();
    }
  });

  it('watches each new PR from the start while Watch PRs automatically is on', async () => {
    const PR8 = 'https://github.com/acme/app/pull/8';
    const { manager, runner, view, id } = office();
    manager['live'].get(id)!.record.branch = 'fix-x';
    manager.setAutoWatch(true);
    manager.initPrWatcher(githubOn('fix-x'));
    try {
      runner.send({ kind: 'text_delta', text: `Done! PR is at ${PR3}` });
      runner.send({ kind: 'turn_end', text: 'end_turn' });
      await until(() => manager['prWatcher']!.watchedPrs.includes(PR3));
      assert.equal(view().prWatch?.on, true);
      assert.equal(manager['repos'].getAgent(id)?.prWatch?.on, true);

      // Turned off on this PR, the worker's next one is watched all the same.
      await manager.setPrWatch(id, false);
      assert.deepEqual(manager['prWatcher']!.watchedPrs, []);
      runner.send({ kind: 'text_delta', text: `Another at ${PR8}` });
      runner.send({ kind: 'turn_end', text: 'end_turn' });
      await until(() => manager['prWatcher']!.watchedPrs.includes(PR8));
      assert.equal(view().prWatch?.on, true);
    } finally {
      manager.stopPrWatcher();
    }
  });

  it('leaves PRs already open alone when Watch PRs automatically is turned on', () => {
    const { manager, runner, view, id } = office();
    manager['live'].get(id)!.record.branch = 'fix-x';
    manager.initPrWatcher({ fetch: async () => null, patch: async () => null as never });
    try {
      runner.send({ kind: 'text_delta', text: `Done! PR is at ${PR3}` });
      runner.send({ kind: 'turn_end', text: 'end_turn' });
      manager.setAutoWatch(true);
      assert.equal(view().prWatch?.on ?? false, false);
      assert.deepEqual(manager['prWatcher']!.watchedPrs, []);
    } finally {
      manager.stopPrWatcher();
    }
  });

  it('never watches a reviewer or Pam automatically', async () => {
    const { manager, runner, view, id } = office();
    Object.assign(manager['live'].get(id)!.record, { branch: 'fix-x', reviewingId: 'someone' });
    manager.setAutoWatch(true);
    manager.initPrWatcher({ fetch: async () => null, patch: async () => null as never });
    try {
      runner.send({ kind: 'text_delta', text: `Reviewed ${PR3}` });
      runner.send({ kind: 'turn_end', text: 'end_turn' });
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(view().prWatch?.on ?? false, false);
      assert.deepEqual(manager['prWatcher']!.watchedPrs, []);

      // Pam's replies never set a PR at all.
      manager['live'].get(id)!.record.reviewingId = null;
      manager['live'].get(id)!.record.builtInPam = true;
      runner.send({ kind: 'text_delta', text: `See ${PR3}` });
      runner.send({ kind: 'turn_end', text: 'end_turn' });
      await new Promise((r) => setTimeout(r, 50));
      assert.deepEqual(manager['prWatcher']!.watchedPrs, []);
    } finally {
      manager.stopPrWatcher();
    }
  });

  it('adds the PR footer when a new PR shows up, and only while it is on', async () => {
    for (const prFooter of [true, false]) {
      const { manager, runner, id } = office();
      manager.setPrFooter(prFooter);
      const live = manager['live'].get(id)!;
      // Not a repo, so the branch stays fix-x whatever /tmp holds.
      const root = mkdtempSync(join(tmpdir(), 'ao-footer-'));
      Object.assign(live.record, { branch: 'fix-x', worktreePath: root });
      // The footer waits on the worker's branch being read, which a new PR may be on.
      let refreshed: Promise<void> = Promise.resolve();
      const refresh = manager['refreshBranch'].bind(manager);
      manager['refreshBranch'] = (l, url) => (refreshed = refresh(l, url));
      const prUrl = 'https://github.com/acme/app/pull/2';
      const patched: string[] = [];
      manager.initPrWatcher({
        fetch: async <T>() => ({ number: 2, state: 'open', head: { sha: 'abc', ref: 'fix-x' }, body: 'No footer here.' }) as T,
        patch: async <T>(path: string) => {
          patched.push(path);
          return {} as T;
        },
      });
      try {
        runner.send({ kind: 'text_delta', text: `PR: ${prUrl}` });
        runner.send({ kind: 'turn_end', text: 'end_turn' });
        await refreshed;
        await new Promise((r) => setImmediate(r));
        assert.deepEqual(patched, prFooter ? ['/repos/acme/app/pulls/2'] : []);
      } finally {
        manager.stopPrWatcher();
        rmSync(root, { recursive: true, force: true });
      }
    }
  });

  it('never adds the PR footer to the PR a reviewer quotes', async () => {
    const { manager, runner, id } = office();
    const record = manager['live'].get(id)!.record;
    record.branch = 'fix-x';
    record.reviewingId = 'a-worker';
    const patched: string[] = [];
    manager.initPrWatcher({
      fetch: async <T>() => ({ number: 4, state: 'open', head: { sha: 'abc', ref: 'fix-x' }, body: '' }) as T,
      patch: async <T>(path: string) => {
        patched.push(path);
        return {} as T;
      },
    });
    try {
      runner.send({ kind: 'text_delta', text: 'Reviewed https://github.com/acme/app/pull/4' });
      runner.send({ kind: 'turn_end', text: 'end_turn' });
      await new Promise((r) => setImmediate(r));
      assert.deepEqual(patched, []);
    } finally {
      manager.stopPrWatcher();
    }
  });

  it('keeps the worker going when the PR footer cannot be added', async () => {
    const { manager, runner, view, id } = office();
    manager['live'].get(id)!.record.branch = 'fix-x';
    const prUrl = 'https://github.com/acme/app/pull/3';
    manager.initPrWatcher({
      fetch: async <T>() => ({ number: 3, state: 'open', head: { sha: 'abc', ref: 'fix-x' }, body: '' }) as T,
      patch: async () => {
        throw new Error('403 Resource not accessible');
      },
    });
    try {
      runner.send({ kind: 'text_delta', text: `PR: ${prUrl}` });
      runner.send({ kind: 'turn_end', text: 'end_turn' });
      await new Promise((r) => setImmediate(r));
      assert.equal(view().prUrl, prUrl);
      assert.equal(view().status, 'review');
    } finally {
      manager.stopPrWatcher();
    }
  });

  /** A GitHub with one open PR on `ref`, carrying review comments. */
  function githubWithPr(n: number, ref: string, author = 'ari-home', comments = 1) {
    return {
      fetch: async <T>(path: string): Promise<T | null> => {
        if (path === `/repos/acme/app/pulls/${n}`) {
          return { number: n, state: 'open', merged: false, mergeable: true, head: { sha: 'abc', ref }, user: { login: author }, body: '' } as T;
        }
        if (path.startsWith(`/repos/acme/app/pulls/${n}/comments`)) {
          return Array.from({ length: comments }, (_, i) => ({ id: i + 1, user: { login: 'reviewer' }, body: 'Rename this', html_url: `https://github.com/acme/app/pull/${n}#c${i + 1}` })) as T;
        }
        if (path.includes('/check-runs')) return { check_runs: [] } as T;
        return [] as T;
      },
      patch: async <T>() => ({}) as T,
    };
  }

  /** Polls every watched PR once, as the timer would, start and end reported. */
  async function pollAll(manager: AgentManager): Promise<void> {
    const watcher = manager['prWatcher']!;
    for (const state of [...watcher['watching'].values()]) await watcher['check'](state);
    await new Promise((r) => setImmediate(r));
  }

  /** Ada at a desk on fix-x with PR 3 open (checked as hers unless `prOwned` is false), GitHub answering with `api`, and what she is told. */
  async function adaWithPr(api: ReturnType<typeof githubWithPr> = githubWithPr(3, 'fix-x'), prOwned = true) {
    const { manager, runner, id, view } = office();
    await runner.start();
    const live = manager['live'].get(id)!;
    Object.assign(live.record, { branch: 'fix-x', prUrl: PR3, prOwned });
    manager['repos'].updateAgent(id, { branch: 'fix-x', prUrl: PR3, prOwned });
    manager.initPrWatcher(api);
    const toasts: string[] = [];
    const watches: Array<NonNullable<Agent['prWatch']>> = [];
    manager['bus'].subscribe((e) => {
      if (e.type === 'toast') toasts.push(e.toast.text);
      if (e.type === 'agent.updated' && e.agent.id === id && e.agent.prWatch) watches.push(e.agent.prWatch);
    });
    return { manager, runner, id, view, live, toasts, watches };
  }

  it('checks the PR straight away when the user turns watching on, and stops when they turn it off', async () => {
    const { manager, runner, id, view, watches } = await adaWithPr();
    try {
      assert.equal(view().prWatch?.on, false);
      await manager.setPrWatch(id, true);
      assert.deepEqual(manager['prWatcher']!.watchedPrs, [PR3]);
      assert.equal(manager['repos'].getAgent(id)?.prWatch?.on, true);
      await new Promise((r) => setImmediate(r));

      // Checking while the poll runs, then what it found and when.
      assert.equal(watches.some((w) => w.checking), true);
      assert.equal(view().prWatch?.checking, false);
      assert.deepEqual(view().prWatch?.lastResult, { kind: 'found', what: 'a new review comment' });
      assert.ok(view().prWatch?.lastCheckedAt);
      assert.equal(runner.prompts.length, 1);
      assert.match(runner.prompts[0]!, /reviewer left a review comment/);

      await pollAll(manager);
      assert.deepEqual(view().prWatch?.lastResult, { kind: 'clear' });
      assert.equal(runner.prompts.length, 1);

      await manager.setPrWatch(id, false);
      assert.deepEqual(manager['prWatcher']!.watchedPrs, []);
      assert.deepEqual(view().prWatch, { on: false, checking: false, lastCheckedAt: null, lastResult: null });
      assert.equal(manager['repos'].getAgent(id)?.prWatch?.on, false);
    } finally {
      manager.stopPrWatcher();
    }
  });

  it("doesn't send feedback again when watching is turned off and back on", async () => {
    const { manager, runner, id } = await adaWithPr();
    try {
      await manager.setPrWatch(id, true);
      await new Promise((r) => setImmediate(r));
      await manager.setPrWatch(id, false);
      await manager.setPrWatch(id, true);
      await new Promise((r) => setImmediate(r));
      assert.equal(runner.prompts.length, 1);
    } finally {
      manager.stopPrWatcher();
    }
  });

  it("says GitHub couldn't be reached when a check fails", async () => {
    const { manager, id, view } = await adaWithPr({
      fetch: async () => {
        throw new Error('502 Bad Gateway');
      },
      patch: async <T>() => ({}) as T,
    });
    try {
      await manager.setPrWatch(id, true);
      await new Promise((r) => setImmediate(r));
      assert.deepEqual(view().prWatch?.lastResult, { kind: 'error', message: '502 Bad Gateway', failures: 1 });
      assert.equal(view().prWatch?.on, true);
    } finally {
      manager.stopPrWatcher();
    }
  });

  it('tells the panel once when checks keep failing, and counts again after a good one', async () => {
    const github = githubWithPr(3, 'fix-x');
    let down = true;
    const { manager, id, view, toasts } = await adaWithPr({
      ...github,
      fetch: async <T>(path: string) => {
        if (down) throw new Error('GitHub did not answer GET /repos/acme/app/pulls/3.');
        return github.fetch<T>(path);
      },
    });
    const failing = "Watch PR for Ada keeps failing: GitHub did not answer GET /repos/acme/app/pulls/3. Still retrying every 2 min.";
    try {
      await manager.setPrWatch(id, true);
      await new Promise((r) => setImmediate(r));
      await pollAll(manager);
      assert.deepEqual(toasts, []);
      await pollAll(manager);
      await pollAll(manager);
      assert.deepEqual(view().prWatch?.lastResult, { kind: 'error', message: 'GitHub did not answer GET /repos/acme/app/pulls/3.', failures: 4 });
      assert.deepEqual(toasts, [failing]);
      assert.equal(view().prWatch?.on, true);

      down = false;
      await pollAll(manager);
      assert.notEqual(view().prWatch?.lastResult?.kind, 'error');
      down = true;
      await pollAll(manager);
      assert.deepEqual(view().prWatch?.lastResult, { kind: 'error', message: 'GitHub did not answer GET /repos/acme/app/pulls/3.', failures: 1 });
      assert.deepEqual(toasts, [failing]);
    } finally {
      manager.stopPrWatcher();
    }
  });

  it('refuses to watch a PR that is not the worker\'s own', async () => {
    for (const patch of [{ prUrl: null }, { branch: null }, { reviewingId: 'a-bo' }] as Array<Partial<Agent>>) {
      const { manager, id } = office();
      Object.assign(manager['live'].get(id)!.record, { prUrl: PR3, branch: 'fix-x' }, patch);
      await assert.rejects(() => manager.setPrWatch(id, true), /no PR of their own/, JSON.stringify(patch));
      assert.equal(manager['live'].get(id)!.record.prWatch?.on ?? false, false);
    }
  });

  it('refuses to watch a PR on another branch, rather than turning it on and then off', async () => {
    const { manager, runner, id, view, watches } = await adaWithPr(githubWithPr(3, 'toms-branch'), false);
    try {
      await assert.rejects(() => manager.setPrWatch(id, true), { message: "PR #3 isn't on Ada's branch, so it can't be watched." });
      await new Promise((r) => setImmediate(r));
      assert.equal(view().prWatch?.on ?? false, false);
      assert.equal(watches.some((w) => w.on), false);
      assert.equal(view().prOwned, false);
      assert.equal(manager['repos'].getAgent(id)?.prWatch?.on ?? false, false);
      assert.deepEqual(manager['prWatcher']!.watchedPrs, []);
      assert.deepEqual(runner.prompts, []);
    } finally {
      manager.stopPrWatcher();
    }
  });

  it("checks a PR not yet confirmed as the worker's before watching it, and records it as theirs", async () => {
    const { manager, id, view } = await adaWithPr(githubWithPr(3, 'fix-x'), false);
    try {
      await manager.setPrWatch(id, true);
      assert.equal(view().prOwned, true);
      assert.equal(manager['repos'].getAgent(id)?.prOwned, true);
      assert.equal(view().prWatch?.on, true);
      assert.deepEqual(manager['prWatcher']!.watchedPrs, [PR3]);
    } finally {
      manager.stopPrWatcher();
    }
  });

  it('says PR watching is off when there is no watcher to check an unconfirmed PR', async () => {
    const { manager, id } = office();
    Object.assign(manager['live'].get(id)!.record, { prUrl: PR3, branch: 'fix-x', prOwned: false });
    await assert.rejects(() => manager.setPrWatch(id, true), { message: "PR watching is turned off for this office, so PR #3 can't be watched." });
    assert.equal(manager['live'].get(id)!.record.prWatch?.on ?? false, false);
  });

  it("refuses to watch an unconfirmed PR while GitHub can't say whose branch it is on", async () => {
    const { manager, id, view } = await adaWithPr({ fetch: async () => null, patch: async <T>() => ({}) as T }, false);
    try {
      await assert.rejects(() => manager.setPrWatch(id, true), /Couldn't check PR #3 on GitHub: GitHub says it isn't there for the account acme\/app is read as/);
      assert.equal(view().prWatch?.on ?? false, false);
      assert.deepEqual(manager['prWatcher']!.watchedPrs, []);
    } finally {
      manager.stopPrWatcher();
    }
  });

  it("shows why GitHub wouldn't let the office check a PR beside Watch PR, whose switch checks again", async () => {
    const { manager, runner, view, id } = office();
    manager['live'].get(id)!.record.branch = 'fix-x';
    let github: 'refuses' | 'down' | 'reads' = 'refuses';
    const reads = githubOn('fix-x');
    manager.initPrWatcher({
      ...reads,
      fetch: async <T>(path: string) => {
        if (github === 'refuses') throw new Error('No GitHub account here can read acme/app. Connect it in Settings → Repos.');
        if (github === 'down') throw new GitHubNoAnswer('GitHub did not answer GET /repos/acme/app/pulls/3.');
        return reads.fetch<T>(path);
      },
    });
    try {
      runner.send({ kind: 'text_delta', text: `Done! PR is at ${PR3}` });
      runner.send({ kind: 'turn_end', text: 'end_turn' });
      await until(() => !!view().prCheckError);
      assert.equal(view().prOwned, false);
      assert.equal(viewPrUrl(view()), null);
      assert.equal(canWatchPr(view()), true);
      assert.equal(prWatchLine(view(), Date.now()), "Couldn't check PR #3 on GitHub: No GitHub account here can read acme/app. Connect it in Settings → Repos");

      // Still blocked: the switch says so again, and stays off.
      await assert.rejects(() => manager.setPrWatch(id, true), /Couldn't check PR #3 on GitHub: No GitHub account here can read acme\/app/);
      assert.equal(view().prWatch?.on ?? false, false);

      // GitHub giving no answer says nothing new about the account, so the reason stays as it was.
      github = 'down';
      await manager['confirmPrOwner'](manager['live'].get(id)!, PR3);
      assert.match(view().prCheckError ?? '', /No GitHub account here can read acme\/app/);

      github = 'reads';
      await manager.setPrWatch(id, true);
      assert.equal(view().prCheckError, null);
      assert.equal(view().prOwned, true);
      assert.equal(viewPrUrl(view()), PR3);
      assert.equal(view().prWatch?.on, true);
    } finally {
      manager.stopPrWatcher();
    }
  });

  it("shows nothing beside Watch PR when GitHub only gave no answer, as in an outage", async () => {
    const { manager, runner, view, id } = office();
    manager['live'].get(id)!.record.branch = 'fix-x';
    manager.initPrWatcher({
      fetch: async () => {
        throw new GitHubNoAnswer('GitHub did not answer GET /repos/acme/app/pulls/3.');
      },
      patch: async <T>() => ({}) as T,
    });
    let checked: Promise<void> | null = null;
    const confirm = manager['confirmPrOwner'].bind(manager);
    manager['confirmPrOwner'] = (l, url) => (checked = confirm(l, url));
    try {
      runner.send({ kind: 'text_delta', text: `Done! PR is at ${PR3}` });
      runner.send({ kind: 'turn_end', text: 'end_turn' });
      await until(() => checked !== null);
      await checked;
      assert.equal(view().prCheckError, null);
      assert.equal(canWatchPr(view()), false);
      await assert.rejects(() => manager.setPrWatch(id, true), { message: "GitHub didn't answer about PR #3. Try again in a moment." });
      assert.equal(view().prCheckError, null);
    } finally {
      manager.stopPrWatcher();
    }
  });

  /** Waits out the git call a new PR link makes before its watch follows. */
  async function until(done: () => boolean): Promise<void> {
    for (let i = 0; !done(); i++) {
      if (i === 200) throw new Error('Timed out');
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  /** Moves Ada's desk into a real worktree on fix-x, then checks out `to` there, as a worker opening a PR from a new branch does. */
  function switchBranch(live: { record: Agent }, to: string): string {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'ao-switch-')));
    execFileSync('git', ['init', '-q', '-b', 'fix-x', root]);
    execFileSync('git', ['-C', root, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']);
    execFileSync('git', ['-C', root, 'switch', '-q', '-c', to]);
    live.record.worktreePath = root;
    return root;
  }

  /** GitHub with every PR open on `head.ref`, which a test can move. */
  function githubOn(ref: string) {
    const head = { ref };
    return {
      head,
      fetch: async <T>(path: string): Promise<T | null> => {
        const n = /\/pulls\/(\d+)$/.exec(path)?.[1];
        if (n) return { number: Number(n), state: 'open', merged: false, mergeable: true, head: { sha: 'abc', ref: head.ref }, user: { login: 'ari-home' }, body: '' } as T;
        if (path.includes('/check-runs')) return { check_runs: [] } as T;
        return [] as T;
      },
      patch: async <T>() => ({}) as T,
    };
  }

  it('takes up the branch the worktree moved to when watching is turned on, so its PR stays watched', async () => {
    const { manager, id, view, live, toasts } = await adaWithPr(githubOn('fix-y'));
    const root = switchBranch(live, 'fix-y');
    try {
      await manager.setPrWatch(id, true);
      await pollAll(manager);
      assert.equal(view().branch, 'fix-y');
      assert.equal(manager['repos'].getAgent(id)?.branch, 'fix-y');
      assert.equal(view().prWatch?.on, true);
      assert.deepEqual(manager['prWatcher']!.watchedPrs, [PR3]);
      assert.deepEqual(toasts, []);
    } finally {
      manager.stopPrWatcher();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('takes up the new branch of a PR the worker links, and its watch follows', async () => {
    const PR8 = 'https://github.com/acme/app/pull/8';
    const github = githubOn('fix-x');
    const { manager, runner, id, view, live, toasts } = await adaWithPr(github);
    try {
      await manager.setPrWatch(id, true);
      await pollAll(manager);
      github.head.ref = 'fix-y';
      const root = switchBranch(live, 'fix-y');
      try {
        runner.send({ kind: 'text_delta', text: `Opened ${PR8}` });
        runner.send({ kind: 'turn_end', text: 'end_turn' });
        await until(() => manager['prWatcher']!.watchedPrs.includes(PR8));
        await pollAll(manager);
        assert.equal(manager['repos'].getAgent(id)?.branch, 'fix-y');
        assert.equal(view().prWatch?.on, true);
        assert.equal(toasts.some((t) => t.includes("isn't on")), false, toasts.join('\n'));
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    } finally {
      manager.stopPrWatcher();
    }
  });

  it("keeps the worker's branch when the worktree is on one that isn't the PR's", async () => {
    const { manager, id, view, live, toasts } = await adaWithPr(githubOn('fix-x'));
    const root = switchBranch(live, 'scratch');
    try {
      await manager.setPrWatch(id, true);
      await pollAll(manager);
      assert.equal(manager['repos'].getAgent(id)?.branch, 'fix-x');
      assert.equal(view().prWatch?.on, true);
      assert.deepEqual(toasts, []);
    } finally {
      manager.stopPrWatcher();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('shows the new branch of a linked PR even while watching is off', async () => {
    const PR8 = 'https://github.com/acme/app/pull/8';
    const { manager, runner, id, live } = await adaWithPr(githubOn('fix-y'));
    const root = switchBranch(live, 'fix-y');
    const branches: Array<string | null> = [];
    manager['bus'].subscribe((e) => {
      if (e.type === 'agent.updated' && e.agent.id === id) branches.push(e.agent.branch);
    });
    try {
      runner.send({ kind: 'text_delta', text: `Opened ${PR8}` });
      runner.send({ kind: 'turn_end', text: 'end_turn' });
      await until(() => branches.includes('fix-y'));
      assert.equal(manager['repos'].getAgent(id)?.branch, 'fix-y');
      assert.deepEqual(manager['prWatcher']!.watchedPrs, []);
    } finally {
      manager.stopPrWatcher();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("doesn't turn watching on for a worker marked done while its branch was read", async () => {
    const { manager, id, live } = await adaWithPr();
    const refresh = manager['refreshBranch'].bind(manager);
    manager['refreshBranch'] = async (l, url) => {
      await refresh(l, url);
      live.closing = true;
    };
    try {
      await assert.rejects(() => manager.setPrWatch(id, true), /being marked done/);
      assert.equal(live.record.prWatch?.on ?? false, false);
      assert.equal(manager['repos'].getAgent(id)?.prWatch?.on ?? false, false);
      assert.deepEqual(manager['prWatcher']!.watchedPrs, []);
    } finally {
      manager.stopPrWatcher();
    }
  });

  it("keeps a reviewer's branch, the worker's it shares, whatever its worktree has checked out", async () => {
    const { manager, id, live } = await adaWithPr();
    live.record.reviewingId = 'a-bo';
    const root = switchBranch(live, 'fix-y');
    try {
      await manager['refreshBranch'](live, PR3);
      assert.equal(manager['repos'].getAgent(id)?.branch, 'fix-x');
      assert.equal(live.record.branch, 'fix-x');
    } finally {
      manager.stopPrWatcher();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('follows the worker to a new PR while watching is on, checks it at once, and drops the one it replaced', async () => {
    const PR8 = 'https://github.com/acme/app/pull/8';
    const { manager, runner, id, live, watches } = await adaWithPr();
    try {
      await manager.setPrWatch(id, true);
      await new Promise((r) => setImmediate(r));
      assert.deepEqual(live.record.prWatch?.lastResult, { kind: 'found', what: 'a new review comment' });
      // With a reviewer attached the status doesn't change, so the reset has to be sent on its own.
      live.record.reviewerId = 'r-rex';
      watches.length = 0;
      // PR 8 is on GitHub too, so the check it gets at once keeps it watched.
      Object.assign(manager['prWatcher']!, { api: githubOn('fix-x') });
      runner.send({ kind: 'text_delta', text: `Opened ${PR8}` });
      runner.send({ kind: 'turn_end', text: 'end_turn' });
      await until(() => manager['prWatcher']!.watchedPrs.includes(PR8));
      assert.deepEqual(manager['prWatcher']!.watchedPrs, [PR8]);
      assert.equal(live.record.prWatch?.on, true);
      const reset = watches.findIndex((w) => w.on && !w.checking && !w.lastCheckedAt && !w.lastResult);
      assert.ok(reset >= 0, JSON.stringify(watches));
      // Checked at once, as a switch turned on is.
      assert.equal(watches[reset + 1]?.checking, true);
    } finally {
      manager.stopPrWatcher();
    }
  });

  it("won't watch a PR another worker's watch has, so one worker hears its feedback", async () => {
    const { manager, workers } = office(['Ada', 'Bo']);
    for (const w of workers) {
      Object.assign(manager['live'].get(w.id)!.record, { prUrl: PR3, branch: 'fix-x' });
    }
    manager.initPrWatcher(githubWithPr(3, 'fix-x'));
    try {
      await manager.setPrWatch(workers[0]!.id, true);
      await assert.rejects(() => manager.setPrWatch(workers[1]!.id, true), /PR #3 is already watched for Ada/);
      assert.equal(workers[1]!.view().prWatch?.on ?? false, false);
      assert.equal(manager['prWatcher']!.watcherOf(PR3), workers[0]!.id);
    } finally {
      manager.stopPrWatcher();
    }
  });

  it("turns a following worker's switch off when its new PR is another worker's watch", async () => {
    const { manager, workers } = office(['Ada', 'Bo']);
    const [ada, bo] = workers as [(typeof workers)[0], (typeof workers)[0]];
    Object.assign(manager['live'].get(ada.id)!.record, { prUrl: PR3, branch: 'fix-x', prOwned: true });
    Object.assign(manager['live'].get(bo.id)!.record, { prUrl: 'https://github.com/acme/app/pull/8', branch: 'fix-y', prOwned: true });
    await bo.runner.start();
    manager.initPrWatcher(githubWithPr(3, 'fix-x'));
    const toasts: string[] = [];
    manager['bus'].subscribe((e) => {
      if (e.type === 'toast') toasts.push(e.toast.text);
    });
    try {
      await manager.setPrWatch(ada.id, true);
      await manager.setPrWatch(bo.id, true);
      bo.runner.send({ kind: 'text_delta', text: `See ${PR3}` });
      bo.runner.send({ kind: 'turn_end', text: 'end_turn' });
      await until(() => toasts.some((t) => t.includes('already watched')));
      assert.equal(bo.view().prWatch?.on, false);
      assert.equal(manager['prWatcher']!.watcherOf(PR3), ada.id);
      assert.ok(toasts.includes("PR #3 is already watched for Ada, so Bo's isn't."), toasts.join('\n'));
    } finally {
      manager.stopPrWatcher();
    }
  });

  it('stops watching when the worker is fired or marked done, and a rehire starts with it off', async () => {
    for (const leave of ['fire', 'done'] as const) {
      const { manager, id } = await adaWithPr();
      Object.assign(manager['game'], { onDone() {}, publish() {} });
      Object.assign(manager, { sources: { resolve: () => ({ source: { markDone: async () => {} }, key: 'ASK-1' }) } });
      try {
        await manager.setPrWatch(id, true);
        if (leave === 'fire') await manager.fire(id, { removeWorktree: false });
        else await manager.markDone(id);
        assert.deepEqual(manager['prWatcher']!.watchedPrs, [], leave);
        assert.equal(manager['repos'].getAgent(id)?.prWatch?.on, false, leave);
      } finally {
        manager.stopPrWatcher();
      }
    }
  });

  it('sends a worker one message for a batch of review comments, and nothing to Pam', async () => {
    const { manager, runner, id, toasts } = await adaWithPr(githubWithPr(3, 'fix-x', 'ari-home', 3));
    try {
      await manager.setPrWatch(id, true);
      await new Promise((r) => setImmediate(r));
      await pollAll(manager);

      assert.equal(runner.prompts.length, 1);
      assert.match(runner.prompts[0]!, /reviewer left 3 review comments\. Please review them: https:\/\/github\.com\/acme\/app\/pull\/3\/files/);
      assert.deepEqual(toasts, []);
      const pam = manager.listAgents().find((a) => a.id === PAM_ID)!;
      assert.deepEqual(manager['repos'].listMessages(pam.conversationId), []);
    } finally {
      manager.stopPrWatcher();
    }
  });

  /**
   * Restarts an office whose workers linked PR 3, with watching turned on
   * for each, and says whose watch came back.
   */
  function watcherAfterRestart(...workers: Partial<Agent>[]): string[] {
    const repos = new Repositories(openDb(':memory:'));
    workers.forEach((patch, seat) => {
      const record = { ...seated(`W${seat}`, seat), prUrl: PR3, branch: 'fix-3', ...patch };
      repos.insertAgent(record);
      repos.updateAgent(record.id, { prWatchOn: true });
    });
    const manager = new AgentManager(structuredClone(DEFAULT_CONFIG), repos, {} as WorkSources, new EventBus(), { onAnswer() {} } as unknown as Game);
    manager.restoreFromDb();
    manager.initPrWatcher({ fetch: async () => null, patch: async () => null as never });
    try {
      return [...manager['prWatcher']!['watching'].values()].map((s) => s.agentId);
    } finally {
      manager.stopPrWatcher();
    }
  }

  it('watches again after a restart only the workers at a desk who turned it on and own their PR', () => {
    assert.deepEqual(watcherAfterRestart({ id: 'a-owner' }), ['a-owner']);
    // An Ask worker or a reviewer on the same PR never takes the owner's watch.
    assert.deepEqual(watcherAfterRestart({ id: 'a-asker', kind: 'ask', branch: null }, { id: 'a-owner' }), ['a-owner']);
    assert.deepEqual(watcherAfterRestart({ id: 'r-reviewer', kind: 'research', reviewingId: 'a-owner' }, { id: 'a-owner' }), ['a-owner']);
    // A worker who left its desk isn't watched.
    assert.deepEqual(watcherAfterRestart({ id: 'a-gone', status: 'done', endedAt: '2026-10-31T10:00:00.000Z' }), []);
    // Two owners of one PR: the first keeps the watch.
    assert.deepEqual(watcherAfterRestart({ id: 'a-first' }, { id: 'a-second' }), ['a-first']);
  });

  it("picks a restored worker's PR watch up where it left off, keeps it while watching is off, and forgets the others", async () => {
    const repos = new Repositories(openDb(':memory:'));
    const record = seated('Ada', 0);
    record.prUrl = PR3;
    record.branch = 'fix-x';
    repos.insertAgent(record);
    repos.updateAgent(record.id, { prWatchOn: true });
    repos.savePrWatch('https://github.com/acme/app/pull/9', '{"fixAttempts":2}');
    const boot = async () => {
      const manager = new AgentManager(structuredClone(DEFAULT_CONFIG), repos, {} as WorkSources, new EventBus(), { onAnswer() {} } as unknown as Game);
      manager.restoreFromDb();
      const runner = new FakeRunner({ worktreePath: '/tmp/agent-office-test' });
      await runner.start();
      const live = manager['live'].get(record.id)!;
      live.runner = runner;
      manager['wire'](live);
      manager.initPrWatcher(githubWithPr(3, 'fix-x', 'ari-home', 2));
      return { manager, runner };
    };

    const before = await boot();
    try {
      assert.equal(repos.getPrWatch('https://github.com/acme/app/pull/9'), null);
      await pollAll(before.manager);
      assert.equal(before.runner.prompts.length, 1);
      await before.manager.setPrWatch(record.id, false);
    } finally {
      before.manager.stopPrWatcher();
    }

    const after = await boot();
    try {
      assert.deepEqual(after.manager['prWatcher']!.watchedPrs, []);
      assert.deepEqual(JSON.parse(repos.getPrWatch(PR3)!).seenCommentIds, [1, 2]);
      await after.manager.setPrWatch(record.id, true);
      await pollAll(after.manager);
      assert.deepEqual(after.runner.prompts, []);
    } finally {
      after.manager.stopPrWatcher();
    }
  });

  it('sends one message for every problem in a poll, and keeps sending new ones with no cap', async () => {
    let comments = 1;
    const { manager, runner, id, view, toasts } = await adaWithPr({
      fetch: async <T>(path: string): Promise<T | null> => {
        if (path === '/repos/acme/app/pulls/3') {
          return { number: 3, state: 'open', merged: false, mergeable: false, head: { sha: 'abc', ref: 'fix-x' }, user: { login: 'ari-home' }, body: '' } as T;
        }
        if (path.includes('/check-runs')) {
          return { check_runs: [1, 2].map((n) => ({ id: n, name: `CI ${n}`, status: 'completed', conclusion: 'failure', html_url: null })) } as T;
        }
        if (path.startsWith('/repos/acme/app/pulls/3/comments')) {
          return Array.from({ length: comments }, (_, i) => ({ id: i + 1, user: { login: 'reviewer' }, body: 'Rename this', html_url: '' })) as T;
        }
        return [] as T;
      },
      patch: async <T>() => ({}) as T,
    });
    try {
      await manager.setPrWatch(id, true);
      await new Promise((r) => setImmediate(r));
      assert.equal(runner.prompts.length, 1);
      assert.match(runner.prompts[0]!, /merge conflicts[\s\S]*CI 1[\s\S]*CI 2[\s\S]*reviewer left a review comment/);
      assert.deepEqual(manager['live'].get(id)!.record.prWatch?.lastResult, {
        kind: 'found',
        what: 'merge conflicts, a failed check, "CI 1", a failed check, "CI 2" and a new review comment',
      });

      for (const round of [2, 3, 4, 5, 6]) {
        comments += 1;
        await pollAll(manager);
        assert.equal(runner.prompts.length, round);
        assert.match(runner.prompts.at(-1)!, /reviewer left a review comment/);
        assert.doesNotMatch(runner.prompts.at(-1)!, /attempt/);
      }
      await pollAll(manager);
      assert.equal(runner.prompts.length, 6);
      assert.deepEqual(view().prWatch?.lastResult, { kind: 'clear' });
      assert.deepEqual(toasts, []);
    } finally {
      manager.stopPrWatcher();
    }
  });

  it("sends an automated worker's PR problems every time, with no budget", async () => {
    const { manager, runner, id, live, toasts } = await adaWithPr();
    manager.automation = {
      autoStarts: () => false, onTurnEnd: () => undefined, mayResume: () => true,
      onWorkerLeft: () => undefined,
      onReviewed: () => false,
      jobHold: () => null,
      publishNow: async () => ({ prUrl: null }),
    };
    try {
      live.record.prWatch = { on: true, checking: false, lastCheckedAt: null, lastResult: null };
      const event = { agentId: id, agentName: 'Ada', prUrl: PR3, repo: 'acme/app', number: 3, branch: 'fix-x', problems: [{ kind: 'conflict' as const, conflictingFiles: [] }] };
      for (let i = 0; i < 5; i++) await manager['handlePrEvent'](event);
      assert.equal(runner.prompts.length, 5);
      assert.deepEqual(toasts, []);
    } finally {
      manager.stopPrWatcher();
    }
  });

  for (const { found, search, note, read } of PUSH_SEARCHES) {
    it(`sends the lessons on pushing after the review lessons with a PR's problems, given ${found}`, async () => {
      const { manager, runner, id, live } = await adaWithPr();
      try {
        live.record.repoPath = '/tmp/agent-office-test';
        live.record.prWatch = { on: true, checking: false, lastCheckedAt: null, lastResult: null };
        const noted = stubPushSearch(manager, search);
        const review = { kind: 'review' as const, authors: ['lead'], comments: 1, changesRequested: false, url: PR3, threads: [{ reviewer: 'lead', url: `${PR3}#discussion_r1` }] };
        await manager['handlePrEvent']({
          agentId: id, agentName: 'Ada', prUrl: PR3, repo: 'acme/app', number: 3, branch: 'fix-x',
          problems: [review],
        });
        assert.ok(runner.prompts[0]!.endsWith(`${prFixMessage([review], 'fix-x')}${note}`), runner.prompts[0]);
        assert.deepEqual(noted, read);
      } finally {
        manager.stopPrWatcher();
      }
    });
  }

  it('sends nothing for a poll that ends after watching was turned off', async () => {
    const { manager, runner, id } = await adaWithPr();
    try {
      manager['live'].get(id)!.record.prWatch = { on: false, checking: false, lastCheckedAt: null, lastResult: null };
      await manager['handlePrEvent']({
        agentId: id, agentName: 'Ada', prUrl: PR3, repo: 'acme/app', number: 3, branch: 'fix-x',
        problems: [{ kind: 'conflict', conflictingFiles: [] }],
      });
      assert.deepEqual(runner.prompts, []);
    } finally {
      manager.stopPrWatcher();
    }
  });

  const PR1 = 'https://github.com/acme/app/pull/1';

  function adaAtReview() {
    const repos = new Repositories(openDb(':memory:'));
    const bus = new EventBus();
    const game = { onAnswer() {} } as unknown as Game;
    const manager = new AgentManager(structuredClone(DEFAULT_CONFIG), repos, {} as WorkSources, bus, game);
    const record = seated('Ada', 0);
    record.prUrl = PR1;
    record.status = 'review';
    repos.insertAgent(record);
    manager.restoreFromDb();
    return { repos, bus, manager, id: record.id };
  }

  it('notifies when a PR is merged and moves the worker to pr_merged', async () => {
    const { repos, bus, manager, id } = adaAtReview();
    const toasts: string[] = [];
    const statuses: string[] = [];
    bus.subscribe((e) => {
      if (e.type === 'toast') toasts.push(e.toast.text);
      if (e.type === 'agent.status' && e.agentId === id) statuses.push(e.status);
    });

    await manager['handlePrEvent']({ agentId: id, prUrl: PR1, merged: true });

    assert.ok(toasts.some((t) => t.includes('merged')));
    assert.deepEqual(statuses, ['pr_merged']);
    assert.equal(repos.getAgent(id)!.status, 'pr_merged');
  });

  it('leaves the status alone when a PR is closed without merging', async () => {
    const { repos, manager, id } = adaAtReview();
    await manager['handlePrEvent']({ agentId: id, prUrl: PR1, merged: false });
    assert.equal(repos.getAgent(id)!.status, 'review');
  });

  it('keeps a merged PR at pr_merged after a later turn ends', async () => {
    const { manager, id } = adaAtReview();
    await manager['handlePrEvent']({ agentId: id, prUrl: PR1, merged: true });
    const l = manager['live'].get(id)!;
    manager['setStatus'](l, 'working');
    l.turnText = `Rebased, nothing else to do. ${PR1}`;
    manager['onTurnEnd'](l);
    assert.equal(l.record.status, 'pr_merged');

    manager['setStatus'](l, 'working');
    manager['onTurnEnd'](l);
    assert.equal(l.record.status, 'pr_merged');

    manager['setStatus'](l, 'working');
    l.turnText = 'Merged. Should I delete the branch?';
    manager['onTurnEnd'](l);
    assert.equal(l.record.status, 'pr_merged');
  });

  it('goes back to review once the worker opens another PR after a merge', async () => {
    const { manager, id } = adaAtReview();
    await manager['handlePrEvent']({ agentId: id, prUrl: PR1, merged: true });
    const l = manager['live'].get(id)!;
    manager['setStatus'](l, 'working');
    l.turnText = 'Follow-up is up: https://github.com/acme/app/pull/2';
    manager['onTurnEnd'](l);
    assert.equal(l.record.status, 'review');
  });
});

describe('Pam, the built-in secretary', () => {
  it('is created once, survives reloads, and is not counted as a hire', async () => {
    const repos = new Repositories(openDb(':memory:'));
    const bus = new EventBus();
    const game = { onAnswer() {} } as unknown as Game;
    const cfg = structuredClone(DEFAULT_CONFIG);
    const first = new AgentManager(cfg, repos, {} as WorkSources, bus, game);
    first.restoreFromDb();

    const pam = first.listAgents().find((a) => a.id === PAM_ID)!;
    assert.equal(pam.name, 'Pam');
    assert.equal(pam.builtInPam, true);
    assert.equal(pam.deskIndex, -1);
    assert.equal(pam.repoPath, null);
    assert.equal(pam.branch, null);
    assert.equal(pam.look.hairColor, '#c9a15a');
    assert.equal(repos.countAgents(), 0);

    repos.updateAgent(PAM_ID, { look: { ...pam.look, hairColor: '#b0442a' } });
    await first.shutdown();
    const second = new AgentManager(cfg, repos, {} as WorkSources, bus, game);
    second.restoreFromDb();
    assert.equal(second.listAgents().filter((a) => a.builtInPam).length, 1);
    assert.equal(second.listAgents().find((a) => a.id === PAM_ID)?.look.hairColor, '#c9a15a');
  });

  it('does not take a PR link she relays as her own', () => {
    const { manager } = office();
    const live = manager['live'].get(PAM_ID)!;
    const runner = new FakeRunner({ worktreePath: live.record.worktreePath });
    live.runner = runner;
    manager['wire'](live);
    const toasts: string[] = [];
    manager['bus'].subscribe((e: { type: string; toast?: { text: string } }) => {
      if (e.type === 'toast' && e.toast) toasts.push(e.toast.text);
    });

    runner.send({ kind: 'text_delta', text: 'Sent Bo’s fixes for https://github.com/acme/app/pull/106 to Lu.' });
    runner.send({ kind: 'turn_end', text: 'end_turn' });

    const pam = manager.listAgents().find((a) => a.id === PAM_ID)!;
    assert.equal(pam.prUrl, null);
    assert.notEqual(pam.status, 'review');
    assert.ok(!toasts.some((t) => t.includes('opened a PR')));
  });

  it('comes back at reception when an older build left her stuck in review', () => {
    const repos = new Repositories(openDb(':memory:'));
    const bus = new EventBus();
    const game = { onAnswer() {} } as unknown as Game;
    const cfg = structuredClone(DEFAULT_CONFIG);
    new AgentManager(cfg, repos, {} as WorkSources, bus, game).restoreFromDb();
    repos.updateAgent(PAM_ID, { prUrl: 'https://github.com/acme/app/pull/106', status: 'review', bubble: 'PR ready for review' });

    const manager = new AgentManager(cfg, repos, {} as WorkSources, bus, game);
    manager.restoreFromDb();
    const pam = manager.listAgents().find((a) => a.id === PAM_ID)!;
    assert.equal(pam.status, 'idle');
    assert.equal(pam.bubble, 'At reception');
    assert.equal(pam.prUrl, null);
  });

  it('cannot be fired, marked done, renamed, or given a worktree', async () => {
    const { manager } = office();
    await assert.rejects(() => manager.fire(PAM_ID, { removeWorktree: true }), /cannot be fired/);
    await assert.rejects(() => manager.markDone(PAM_ID), /stays at reception/);
    await assert.rejects(() => manager.startWork(PAM_ID), /never creates a worktree/);
    assert.throws(() => manager.rename(PAM_ID, 'Not Pam'), /built-in name/);
    assert.equal(manager.listAgents().find((a) => a.id === PAM_ID)?.endedAt, null);
  });

  it('offers its private hire tool and reports immediate and queued hires', async () => {
    const { manager } = office();
    const tools = manager.officeTools(PAM_ID)!;
    assert.deepEqual((await tools.listTools()).map((t) => t.name), ['hire_worker', 'list_repos', 'find_capability', 'open_screen', 'what_is_new', 'list_spaces', 'create_space', 'rename_space', 'delete_space', 'switch_space', 'get_setting', 'set_setting', 'draft_ticket_from_report', 'submit_feedback', 'message_worker', 'list_workers', 'remember', 'recall']);
    // Non-Pam workers now also have office tools (tell_pam, message_worker, list_workers)
    const workerTools = manager.officeTools('a-ada');
    assert.ok(workerTools !== null, 'Non-Pam workers should have office tools');
    assert.ok(!(await workerTools!.listTools()).some((t) => t.name === 'hire_worker'), 'Non-Pam workers should not have hire_worker');
    assert.ok((await workerTools!.listTools()).some((t) => t.name === 'request_hire'), 'Non-Pam workers ask Pam for a hire with request_hire');

    const hired = seated('Bo', 2);
    manager.hire = async () => hired;
    const immediate = await tools.callTool('hire_worker', { task: 'Fix the report' });
    assert.equal(immediate.isError, undefined);
    assert.match((immediate.content[0] as { text: string }).text, /Bo \(ID a-bo\) was hired/);

    manager.hire = async () => { throw new HireError('queued', 'queued'); };
    const queued = await tools.callTool('hire_worker', { ticket_key: 'github:acme/app#42' });
    assert.equal(queued.isError, undefined);
    assert.match((queued.content[0] as { text: string }).text, /waiting queue/);
  });

  it('messages any worker by name, and the message reaches their agent', async () => {
    const { manager, workers } = office(['Telegram Investigator']);
    const [inv] = workers;
    await inv!.runner.start();
    const result = await manager.officeTools(PAM_ID)!.callTool('message_worker', {
      worker_id: '@telegram investigator',
      message: 'The bot token is in 1Password.',
    });
    assert.equal(result.isError, undefined);
    assert.equal(inv!.runner.prompts.length, 1);
    assert.match(inv!.runner.prompts[0]!, /From Pam[\s\S]*bot token/);

    const unknown = await manager.officeTools(PAM_ID)!.callTool('message_worker', { worker_id: 'Nobody', message: 'hi' });
    assert.equal(unknown.isError, true);
    assert.match((unknown.content[0] as { text: string }).text, /list_workers/);
  });

  it('lets workers message each other back and forth without an @-mention', async () => {
    const { manager, workers } = office(['Ada', 'Bo']);
    const [ada, bo] = workers;
    await ada!.runner.start();
    await bo!.runner.start();
    const send = (from: string, to: string) =>
      manager.officeTools(from)!.callTool('message_worker', { worker_id: to, message: 'ping' });

    assert.equal((await send(ada!.id, 'Bo')).isError, undefined);
    assert.equal((await send(ada!.id, 'Bo')).isError, undefined);
    assert.equal((await send(bo!.id, 'Ada')).isError, undefined);
    assert.equal((await send(bo!.id, 'Ada')).isError, undefined);
    assert.equal(bo!.runner.prompts.length, 2);
    assert.equal(ada!.runner.prompts.length, 2);
    // Nobody asked for it, so it must not read as the user's order.
    assert.match(bo!.runner.prompts[0]!, /From Ada:/);
    assert.doesNotMatch(bo!.runner.prompts[0]!, /at your request/);
  });

  it('tells the recipient how to reply to the sender', async () => {
    const { manager, workers } = office(['Ivo', 'Dee']);
    const [ivo, dee] = workers;
    await dee!.runner.start();
    await manager.officeTools(ivo!.id)!.callTool('message_worker', { worker_id: 'Dee', message: 'Which port?' });
    assert.match(dee!.runner.prompts[0]!, /message_worker[\s\S]*a-ivo/);
    await manager.officeTools(ivo!.id)!.callTool('message_worker', { worker_id: 'Dee', message: 'Which port?' });
    await manager.officeTools(PAM_ID)!.callTool('message_worker', { worker_id: 'Dee', message: 'Which port?' });
    assert.match(dee!.runner.prompts[2]!, /tell_pam/);
  });

  it('forwards a reply given only in chat to the sender, once', async () => {
    const { manager, workers } = office(['Ivo', 'Dee']);
    const [ivo, dee] = workers;
    await ivo!.runner.start();
    await dee!.runner.start();
    await manager.officeTools(ivo!.id)!.callTool('message_worker', { worker_id: 'Dee', message: 'Which port?' });
    dee!.runner.send({ kind: 'text_delta', text: 'Port 4318.' });
    dee!.runner.send({ kind: 'turn_end', text: 'end_turn' });
    await new Promise((r) => setImmediate(r));
    assert.equal(ivo!.runner.prompts.length, 1);
    assert.match(ivo!.runner.prompts[0]!, /From Dee[\s\S]*Port 4318\./);

    ivo!.runner.send({ kind: 'text_delta', text: 'Thanks.' });
    ivo!.runner.send({ kind: 'turn_end', text: 'end_turn' });
    await new Promise((r) => setImmediate(r));
    assert.equal(dee!.runner.prompts.length, 1);
  });

  it('does not forward when the recipient replied with a tool', async () => {
    const { manager, workers } = office(['Ivo', 'Dee']);
    const [ivo, dee] = workers;
    await ivo!.runner.start();
    await dee!.runner.start();
    await manager.officeTools(ivo!.id)!.callTool('message_worker', { worker_id: 'Dee', message: 'Which port?' });
    await manager.officeTools(dee!.id)!.callTool('message_worker', { worker_id: 'Ivo', message: 'Port 4318.' });
    dee!.runner.send({ kind: 'text_delta', text: 'Told Ivo.' });
    dee!.runner.send({ kind: 'turn_end', text: 'end_turn' });
    await new Promise((r) => setImmediate(r));
    assert.equal(ivo!.runner.prompts.length, 1);
    assert.match(ivo!.runner.prompts[0]!, /Port 4318\./);
  });

  it('forwards the reply of a busy recipient after the turn that read the message', async () => {
    const { manager, workers } = office(['Ivo', 'Dee']);
    const [ivo, dee] = workers;
    await ivo!.runner.start();
    await dee!.runner.start();
    dee!.runner.send({ kind: 'text_delta', text: 'Working on the ticket.' });
    await manager.officeTools(ivo!.id)!.callTool('message_worker', { worker_id: 'Dee', message: 'Which port?' });
    dee!.runner.send({ kind: 'turn_end', text: 'end_turn' });
    await new Promise((r) => setImmediate(r));
    assert.equal(ivo!.runner.prompts.length, 0);
    assert.equal(dee!.runner.prompts.length, 1);

    dee!.runner.send({ kind: 'text_delta', text: 'Port 4318.' });
    dee!.runner.send({ kind: 'turn_end', text: 'end_turn' });
    await new Promise((r) => setImmediate(r));
    assert.equal(ivo!.runner.prompts.length, 1);
    assert.match(ivo!.runner.prompts[0]!, /Port 4318\./);
  });

  it('still rate-limits a worker messaging other workers', async () => {
    const { manager, workers } = office(['Ada', 'Bo']);
    const [ada, bo] = workers;
    await bo!.runner.start();
    const send = () => manager.officeTools(ada!.id)!.callTool('message_worker', { worker_id: bo!.id, message: 'ping' });

    for (let i = 0; i < INTER_WORKER_LIMITS.rateLimit; i++) assert.equal((await send()).isError, undefined);
    const limited = await send();
    assert.equal(limited.isError, true);
    assert.match((limited.content[0] as { text: string }).text, /Rate limit/);
  });

  it('treats an @Name typed into a message as a mention of that office worker', async () => {
    const { manager, workers, said } = office(['Ada', 'Eve', 'Evelyn']);
    const [ada, eve] = workers;
    await ada!.runner.start();
    await eve!.runner.start();
    await manager.sendMessage(ada!.id, 'Send your findings to @eve, please');

    assert.match(ada!.runner.prompts[0]!, /@Eve is a worker in this office \(ID a-eve\)[\s\S]*message_worker/);
    assert.doesNotMatch(ada!.runner.prompts[0]!, /Evelyn/);
    assert.ok(said().includes('Send your findings to @eve, please'));
    assert.ok(!said().some((t) => t.includes('Office note')));
    assert.doesNotMatch(ada!.runner.prompts[0]!, /message them once/);
  });

  it('queues a message for a busy worker instead of interrupting', async () => {
    const { manager, workers } = office(['Ada']);
    const [ada] = workers;
    await ada!.runner.start();
    ada!.runner['_busy'] = true;
    await manager.officeTools(PAM_ID)!.callTool('message_worker', { worker_id: ada!.id, message: 'later' });
    assert.equal(ada!.runner.prompts.length, 0);
    assert.equal(ada!.view().queuedMessages, 1);
  });

  it('allows only her private hire tool without raising a hand', () => {
    const { manager } = office();
    const live = manager['live'].get(PAM_ID)!;
    const runner = new FakeRunner({ worktreePath: live.record.worktreePath });
    live.runner = runner;
    manager['wire'](live);

    const hire = makePermissionRequest({ title: 'mcp__office__hire_worker' });
    runner.send({ kind: 'permission_request', request: hire });
    assert.deepEqual(runner.answers, [{ requestId: hire.id, allow: true }]);
    assert.equal(manager.listAgents().find((a) => a.id === PAM_ID)?.pendingPermission, null);

    const other = makePermissionRequest({ title: 'mcp__jira__create_issue' });
    runner.send({ kind: 'permission_request', request: other });
    assert.equal(manager.listAgents().find((a) => a.id === PAM_ID)?.pendingPermission?.id, other.id);
  });

  it('looks up and opens what the app can do without raising a hand', () => {
    const { manager, shown } = office();
    const live = manager['live'].get(PAM_ID)!;
    const runner = new FakeRunner({ worktreePath: live.record.worktreePath });
    live.runner = runner;
    manager['wire'](live);

    const find = makePermissionRequest({ title: 'mcp__office__find_capability' });
    const open = makePermissionRequest({ title: 'mcp__office__open_screen' });
    runner.send({ kind: 'permission_request', request: find });
    runner.send({ kind: 'permission_request', request: open });
    assert.deepEqual(runner.answers, [{ requestId: find.id, allow: true }, { requestId: open.id, allow: true }]);
    assert.deepEqual(shown.filter(Boolean), []);
  });

  it('allows her office tools under every runner’s title for them', () => {
    const { manager } = office();
    const live = manager['live'].get(PAM_ID)!;
    const runner = new FakeRunner({ worktreePath: live.record.worktreePath });
    live.runner = runner;
    manager['wire'](live);

    for (const tool of ['hire_worker', 'list_workers', 'message_worker', 'find_capability', 'open_screen', 'submit_feedback']) {
      for (const title of [`mcp__office__${tool}`, `office-${tool}: ${tool}`, `office-${tool}`, `mcp.office.${tool}`]) {
        const request = makePermissionRequest({ title });
        runner.send({ kind: 'permission_request', request });
        assert.deepEqual(runner.answers.at(-1), { requestId: request.id, allow: true }, title);
      }
    }
    assert.equal(manager.listAgents().find((a) => a.id === PAM_ID)?.pendingPermission, null);
  });

  /** Pam idle on Claude Code mid-chat, whose next runner is a fake. */
  function pamAtReception() {
    const o = office();
    const live = o.manager['live'].get(PAM_ID)!;
    live.record.runnerMode = 'claude';
    live.record.chatId = 'claude-chat';
    const next = new FakeRunner({ worktreePath: live.record.worktreePath });
    o.manager['makeRunner'] = () => next;
    const asked: RunnerMode[] = [];
    o.manager['askHandoff'] = async (_record: Agent, mode: RunnerMode) => {
      asked.push(mode);
      return 'Ada is on the login bug.';
    };
    // The view reports the fake runner's mode, so read what is saved.
    const pam = () => o.manager['repos'].getAgent(PAM_ID)!;
    return { ...o, live, next, asked, pam, cfg: o.manager['cfg'] };
  }

  it('switches to another agent in a new chat, with a handoff, like a worker', async () => {
    const { manager, pam, asked } = pamAtReception();
    const before = pam().conversationId;
    await manager.switchRunner(PAM_ID, 'codex');
    assert.equal(pam().runnerMode, 'codex');
    assert.notEqual(pam().conversationId, before);
    assert.deepEqual(asked, ['claude']);
    assert.match(manager['repos'].listMessages(pam().conversationId)[0]!.text, /^Handoff from Claude Code:\n\nAda is on the login bug\./);
  });

  it('tells a chat begun before the feedback offer about it once, and a new chat only in its brief', async () => {
    const { manager, live, next } = pamAtReception();
    await manager.sendMessage(PAM_ID, 'Can the office have a dark mode?');
    assert.match(next.prompts[0]!, /^\[Office note: your instructions gained this since your chat began:\nWhen the app can't do what the user asked[\s\S]*submit_feedback[\s\S]*\]\n\nCan the office have a dark mode\?$/);
    assert.equal(manager['takePamNote'](live), '');

    // A new chat has it in the brief it starts with.
    live.record.chatId = null;
    live.record.conversationId += 1;
    assert.equal(manager['takePamNote'](live), '');
    live.record.chatId = 'claude-chat-2';
    assert.equal(manager['takePamNote'](live), '');
    assert.match(PAM_BRIEF, /Never invent a setting, screen or menu\.\nWhen the app can't do what the user asked/);
    // Never a worker's.
    assert.equal(manager['takePamNote'](manager['live'].get('a-ada')!), '');
  });

  it('refuses a switch mid-turn with the message a worker gets', async () => {
    const { manager, live, pam } = pamAtReception();
    live.record.status = 'working';
    await assert.rejects(() => manager.switchRunner(PAM_ID, 'codex'), { message: 'Pam is busy. Stop the turn first, then switch runners.' });
    manager['live'].get('a-ada')!.record.status = 'working';
    await assert.rejects(() => manager.switchRunner('a-ada', 'codex'), { message: 'Ada is busy. Stop the turn first, then switch runners.' });
    assert.equal(pam().runnerMode, 'claude');
  });

  it('keeps her agent when the office default changes', async () => {
    const { manager, pam, cfg } = pamAtReception();
    cfg.agents.runnerMode = 'codex';
    await manager.moveOffRunner();
    await manager.newConversation(PAM_ID);
    assert.equal(pam().runnerMode, 'claude');

    const reopened = new AgentManager(cfg, manager['repos'], {} as WorkSources, new EventBus(), { onAnswer() {} } as unknown as Game);
    reopened.restoreFromDb();
    assert.equal(reopened['live'].get(PAM_ID)?.record.runnerMode, 'claude');
  });

  it('moves to the default when her agent is turned off', async () => {
    const { manager, pam, cfg } = pamAtReception();
    cfg.agents.enabledRunners = ['codex'];
    cfg.agents.runnerMode = 'codex';
    await manager.moveOffRunner();
    assert.equal(pam().runnerMode, 'codex');
  });

  it('finishes her turn first, and moves before the next message', async () => {
    const { manager, live, next, pam, cfg } = pamAtReception();
    live.record.status = 'working';
    cfg.agents.enabledRunners = ['codex'];
    cfg.agents.runnerMode = 'codex';
    await manager.moveOffRunner();
    assert.equal(pam().runnerMode, 'claude');

    live.record.status = 'idle';
    await manager.sendMessage(PAM_ID, 'Who is on the login bug?');
    assert.equal(pam().runnerMode, 'codex');
    // The new agent is briefed first, and the message is in its new chat.
    assert.match(next.prompts[0]!, /^You are Pam/);
    assert.ok(manager['repos'].listMessages(pam().conversationId).some((m) => m.text === 'Who is on the login bug?'));
  });

  it('keeps find_capability, open_screen and submit_feedback to herself', async () => {
    const { manager, id } = office(['Ada']);
    const names = (await manager.officeTools(id)!.listTools()).map((t) => t.name);
    assert.ok(!names.includes('find_capability') && !names.includes('open_screen') && !names.includes('submit_feedback'));
    assert.equal((await manager.officeTools(id)!.callTool('find_capability', { query: 'voice' })).isError, true);
    assert.equal((await manager.officeTools(id)!.callTool('open_screen', { id: 'voice' })).isError, true);
    assert.equal((await manager.officeTools(id)!.callTool('submit_feedback', { kind: 'bug', title: 'x', problem: 'y', wanted: 'z' })).isError, true);
    assert.equal(manager['repos'].listMessages(manager['live'].get(id)!.record.conversationId).some((m) => m.feedback), false);
  });

  it('offers to submit feedback when the app cannot help', async () => {
    assert.match(PAM_BRIEF, /ask "Want me to submit this as feedback\?" and end the reply with a SUGGESTIONS: line and the bullets - Yes and - No/);
    assert.match(PAM_BRIEF, /public repo, so write it in general words: never a repo name, ticket key, worker name, file path or code/);
    const { manager } = office();
    const text = (r: { content: unknown[] }) => (r.content[0] as { text: string }).text;
    assert.match(text(await manager.officeTools(PAM_ID)!.callTool('find_capability', { query: 'bake a cake' })), /ask whether to submit it as feedback/);
  });

  it('drafts feedback as a card in her chat, with the version, agent and macOS', async () => {
    const { manager } = office();
    const tools = manager.officeTools(PAM_ID)!;
    const text = (r: { content: unknown[]; isError?: boolean }) => (r.content[0] as { text: string }).text;
    const pam = manager['live'].get(PAM_ID)!;
    pam.record.runnerMode = 'codex';
    const cards = () => manager['repos'].listMessages(pam.record.conversationId).filter((m) => m.feedback);

    for (const [args, why] of [
      [{ kind: 'idea', title: 'Dark mode', problem: 'Too bright.', wanted: 'A dark look.' }, /bug or a feature/],
      [{ kind: 'feature', title: ' ', problem: 'Too bright.', wanted: 'A dark look.' }, /title/],
      [{ kind: 'feature', title: 'x'.repeat(121), problem: 'Too bright.', wanted: 'A dark look.' }, /title is too long/],
      [{ kind: 'feature', title: 'Dark mode', wanted: 'A dark look.' }, /what problem it solves/],
      [{ kind: 'bug', title: 'Crash', problem: 'It crashed.', wanted: ' ' }, /what the user expected/],
      [{ kind: 'feature', title: 'Dark mode', problem: 'Too bright.', wanted: 'x'.repeat(1501) }, /under 1500 characters each/],
    ] as const) {
      const refused = await tools.callTool('submit_feedback', args);
      assert.equal(refused.isError, true);
      assert.match(text(refused), why);
    }
    assert.equal(cards().length, 0);

    const before = process.env.AGENT_OFFICE_APP_VERSION;
    process.env.AGENT_OFFICE_APP_VERSION = '0.16.1';
    try {
      const drafted = await tools.callTool('submit_feedback', { kind: 'feature', title: ' Dark mode ', problem: 'Too bright at night.', wanted: 'A dark look.' });
      assert.equal(drafted.isError, undefined);
      assert.match(text(drafted), /Open on GitHub button/);
    } finally {
      if (before === undefined) delete process.env.AGENT_OFFICE_APP_VERSION;
      else process.env.AGENT_OFFICE_APP_VERSION = before;
    }
    const [card] = cards();
    assert.deepEqual(card!.feedback, { kind: 'feature', title: 'Dark mode', problem: 'Too bright at night.', wanted: 'A dark look.', version: '0.16.1', runner: 'Codex', macos: osVersion() });
    assert.equal(card!.role, 'agent');
    assert.match(card!.text, /^Feedback draft: Dark mode/);
  });

  it('lets a worker start its own app in the Preview tab, but not Pam', async () => {
    const { manager, id } = office(['Ada']);
    const started: unknown[] = [];
    let state: PreviewState = { status: 'running', url: 'http://localhost:5173/', command: 'npm run start:mock (in apps/web)', error: null };
    manager.previewApps = () => ({ apps: [{ folder: '', scripts: ['dev'] }, { folder: 'apps/web', scripts: ['dev', 'start:mock'] }], chosen: { folder: '', script: 'dev' }, ports: {}, defaultPort: null });
    manager.previewStart = async (agentId, choice) => {
      started.push({ agentId, choice });
      return state;
    };
    const tools = manager.officeTools(id)!;
    assert.ok((await tools.listTools()).some((t) => t.name === 'preview_start'));

    const ran = await tools.callTool('preview_start', { folder: 'apps/web', script: 'start:mock' });
    assert.notEqual(ran.isError, true);
    assert.match((ran.content[0] as { text: string }).text, /running at http:\/\/localhost:5173\/[\s\S]*- \.: dev\n- apps\/web: dev, start:mock/);
    assert.deepEqual(started, [{ agentId: id, choice: { folder: 'apps/web', script: 'start:mock' } }]);

    state = { status: 'error', url: null, command: 'npm run dev', error: 'npm run dev stopped (exit 1).' };
    const failed = await tools.callTool('preview_start', {});
    assert.equal(failed.isError, true);
    assert.match((failed.content[0] as { text: string }).text, /^npm run dev stopped \(exit 1\)\.[\s\S]*apps\/web: dev, start:mock/);
    assert.deepEqual(started[1], { agentId: id, choice: {} });

    state = { status: 'running', url: 'http://localhost:4200/', command: 'started outside the office', error: null, outside: true };
    const outside = (await tools.callTool('preview_start', {})).content[0] as { text: string };
    assert.match(outside.text, /^Your app is running at http:\/\/localhost:4200\/ \(started outside the office\), in the Preview tab in your chat\. Stop leaves it running\./);
    state = { status: 'running', url: 'http://localhost:51234/', command: 'npm run dev', error: null, note: 'Port 4200 is in use by node in /work/other, so the app runs on 51234 instead.' };
    const moved = (await tools.callTool('preview_start', {})).content[0] as { text: string };
    assert.match(moved.text, /in your chat\.\n\nPort 4200 is in use by node in \/work\/other, so the app runs on 51234 instead\./);

    assert.equal((await manager.officeTools(PAM_ID)!.callTool('preview_start', {})).isError, true);
    assert.equal(started.length, 4);
  });

  it('finds a capability and opens its screen in the office', async () => {
    const { manager } = office();
    const opened: string[] = [];
    manager['bus'].subscribe((e) => {
      if (e.type === 'ui.open') opened.push(e.target);
    });
    const tools = manager.officeTools(PAM_ID)!;
    const text = (r: { content: unknown[] }) => (r.content[0] as { text: string }).text;

    const found = await tools.callTool('find_capability', { query: 'where do I connect Linear?' });
    assert.match(text(found), /^- ticket-source: Tickets from \(Settings → Connectors\)/);
    assert.match(text(await tools.callTool('find_capability', { query: 'bake a cake' })), /Nothing in the app matches/);

    const shownScreen = await tools.callTool('open_screen', { id: 'ticket-source' });
    assert.equal(shownScreen.isError, undefined);
    assert.match(text(shownScreen), /office:\/\/settings\/ticket-source/);
    assert.deepEqual(opened, ['ticket-source']);

    const unknown = await tools.callTool('open_screen', { id: 'turbo-mode' });
    assert.equal(unknown.isError, true);
    const noScreen = await tools.callTool('open_screen', { id: 'spaces' });
    assert.equal(noScreen.isError, true);
    assert.match(text(noScreen), /Spaces has no screen of its own/);
    assert.deepEqual(opened, ['ticket-source']);
  });

  it('says what is new, from recent releases or after a version', async () => {
    const tools = office().manager.officeTools(PAM_ID)!;
    const text = (r: { content: unknown[] }) => (r.content[0] as { text: string }).text;
    const recent = text(await tools.callTool('what_is_new', {}));
    assert.match(recent, /^- 0\.24\.0, missions: Missions/);
    assert.match(recent, /0\.23\.0, skills-import-github: Import skills from GitHub/);
    assert.match(recent, /0\.22\.0, classic-style-menu: Classic look/);
    const after = text(await tools.callTool('what_is_new', { since: '0.12.0' }));
    assert.match(after, /0\.13\.0, preview-session/);
    assert.doesNotMatch(after, /0\.12\.0/);
    assert.match(text(await tools.callTool('what_is_new', { since: '99.0.0' })), /Nothing on the list arrived after 99\.0\.0/);
    assert.equal((await tools.callTool('what_is_new', { since: 'last week' })).isError, true);
  });

  describe('spaces', () => {
    /** Pam's space tools, with what each answered and the events the office sent. */
    function spaces() {
      const o = office();
      const events: ServerEvent[] = [];
      o.manager['bus'].subscribe((e) => events.push(e));
      const tools = o.manager.officeTools(PAM_ID)!;
      const call = async (name: string, args: Record<string, unknown> = {}) => {
        const r = await tools.callTool(name, args);
        return { error: r.isError === true, text: (r.content[0] as { text: string }).text };
      };
      const names = () => o.manager.listSpaces().map((sp) => sp.name);
      return { ...o, events, call, names };
    }

    it('creates and renames spaces, refusing a bad or taken name', async () => {
      const { call, names, events } = spaces();
      assert.match((await call('create_space', { name: '   ' })).text, /Name the space in 1 to \d+ characters/);
      assert.match((await call('create_space', { name: 'default' })).text, /There is already a space called Default/);
      const made = await call('create_space', { name: 'Clients' });
      assert.equal(made.error, false, made.text);
      assert.deepEqual(names(), ['Default', 'Clients']);
      assert.ok(events.some((e) => e.type === 'spaces.updated'));

      assert.match((await call('rename_space', { space: 'Nowhere', name: 'X' })).text, /No space is called "Nowhere"/);
      assert.match((await call('rename_space', { space: 'clients', name: 'Default' })).text, /There is already a space called Default/);
      assert.equal((await call('rename_space', { space: 'clients', name: 'Side projects' })).error, false);
      assert.deepEqual(names(), ['Default', 'Side projects']);
    });

    it('refuses a tenth space', async () => {
      const { call, names } = spaces();
      for (let i = 2; i <= MAX_SPACES; i++) assert.equal((await call('create_space', { name: `Space ${i}` })).error, false);
      const tenth = await call('create_space', { name: 'One more' });
      assert.equal(tenth.error, true);
      assert.match(tenth.text, new RegExp(`at most ${MAX_SPACES} spaces`));
      assert.equal(names().length, MAX_SPACES);
    });

    it('deletes an empty space only once the user presses Approve, never the first or one with workers', async () => {
      const { call, names, manager } = spaces();
      await call('create_space', { name: 'Clients' });
      await call('create_space', { name: 'Empty' });
      const card = () => manager['live'].get(PAM_ID)!.pending[0];

      assert.match((await call('delete_space', { space: 'Default' })).text, /where everyone starts, so it stays/);
      manager['live'].get('a-ada')!.record.spaceId = manager.listSpaces()[1]!.id;
      assert.match((await call('delete_space', { space: 'Clients' })).text, /Move or fire everyone in Clients first/);
      // Refused before the user is asked.
      assert.equal(card(), undefined);

      const deleting = async (allow: boolean) => {
        const pending = call('delete_space', { space: 'Empty', confirmed: true });
        for (let i = 0; i < 50 && !card(); i++) await new Promise((r) => setImmediate(r));
        assert.equal(card()?.title, 'Delete the space Empty');
        await manager.answerPermission(PAM_ID, card()!.id, allow);
        return pending;
      };
      const denied = await deleting(false);
      assert.equal(denied.error, true);
      assert.match(denied.text, /The user pressed Deny, so Empty was not deleted/);
      assert.deepEqual(names(), ['Default', 'Clients', 'Empty']);

      assert.equal((await deleting(true)).error, false);
      assert.deepEqual(names(), ['Default', 'Clients']);
    });

    it('lists spaces and switches the office to one', async () => {
      const { call, manager, events } = spaces();
      await call('create_space', { name: 'Clients' });
      const clients = manager.listSpaces()[1]!;
      assert.match((await call('list_spaces')).text, /- Default \(main\): 1 workers, on screen\n- Clients \([^)]+\): 0 workers$/);

      assert.equal((await call('switch_space', { space: 'Clients' })).error, false);
      assert.equal(manager.viewedSpace().id, clients.id);
      assert.deepEqual(events.filter((e) => e.type === 'ui.space'), [{ type: 'ui.space', spaceId: clients.id, seq: events.find((e) => e.type === 'ui.space')!.seq }]);
      assert.match((await call('list_spaces')).text, /Clients \([^)]+\): 0 workers, on screen/);
      assert.equal((await call('switch_space', { space: 'Gone' })).error, true);
    });

    it('keeps the space and setting tools to Pam', async () => {
      const { manager } = spaces();
      const names = (await manager.officeTools('a-ada')!.listTools()).map((t) => t.name);
      for (const tool of ['list_spaces', 'create_space', 'delete_space', 'switch_space', 'get_setting', 'set_setting', 'what_is_new']) {
        assert.ok(!names.includes(tool), tool);
        assert.equal((await manager.officeTools('a-ada')!.callTool(tool, { name: 'X', space: 'Default', id: 'pr-footer', value: 'false' })).isError, true, tool);
      }
      assert.deepEqual(manager.listSpaces().map((sp) => sp.name), ['Default']);
    });
  });
});

describe('office tools a runner asks to use', () => {
  it('reads the tool from each runner’s title', () => {
    assert.equal(officeToolName('mcp__office__hire_worker'), 'hire_worker');
    assert.equal(officeToolName('office-hire_worker: hire_worker'), 'hire_worker');
    assert.equal(officeToolName('office-hire_worker'), 'hire_worker');
    assert.equal(officeToolName('mcp.office.hire_worker'), 'hire_worker');
  });

  it('reads nothing from another server or a look-alike', () => {
    for (const title of [
      'mcp__office__hire_worker; rm -rf /',
      'mcp__jira__hire_worker',
      'mcp.jira.hire_worker',
      'office-hire_worker: list_workers',
      'office-hire_worker: hire_worker && rm',
      '`office-hire_worker`',
      'xmcp__office__hire_worker',
    ]) {
      assert.equal(officeToolName(title), null, title);
    }
    assert.notEqual(officeToolName('office-hire_workerx'), 'hire_worker');
  });

  it('lets a worker message the office under every runner’s title, but not hire', () => {
    const { runner, view } = office(['Ada']);
    for (const title of ['mcp__office__tell_pam', 'office-message_worker: message_worker', 'mcp.office.list_workers']) {
      const request = makePermissionRequest({ title });
      runner.send({ kind: 'permission_request', request });
      assert.deepEqual(runner.answers.at(-1), { requestId: request.id, allow: true }, title);
    }
    const hire = makePermissionRequest({ title: 'mcp.office.hire_worker' });
    runner.send({ kind: 'permission_request', request: hire });
    assert.equal(view().pendingPermission?.id, hire.id);
  });
});

/** Turns Review before the PR off for one repo, as its row in Settings → Repos does. */
function reviewOff(manager: AgentManager, repoPath: string): void {
  const cfg = manager['cfg'];
  cfg.repos = { ...cfg.repos, automation: { ...cfg.repos.automation, [repoPath]: { review: false } } };
}

describe('review before the PR', () => {
  const tick = () => new Promise((resolve) => setImmediate(resolve));

  /** Ada on a branch of her own, where hiring a reviewer is only counted. */
  function onBranch() {
    const o = office(['Ada']);
    const live = o.manager['live'].get(o.id)!;
    live.record.branch = 'ask-1-export';
    live.record.repoPath = '/tmp/agent-office-test';
    const hired: string[] = [];
    o.manager.hireReviewer = async (workerId: string) => {
      hired.push(workerId);
      return null;
    };
    const reply = (text: string) => {
      o.runner.send({ kind: 'text_delta', text });
      o.runner.send({ kind: 'turn_end', text: 'end_turn' });
    };
    return { ...o, live, hired, reply };
  }

  it('reviews the work when the worker says it is ready, before any PR', async () => {
    const { id, hired, reply, view } = onBranch();
    reply('All done and committed.\nREADY_FOR_REVIEW: abc1234');
    await tick();
    assert.deepEqual(hired, [id]);
    assert.equal(view().prUrl, null);
  });

  it('reviews the work when the worker says so in a turn Claude Code woke it for, as a background command finishing does', async () => {
    const { manager, id, live, hired, view, said } = onBranch();
    const runner = new AcpRunner({ worktreePath: '/tmp/agent-office-test' }, claudeAgent({ worktreePath: '/tmp/agent-office-test' }));
    runner['sessionId'] = 'root';
    runner['_started'] = true;
    live.runner = runner;
    manager['wire'](live);
    live.record.status = 'idle';
    const update = (u: Record<string, unknown>) => runner['handleNotification']('session/update', { sessionId: 'root', update: u });

    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'All 26 tests pass, so it is committed.\n\nREADY_FOR_REVIEW: abc1234' } });
    assert.equal(view().status, 'working');
    update({ sessionUpdate: 'usage_update', used: 1000, size: 200_000, _meta: { '_claude/origin': { kind: 'task-notification' } } });
    await tick();

    assert.deepEqual(hired, [id]);
    assert.ok(said().includes('All 26 tests pass, so it is committed.\n\nREADY_FOR_REVIEW: abc1234'));
  });

  it('reviews nothing on a turn without the ready line', async () => {
    const { hired, reply } = onBranch();
    reply('Still working on the export.');
    await tick();
    assert.deepEqual(hired, []);
  });

  it('keeps today’s flow with the switch off for the worker’s repo', async () => {
    const { manager, hired, reply, view } = onBranch();
    reviewOff(manager, '/tmp/agent-office-test');
    reply('All done and committed.\nREADY_FOR_REVIEW: abc1234');
    await tick();
    assert.deepEqual(hired, []);
    assert.equal(view().status, 'idle');
  });

  it('goes by each worker’s own repo: on for one, off for another', async () => {
    const { manager, id, live, hired, reply } = onBranch();
    reviewOff(manager, '/tmp/agent-office-other');
    reply('READY_FOR_REVIEW: abc1234');
    await tick();
    assert.deepEqual(hired, [id]);

    hired.length = 0;
    live.record.repoPath = '/tmp/agent-office-other';
    live.record.reviewerId = null;
    reply('READY_FOR_REVIEW: def5678');
    await tick();
    assert.deepEqual(hired, []);
  });

  it('still reviews on request in a repo with the switch off', async () => {
    const { manager, id, hired } = onBranch();
    reviewOff(manager, '/tmp/agent-office-test');
    await manager.requestReview(id);
    assert.deepEqual(hired, [id]);
  });

  it('hires no reviewer when a PR opens, however risky the work', async () => {
    const { hired, reply } = onBranch();
    reply('Opened https://github.com/acme/app/pull/9');
    await tick();
    assert.deepEqual(hired, []);
  });

  /** Ada's finished work, with no PR yet, under review by Rex. */
  async function underReview() {
    const o = office(['Ada', 'Rex']);
    const [ada, rex] = o.workers;
    const adaLive = o.manager['live'].get(ada!.id)!;
    o.manager['live'].get(rex!.id)!.record.reviewingId = ada!.id;
    adaLive.record.reviewerId = rex!.id;
    adaLive.record.branch = 'ask-1-export';
    adaLive.record.repoPath = '/tmp/agent-office-test';
    adaLive.reviewSha = 'abc1234def';
    o.manager['worktreeHead'] = async () => 'abc1234def';
    await ada!.runner.start();
    await rex!.runner.start();
    return { ...o, ada: ada!, rex: rex!, adaLive };
  }

  it('tells the worker to open its PR once the review passes', async () => {
    const { manager, ada, rex } = await underReview();
    await manager.dismissReviewer(rex.id, 'approved');
    await tick();
    await tick();
    assert.equal(ada.view().approvedSha, 'abc1234def');
    assert.equal(ada.runner.prompts.length, 1);
    assert.match(ada.runner.prompts[0]!, /The review passed for abc1234\. Push your branch and open the PR now/);
  });

  it('reviews again instead of opening the PR when the worker committed during its review', async () => {
    const { manager, ada, rex } = await underReview();
    manager['worktreeHead'] = async () => 'def5678abc';
    const hired: string[] = [];
    manager.hireReviewer = async (workerId: string) => {
      hired.push(workerId);
      return null;
    };
    await manager.dismissReviewer(rex.id, 'approved');
    await tick();
    await tick();
    assert.equal(ada.view().approvedSha ?? null, null);
    assert.deepEqual(hired, [ada.id]);
    assert.equal(ada.runner.prompts.length, 0);
  });

  it('does not take an older approval for the commit just reviewed', async () => {
    const { manager, ada, rex, adaLive } = await underReview();
    adaLive.record.approvedSha = 'old0000000';
    manager['worktreeHead'] = async () => 'def5678abc';
    const hired: string[] = [];
    manager.hireReviewer = async (workerId: string) => {
      hired.push(workerId);
      return null;
    };
    await manager.dismissReviewer(rex.id, 'approved');
    await tick();
    await tick();
    assert.equal(ada.view().approvedSha, 'old0000000');
    assert.deepEqual(hired, [ada.id]);
    assert.equal(ada.runner.prompts.length, 0);
  });

  it('leaves a Slack job’s PR to the job, which knows whether its thread asked for one', async () => {
    const { manager, ada, rex, adaLive } = await underReview();
    adaLive.record.autoStart = true;
    const jobs: string[] = [];
    manager.onJob = (event) => void jobs.push(event.kind);
    await manager.dismissReviewer(rex.id, 'approved');
    await tick();
    await tick();
    assert.deepEqual(jobs, ['finished']);
    assert.equal(ada.runner.prompts.length, 0);
  });

  it('closes a leaving reviewer’s chat at once, and names them to a message sent while their session closes (#864)', async () => {
    const { manager, rex } = await underReview();
    let releaseDispose!: () => void;
    rex.runner.dispose = () => new Promise<void>((resolve) => { releaseDispose = resolve; });
    const removed: string[] = [];
    manager['bus'].subscribe((e) => {
      if (e.type === 'agent.removed') removed.push(e.agentId);
    });
    const leaving = manager.dismissReviewer(rex.id, 'approved');
    assert.deepEqual(removed, [rex.id], 'the panel hears Rex has gone before his session has closed');
    await assert.rejects(
      manager.sendMessage(rex.id, 'one more thing'),
      (err: unknown) => err instanceof HireError && err.reason === 'not_found' && err.message === 'Rex has left the office.',
    );
    releaseDispose();
    await leaving;
  });

  it('tells a Slack job nothing while a fixes turn ends with its re-check still to come, whatever it approved before', async () => {
    const { manager, ada, adaLive } = await underReview();
    adaLive.record.autoStart = true;
    adaLive.record.approvedSha = 'old0000000';
    const jobs: JobEvent[] = [];
    manager.onJob = (event) => void jobs.push(event);
    adaLive.record.status = 'fixing_findings';
    ada.runner.send({ kind: 'text_delta', text: 'Fixed the off-by-one.' });
    ada.runner.send({ kind: 'turn_end', text: 'end_turn' });
    await tick();
    await tick();
    assert.equal(ada.view().status, 'in_review');
    assert.deepEqual(jobs, []);
  });

  it('tells a Slack job an older approval does not cover the commit its worker stopped on', async () => {
    const { manager, ada, adaLive } = await underReview();
    adaLive.record.autoStart = true;
    adaLive.record.reviewerId = null;
    adaLive.record.approvedSha = 'old0000000';
    const jobs: JobEvent[] = [];
    manager.onJob = (event) => void jobs.push(event);
    ada.runner.send({ kind: 'text_delta', text: 'Done.' });
    ada.runner.send({ kind: 'turn_end', text: 'end_turn' });
    await tick();
    await tick();
    assert.deepEqual(jobs, [{ kind: 'finished', agentId: ada.id, approved: false }]);

    jobs.length = 0;
    adaLive.record.approvedSha = 'abc1234def';
    ada.runner.send({ kind: 'text_delta', text: 'Done.' });
    ada.runner.send({ kind: 'turn_end', text: 'end_turn' });
    await tick();
    await tick();
    assert.deepEqual(jobs, [{ kind: 'finished', agentId: ada.id, approved: true }]);
  });

  it('opens no PR when the reviewer wants the user’s call', async () => {
    const { manager, ada, rex } = await underReview();
    await manager.dismissReviewer(rex.id, 'needs_user');
    await tick();
    assert.equal(ada.view().status, 'needs_you');
    assert.equal(ada.runner.prompts.length, 0);
  });

  // ASK-284: a review that stops before the PR leaves the user Request review and Open the PR.
  const stuck = (manager: AgentManager, agent: Agent) => {
    const { canRequest, canOpenPr } = reviewActions(agent, manager.listAgents(), true);
    return { stopped: !!agent.reviewStopped, canRequest, canOpenPr };
  };

  it('offers Request review and Open the PR once the reviewer hands the work to the user', async () => {
    const { manager, ada, rex } = await underReview();
    await manager.dismissReviewer(rex.id, 'needs_user');
    assert.deepEqual(stuck(manager, ada.view()), { stopped: true, canRequest: true, canOpenPr: true });
    assert.equal(manager['repos'].getAgent(ada.id)?.reviewStopped, true);
  });

  it('offers them once the re-check rounds run out', async () => {
    const { manager, ada, adaLive } = await underReview();
    adaLive.record.status = 'fixing_findings';
    adaLive.record.reviewRounds = INTER_WORKER_LIMITS.maxReviewRounds;
    ada.runner.send({ kind: 'text_delta', text: 'Fixed it again.' });
    ada.runner.send({ kind: 'turn_end', text: 'end_turn' });
    await tick();
    await tick();
    assert.equal(ada.view().status, 'needs_you');
    assert.deepEqual(stuck(manager, ada.view()), { stopped: true, canRequest: true, canOpenPr: true });
  });

  it('offers them when the review could not start', async () => {
    const { manager, live, reply, view } = onBranch();
    manager.hireReviewer = async () => {
      throw new Error('No reviewer runner is signed in');
    };
    reply('All done and committed.\nREADY_FOR_REVIEW: abc1234');
    await tick();
    assert.equal(view().status, 'needs_you');
    assert.deepEqual(stuck(manager, view()), { stopped: true, canRequest: true, canOpenPr: true });
    assert.equal(live.record.reviewStopped, true);
  });

  it('offers neither for a worker that only asks the user something', async () => {
    const { manager, reply, view } = onBranch();
    reply('Should the export include archived rows?');
    await tick();
    assert.equal(view().status, 'needs_you');
    assert.deepEqual(stuck(manager, view()), { stopped: false, canRequest: false, canOpenPr: false });
  });

  it('offers neither when the work already has a PR', async () => {
    const { manager, ada, adaLive, rex } = await underReview();
    adaLive.record.prUrl = 'https://github.com/acme/app/pull/7';
    await manager.dismissReviewer(rex.id, 'needs_user');
    assert.deepEqual(stuck(manager, ada.view()), { stopped: false, canRequest: false, canOpenPr: false });
  });

  it('stops offering them once the worker opens its PR', async () => {
    const { manager, ada, rex } = await underReview();
    await manager.dismissReviewer(rex.id, 'needs_user');
    ada.runner.send({ kind: 'text_delta', text: 'Opened https://github.com/acme/app/pull/7' });
    ada.runner.send({ kind: 'turn_end', text: 'end_turn' });
    await tick();
    assert.equal(ada.view().reviewStopped, false);
    assert.equal(stuck(manager, ada.view()).canOpenPr, false);
    assert.equal(manager['repos'].getAgent(ada.id)?.reviewStopped, undefined);
  });

  it('Open the PR tells the worker what a passed review does', async () => {
    const { manager, ada, rex } = await underReview();
    await manager.dismissReviewer(rex.id, 'needs_user');
    await manager.openPr(ada.id);
    assert.equal(ada.runner.prompts.at(-1), `${OPEN_PR_NOW}\n\n${PUSH_RECALL}`);
  });

  for (const { found, search, note, read } of PUSH_SEARCHES) {
    it(`sends the lessons on pushing with a passed review, given ${found}`, async () => {
      const { manager, ada, rex } = await underReview();
      const noted = stubPushSearch(manager, search);
      await manager.dismissReviewer(rex.id, 'approved');
      await tick();
      await tick();
      assert.equal(ada.runner.prompts.at(-1), `The review passed for abc1234. ${OPEN_PR_NOW}${note}`);
      assert.deepEqual(noted, read);
    });

    it(`sends the lessons on pushing with Open the PR, given ${found}`, async () => {
      const { manager, ada, rex } = await underReview();
      await manager.dismissReviewer(rex.id, 'needs_user');
      const noted = stubPushSearch(manager, search);
      await manager.openPr(ada.id);
      assert.equal(ada.runner.prompts.at(-1), `${OPEN_PR_NOW}${note}`);
      assert.deepEqual(noted, read);
    });
  }

  it('Open the PR refuses a worker with a PR, with no branch, or not in the office', async () => {
    const { manager, ada, adaLive } = await underReview();
    adaLive.record.prUrl = 'https://github.com/acme/app/pull/7';
    await assert.rejects(() => manager.openPr(ada.id), /already has a PR/);
    adaLive.record.prUrl = null;
    adaLive.record.branch = null;
    await assert.rejects(() => manager.openPr(ada.id), /has no branch/);
    await assert.rejects(() => manager.openPr('a-nobody'), (err: unknown) => err instanceof HireError && err.reason === 'not_found');
    assert.equal(ada.runner.prompts.length, 0);
  });

  it('Open the PR refuses work whose review has not stopped: still in review, never stopped, or working', async () => {
    const { manager, ada, adaLive, rex } = await underReview();
    adaLive.record.reviewStopped = true;
    await assert.rejects(() => manager.openPr(ada.id), /opens its PR once its review passes/);
    await manager.dismissReviewer(rex.id, 'dismissed');
    adaLive.record.reviewStopped = false;
    await assert.rejects(() => manager.openPr(ada.id), /opens its PR once its review passes/);
    adaLive.record.reviewStopped = true;
    adaLive.record.status = 'working';
    await assert.rejects(() => manager.openPr(ada.id), /opens its PR once its review passes/);
    assert.equal(ada.runner.prompts.length, 0);
  });

  it('leaves publishing to automation when it holds the work', async () => {
    const { manager, ada, rex } = await underReview();
    const heard: string[] = [];
    manager.automation = { autoStarts: () => false, onTurnEnd: () => undefined, mayResume: () => true, onWorkerLeft: () => undefined, onReviewed: (_r, outcome) => (heard.push(outcome), true), jobHold: () => null, publishNow: async () => ({ prUrl: null }) };
    await manager.dismissReviewer(rex.id, 'approved');
    await tick();
    await tick();
    assert.deepEqual(heard, ['approved']);
    assert.equal(ada.runner.prompts.length, 0);
  });

  it('puts a worker whose automated job waits on the user at Needs you, saying why, and publishes through automation (ASK-300)', async () => {
    const { manager, ada, adaLive, rex } = await underReview();
    let hold: string | null = null;
    const published: string[] = [];
    manager.automation = {
      autoStarts: () => false, onTurnEnd: () => undefined, mayResume: () => true, onWorkerLeft: () => undefined, onReviewed: () => true,
      jobHold: () => hold,
      publishNow: async (id) => (published.push(id), { prUrl: null }),
    };
    hold = 'Finished with a commit but never handed the work over.';
    manager.jobNeedsYou(ada.id);
    assert.notEqual(ada.view().status, 'needs_you', 'not while its review is on');
    await manager.dismissReviewer(rex.id, 'dismissed');
    manager.jobNeedsYou(ada.id);
    assert.equal(ada.view().status, 'needs_you');
    assert.equal(ada.view().jobHold, hold);

    adaLive.record.status = 'working';
    manager.jobNeedsYou(ada.id);
    assert.equal(ada.view().status, 'working', 'a turn in flight decides for itself');

    assert.deepEqual(await manager.publishPr(ada.id), { prUrl: null });
    assert.deepEqual(published, [ada.id]);
    await assert.rejects(() => manager.publishPr('a-nobody'), (err: unknown) => err instanceof HireError && err.reason === 'not_found');
    adaLive.record.prUrl = 'https://github.com/acme/app/pull/7';
    await assert.rejects(() => manager.publishPr(ada.id), /already has a PR/);
    adaLive.record.prUrl = null;
    manager.automation = null;
    await assert.rejects(() => manager.publishPr(ada.id), /not on automated work/);
    assert.deepEqual(published, [ada.id]);
  });

  it('only approves, without a prompt, with the switch off', async () => {
    const { manager, ada, rex } = await underReview();
    reviewOff(manager, ada.view().repoPath!);
    await manager.dismissReviewer(rex.id, 'approved');
    await tick();
    await tick();
    assert.equal(ada.runner.prompts.length, 0);
    assert.equal(ada.view().status, 'idle');
  });
});

describe('a standing review', () => {
  const tick = () => new Promise((resolve) => setImmediate(resolve));

  /** Ada's work under review by Rex, both started and idle. */
  async function reviewed() {
    const o = office(['Ada', 'Rex']);
    const [ada, rex] = o.workers;
    const adaLive = o.manager['live'].get(ada!.id)!;
    const rexLive = o.manager['live'].get(rex!.id)!;
    adaLive.record.reviewerId = rex!.id;
    rexLive.record.reviewingId = ada!.id;
    await ada!.runner.start();
    await rex!.runner.start();
    const send = (args: Record<string, unknown>) =>
      o.manager.officeTools(rex!.id)!.callTool('send_findings', { requirements: [covered], ...args });
    return { ...o, ada: ada!, rex: rex!, rexLive, send };
  }

  const finding = { file: 'src/a.ts', severity: 'error', message: 'Off by one' };
  const covered = { requirement: 'Export to CSV', status: 'met', evidence: 'src/export.test.ts' };
  const gap = { requirement: 'Show a progress bar', status: 'missing', evidence: 'Nothing renders progress' };

  it('briefs the reviewer with the ticket body as its requirements', async () => {
    const { manager, ada } = await reviewed();
    manager['liveTicket'] = async () => ({ ticket: {} as never, body: '## Acceptance criteria\n- [ ] Export to CSV', pullRequestUrls: [] });
    const brief = await manager['buildReviewerBrief'](ada.view());
    assert.match(brief, /## Requirements\n\n## Acceptance criteria\n- \[ \] Export to CSV/);
    assert.match(brief, /Anything not fully met means `changes_requested`/);
  });

  // Issue #512: repo standards, scope creep and a concrete case per finding.
  it('asks the reviewer for standards, scope and a concrete case per finding', async () => {
    const { manager, ada } = await reviewed();
    manager['liveTicket'] = async () => null;
    assert.ok((await manager['buildReviewerBrief'](ada.view())).includes(REVIEWER_TASK));
    for (const style of ['technical', 'plain'] as const) {
      manager['cfg'].messageStyle = style;
      assert.ok((await manager['buildReviewerBrief'](ada.view())).includes(MESSAGE_LINKS));
    }
    assert.match(REVIEWER_TASK, /`AGENTS\.md`, `CLAUDE\.md`, `CONTRIBUTING\.md`/);
    assert.match(REVIEWER_TASK, /citing the file and the rule/);
    assert.match(REVIEWER_TASK, /no requirement asks for, as a `warning` finding/);
    assert.match(REVIEWER_TASK, /read its callers outside the diff/);
    assert.match(REVIEWER_TASK, /Every `error` or `warning` message names a concrete case/);
    assert.match(REVIEWER_TASK, /`Standards:` or `Scope:`/);
    assert.match(REVIEWER_TASK, /Security \(issue #654\): secrets.*new network calls.*SQL and migrations.*privacy.*`Security:`/);
  });

  it('falls back to the summary when the ticket cannot be read', async () => {
    const { manager, ada } = await reviewed();
    manager['liveTicket'] = async () => null;
    assert.match(await manager['buildReviewerBrief'](ada.view()), /## Requirements\n\ntest\n/);
  });

  it('briefs the reviewer with what the user asked for on an Ask', async () => {
    const { manager, ada } = await reviewed();
    manager['live'].get(ada.id)!.record.kind = 'ask';
    manager['say'](ada.id, 'you', 'Add a dark mode toggle');
    assert.match(await manager['buildReviewerBrief'](ada.view()), /## Requirements\n\nAdd a dark mode toggle\n/);
  });

  it('wants a requirements checklist with every decision', async () => {
    const { ada, send } = await reviewed();
    const sent = await send({ outcome: 'approved', requirements: [] });
    assert.equal(sent.isError, true);
    assert.match((sent.content[0] as { text: string }).text, /Include `requirements`/);
    assert.equal(ada.runner.prompts.length, 0);
  });

  it('will not approve work that misses a requirement', async () => {
    const { send, said } = await reviewed();
    const sent = await send({ outcome: 'approved', requirements: [covered, gap] });
    assert.equal(sent.isError, true);
    assert.match((sent.content[0] as { text: string }).text, /Send outcome "changes_requested"/);
    assert.equal(said().some((t) => t.includes('Approved')), false);
  });

  it('sends the missing requirements back to the worker to fix', async () => {
    const { ada, send } = await reviewed();
    assert.equal((await send({ outcome: 'changes_requested', requirements: [covered, gap] })).isError, undefined);
    await tick();
    assert.match(ada.runner.prompts[0]!, /✅ Export to CSV: src\/export\.test\.ts/);
    assert.match(ada.runner.prompts[0]!, /❌ Show a progress bar: Nothing renders progress/);
    assert.equal(ada.view().status, 'fixing_findings');
  });

  it('ends when the reviewer approves, without waking the worker', async () => {
    const { manager, ada, rex, send, said } = await reviewed();
    assert.equal((await send({ outcome: 'approved' })).isError, undefined);
    assert.equal(ada.runner.prompts.length, 0);
    assert.ok(said().some((t) => t.includes('Approved. Nothing needs fixing.')));

    rex.runner.send({ kind: 'turn_end', text: 'end_turn' });
    await tick();
    assert.equal(manager.listAgents().some((a) => a.id === rex.id), false);
    assert.equal(ada.view().reviewerId, null);
    assert.equal(ada.view().status, 'idle');
    assert.match(ada.view().bubble, /Review passed/);
  });

  it('hands a judgment call to the user', async () => {
    const { manager, ada, rex, send } = await reviewed();
    await send({ outcome: 'needs_user', note: 'Is a 60s window right?' });
    rex.runner.send({ kind: 'turn_end', text: 'end_turn' });
    await tick();
    assert.equal(manager.listAgents().some((a) => a.id === rex.id), false);
    assert.equal(ada.view().status, 'needs_you');
  });

  it('wants findings when it asks for changes', async () => {
    const { send } = await reviewed();
    assert.equal((await send({ outcome: 'changes_requested', findings: [] })).isError, true);
  });

  it('sends findings to fix, then asks for a re-check when the worker is done', async () => {
    const { ada, rex, send } = await reviewed();
    await send({ outcome: 'changes_requested', findings: [finding] });
    await tick();
    assert.match(ada.runner.prompts[0]!, /Off by one/);
    assert.equal(ada.view().status, 'fixing_findings');

    ada.runner.send({ kind: 'text_delta', text: 'Fixed the off-by-one.' });
    ada.runner.send({ kind: 'turn_end', text: 'end_turn' });
    await tick();
    assert.match(rex.runner.prompts.at(-1)!, /Ready for re-check\. Fixed the off-by-one\./);
    assert.equal(rex.view().status, 'reviewing');
    assert.equal(ada.view().status, 'in_review');
    assert.equal(ada.view().reviewRounds, 1);
  });

  it('stays in review when the fix ends on a question', async () => {
    const { ada, rex, send } = await reviewed();
    await send({ outcome: 'changes_requested', findings: [finding] });
    await tick();
    ada.runner.send({ kind: 'text_delta', text: 'Fixed the off-by-one. Should I also cover the empty case?' });
    ada.runner.send({ kind: 'turn_end', text: 'end_turn' });
    await tick();
    assert.match(rex.runner.prompts.at(-1)!, /Ready for re-check/);
    assert.equal(ada.view().status, 'in_review');
    assert.match(ada.view().bubble, /is re-checking/);
  });

  it('stays in review when it asks something while its reviewer is still reviewing', async () => {
    const { ada } = await reviewed();
    ada.runner.send({ kind: 'text_delta', text: 'Should I rebase while I wait?' });
    ada.runner.send({ kind: 'turn_end', text: 'end_turn' });
    await tick();
    assert.equal(ada.view().status, 'in_review');
  });

  it('asks its reviewer for a re-check, once, when a turn ends ready for review', async () => {
    const { manager, ada, rex } = await reviewed();
    await manager.sendMessage(ada.id, 'Also fix the typo in the README.');
    await manager.officeTools(ada.id)!.callTool('ready_for_recheck', {});
    ada.runner.send({ kind: 'text_delta', text: 'Fixed the typo.\n\nREADY_FOR_REVIEW: abc123' });
    ada.runner.send({ kind: 'turn_end', text: 'end_turn' });
    await tick();
    assert.equal(rex.runner.prompts.filter((p) => p.includes('Ready for re-check')).length, 1);

    await manager.sendMessage(ada.id, 'And the changelog.');
    ada.runner.send({ kind: 'text_delta', text: 'Updated the changelog.\n\nREADY_FOR_REVIEW: def456' });
    ada.runner.send({ kind: 'turn_end', text: 'end_turn' });
    await tick();
    assert.equal(rex.runner.prompts.filter((p) => p.includes('Ready for re-check')).length, 2);
    assert.equal(ada.view().status, 'in_review');
    assert.equal(ada.view().reviewRounds, 2);
  });

  it('still asks for the re-check when the owner answers just after findings arrive', async () => {
    const { manager, ada, rex, send } = await reviewed();
    ada.runner.send({ kind: 'text_delta', text: 'Should I rebase while I wait?' });
    ada.runner.send({ kind: 'turn_end', text: 'end_turn' });
    await tick();
    await send({ outcome: 'changes_requested', findings: [finding] });
    await tick();
    ada.runner.send({ kind: 'text_delta', text: 'Looking at the off-by-one.' });
    await manager.sendMessage(ada.id, 'Yes, rebase.');
    ada.runner.send({ kind: 'turn_end', text: 'end_turn' });
    await tick();
    assert.equal(ada.view().status, 'fixing_findings');

    ada.runner.send({ kind: 'text_delta', text: 'Rebased and fixed the off-by-one.' });
    ada.runner.send({ kind: 'turn_end', text: 'end_turn' });
    await tick();
    assert.match(rex.runner.prompts.at(-1)!, /Ready for re-check\. Rebased and fixed the off-by-one\./);
    assert.equal(ada.view().status, 'in_review');
  });

  describe('left idle on both sides', () => {
    afterEach(() => mock.timers.reset());

    async function stalled() {
      const o = await reviewed();
      const toasts: string[] = [];
      o.manager['bus'].subscribe((e) => {
        if (e.type === 'toast') toasts.push(e.toast.text);
      });
      o.rexLive.record.status = 'idle';
      mock.timers.enable({ apis: ['setTimeout'] });
      o.ada.runner.send({ kind: 'text_delta', text: 'Should I rebase while I wait?' });
      o.ada.runner.send({ kind: 'turn_end', text: 'end_turn' });
      await tick();
      assert.equal(o.ada.view().status, 'in_review');
      return { ...o, toasts };
    }

    it('raises the worker\'s hand once, without messaging the reviewer', async () => {
      const { ada, rex, toasts } = await stalled();
      mock.timers.tick(10 * 60_000 - 1);
      assert.equal(ada.view().status, 'in_review');
      mock.timers.tick(1);
      assert.equal(ada.view().status, 'needs_you');
      assert.equal(ada.view().bubble, 'Review stalled');
      assert.equal(toasts.filter((t) => t.includes('stalled')).length, 1);
      mock.timers.tick(60 * 60_000);
      assert.equal(toasts.filter((t) => t.includes('stalled')).length, 1);
      assert.equal(rex.runner.prompts.length, 0);
    });

    it('stands down when the reviewer starts working again', async () => {
      const { manager, ada, rexLive } = await stalled();
      mock.timers.tick(5 * 60_000);
      manager['setStatus'](rexLive, 'reviewing');
      mock.timers.tick(60 * 60_000);
      assert.equal(ada.view().status, 'in_review');
    });

    it('lowers the worker\'s hand when the reviewer starts working after the alert', async () => {
      const { manager, ada, rexLive } = await stalled();
      mock.timers.tick(10 * 60_000);
      assert.equal(ada.view().bubble, 'Review stalled');
      manager['setStatus'](rexLive, 'reviewing');
      assert.equal(ada.view().status, 'in_review');
      assert.match(ada.view().bubble, /is reviewing/);
    });

    it('keeps a real ask up when the reviewer starts working after the alert', async () => {
      const { manager, ada, rexLive } = await stalled();
      mock.timers.tick(10 * 60_000);
      const adaLive = manager['live'].get(ada.id)!;
      adaLive.pending.push(makePermissionRequest({ title: 'Run npm test' }));
      manager['setStatus'](rexLive, 'reviewing');
      assert.equal(ada.view().status, 'needs_you');
    });

    it('rests the worker when the reviewer leaves after the alert', async () => {
      const { manager, ada, rex } = await stalled();
      mock.timers.tick(10 * 60_000);
      await manager.fire(rex.id, { removeWorktree: false });
      assert.equal(ada.view().reviewerId, null);
      assert.equal(ada.view().status, 'idle');
    });
  });

  const failed ='Error: RetriableError: [unavailable] Error';

  /** The next runner `resume()` builds, in place of a real CLI. */
  const retried = (manager: AgentManager) => {
    const next = new FakeRunner({ worktreePath: '/tmp/agent-office-test' });
    manager['makeRunner'] = () => next;
    return next;
  };

  it('offers the reviewer Retry when a failed request cuts its review short', async () => {
    const { manager, ada, rex, said } = await reviewed();
    const narration = 'Let me check the test file:Let me check if this test failure is related to the PR changes:';
    rex.runner.send({ kind: 'text_delta', text: `${narration}\n\n${failed}` });
    rex.runner.send({ kind: 'turn_end', text: 'end_turn' });
    await tick();
    assert.equal(rex.view().status, 'error');
    assert.equal(rex.view().errorAction, 'retry');
    assert.equal(rex.view().lastError, failed);
    assert.ok(said().includes(narration));
    assert.equal(ada.view().reviewerId, rex.id);

    const next = retried(manager);
    await manager.resume(rex.id);
    assert.notEqual(rex.view().status, 'error');
    assert.match(next.prompts[0]!, /^You were interrupted in the middle of your review\./);
  });

  it('still ends the review when the reviewer approved before a failed request', async () => {
    const { manager, ada, rex, send, said } = await reviewed();
    await send({ outcome: 'approved' });
    rex.runner.send({ kind: 'text_delta', text: `Sent my approval.\n\n${failed}` });
    rex.runner.send({ kind: 'turn_end', text: 'end_turn' });
    await tick();
    assert.equal(manager.listAgents().some((a) => a.id === rex.id), false);
    assert.equal(ada.view().reviewerId, null);
    assert.match(ada.view().bubble, /Review passed/);
    assert.ok(said().includes('Sent my approval.'));
    assert.ok(!said().some((t) => t.includes(failed)));
  });

  it('goes back to fixing findings on Retry, and still asks for the re-check', async () => {
    const { manager, ada, rex, send } = await reviewed();
    await send({ outcome: 'changes_requested', findings: [finding] });
    await tick();
    assert.equal(ada.view().status, 'fixing_findings');

    ada.runner.send({ kind: 'text_delta', text: `Let me fix the loop:\n\n${failed}` });
    ada.runner.send({ kind: 'turn_end', text: 'end_turn' });
    await tick();
    assert.equal(ada.view().status, 'error');
    assert.equal(ada.view().errorAction, 'retry');
    assert.ok(!rex.runner.prompts.some((p) => p.includes('Ready for re-check')));

    const next = retried(manager);
    await manager.resume(ada.id);
    assert.equal(ada.view().status, 'fixing_findings');
    next.send({ kind: 'text_delta', text: 'Fixed the off-by-one.' });
    next.send({ kind: 'turn_end', text: 'end_turn' });
    await tick();
    assert.match(rex.runner.prompts.at(-1)!, /Ready for re-check\. Fixed the off-by-one\./);
    assert.equal(ada.view().status, 'in_review');
  });

  it('moves to the worker runner when its own cannot sign in', async () => {
    const { manager, rex, rexLive } = await reviewed();
    rexLive.record.runnerMode = 'codex';
    const next = new FakeRunner({ worktreePath: '/tmp/agent-office-test' });
    const builtFor: RunnerMode[] = [];
    manager['makeRunner'] = (record: Agent) => {
      builtFor.push(record.runnerMode);
      return next;
    };

    rex.runner.offer([{ name: 'codex-only', description: 'A Codex command', hint: null }]);
    assert.equal(rex.view().commands?.length, 1);

    rex.runner.send({ kind: 'error', message: 'Codex is not logged in. Run `npx @openai/codex login` and sign in.' });
    await tick();
    assert.deepEqual(builtFor, ['acp']);
    assert.equal(rexLive.record.runnerMode, 'acp');
    // Codex's commands are not Cursor's.
    assert.deepEqual(rex.view().commands, []);
    assert.deepEqual(manager['repos'].getAgent(rexLive.record.id)?.commands, []);
    assert.equal(rex.view().status, 'reviewing');
    assert.equal(rex.view().lastError, null);
    assert.match(next.prompts[0]!, /You are a code reviewer/);

    // The old runner going away does not count against the new one.
    rex.runner.send({ kind: 'error', message: 'Codex is not logged in.' });
    assert.equal(rex.view().status, 'reviewing');
  });

  it('fails as usual on the worker runner', async () => {
    const { rex } = await reviewed();
    rex.runner.send({ kind: 'error', message: 'Cursor is not logged in.' });
    assert.equal(rex.view().status, 'error');
  });

  it('ends when the user ends it, and leaves the worker where it was', async () => {
    const { manager, ada, rex } = await reviewed();
    await manager.dismissReviewer(rex.id, 'dismissed');
    assert.equal(manager.listAgents().some((a) => a.id === rex.id), false);
    assert.equal(ada.view().reviewerId, null);
    assert.equal(ada.view().status, 'idle');
  });

  it('puts approved work with a PR back at PR ready', async () => {
    const { manager, ada, rex, send } = await reviewed();
    manager['live'].get(ada.id)!.record.prUrl = 'https://github.com/o/r/pull/1';
    await send({ outcome: 'approved' });
    rex.runner.send({ kind: 'turn_end', text: 'end_turn' });
    await tick();
    assert.equal(ada.view().status, 'review');
  });

  it('keeps a merged PR at PR merged when the review approves it', async () => {
    const { manager, ada, rex, send } = await reviewed();
    const adaLive = manager['live'].get(ada.id)!;
    adaLive.record.prUrl = 'https://github.com/o/r/pull/1';
    await manager['handlePrEvent']({ agentId: ada.id, prUrl: 'https://github.com/o/r/pull/1', merged: true });
    await send({ outcome: 'approved' });
    rex.runner.send({ kind: 'turn_end', text: 'end_turn' });
    await tick();
    assert.equal(ada.view().status, 'pr_merged');
  });

  it('keeps a merged PR at PR merged when its turn ends with the reviewer still on it', async () => {
    const { manager, ada } = await reviewed();
    const adaLive = manager['live'].get(ada.id)!;
    adaLive.record.prUrl = 'https://github.com/o/r/pull/1';
    await manager['handlePrEvent']({ agentId: ada.id, prUrl: 'https://github.com/o/r/pull/1', merged: true });
    assert.ok(adaLive.record.reviewerId);
    manager['setStatus'](adaLive, 'working');
    manager['onTurnEnd'](adaLive);
    assert.equal(ada.view().status, 'pr_merged');
  });

  it('hands the review to the user once the re-check rounds run out', async () => {
    const { manager, ada, rex } = await reviewed();
    const recheck = () => manager.officeTools(ada.id)!.callTool('ready_for_recheck', {});
    assert.equal((await recheck()).isError, undefined);
    assert.equal((await recheck()).isError, undefined);
    assert.equal((await recheck()).isError, true);
    await tick();
    assert.equal(manager.listAgents().some((a) => a.id === rex.id), false);
    assert.equal(ada.view().status, 'needs_you');
  });
});

describe('a reviewer leaving', () => {
  /** Ada's work under review by Rex. */
  function reviewed() {
    const o = office(['Ada', 'Rex']);
    const [ada, rex] = o.workers;
    o.manager['live'].get(ada!.id)!.record.reviewerId = rex!.id;
    o.manager['live'].get(ada!.id)!.record.status = 'in_review';
    o.manager['live'].get(rex!.id)!.record.reviewingId = ada!.id;
    Object.assign(o.manager['game'], { onDone() {}, publish() {} });
    return { ...o, ada: ada!, rex: rex! };
  }

  it('frees the worker when the reviewer is fired', async () => {
    const { manager, ada, rex } = reviewed();
    await manager.fire(rex.id, { removeWorktree: false });
    assert.equal(ada.view().reviewerId, null);
    assert.equal(ada.view().status, 'idle');
  });

  it('frees the worker when the reviewer is marked done', async () => {
    const { manager, ada, rex } = reviewed();
    manager['live'].get(rex.id)!.record.kind = 'research';
    await manager.markDone(rex.id);
    assert.equal(ada.view().reviewerId, null);
    assert.equal(ada.view().status, 'idle');
  });

  it('leaves a worker fixing findings at work when the reviewer is fired', async () => {
    const { manager, ada, rex } = reviewed();
    manager['live'].get(ada.id)!.record.status = 'working';
    await manager.fire(rex.id, { removeWorktree: false });
    assert.equal(ada.view().reviewerId, null);
    assert.equal(ada.view().status, 'working');
  });

  /** Every agent the panel was told to take away. */
  function removals(manager: AgentManager) {
    const removed: string[] = [];
    manager['bus'].subscribe((e) => {
      if (e.type === 'agent.removed') removed.push(e.agentId);
    });
    return removed;
  }

  it('sends the reviewer home when its worker is fired', async () => {
    const { manager, ada, rex } = reviewed();
    const removed = removals(manager);
    await manager.fire(ada.id, { removeWorktree: false });
    assert.deepEqual(removed, [ada.id, rex.id]);
    assert.equal(manager.listAgents().some((a) => a.id === ada.id || a.id === rex.id), false);
    assert.equal(manager['repos'].getAgent(rex.id)?.status, 'done');
    assert.equal(manager['repos'].getAgent(ada.id)?.reviewerId, null);
  });

  it('sends the reviewer home when its worker is marked done', async () => {
    const { manager, ada, rex } = reviewed();
    manager['live'].get(ada.id)!.record.kind = 'research';
    const removed = removals(manager);
    await manager.markDone(ada.id);
    assert.deepEqual(removed, [ada.id, rex.id]);
    assert.equal(manager.listAgents().some((a) => a.id === ada.id || a.id === rex.id), false);
    assert.equal(manager['repos'].getAgent(rex.id)?.status, 'done');
    assert.equal(manager['repos'].getAgent(ada.id)?.reviewerId, null);
  });

  it('takes a fired worker off the reviewer queue', async () => {
    const { manager, id } = office(['Ada']);
    manager['reviewerQueue'].push({ workerId: id, workerName: 'Ada', queuedAt: new Date().toISOString() });
    await manager.fire(id, { removeWorktree: false });
    assert.deepEqual(manager.reviewQueueView(), []);
  });

  it('lets End review free a worker whose reviewer is already gone', async () => {
    const { manager, ada } = reviewed();
    manager['live'].get(ada.id)!.record.reviewerId = 'a-gone';
    await manager.dismissReviewer('a-gone', 'dismissed');
    assert.equal(ada.view().reviewerId, null);
    assert.equal(ada.view().status, 'idle');
  });
});

describe('a message to a worker who is not at a desk (#864)', () => {
  it('says the office is still opening the account while it switches', async () => {
    const { manager, id } = office(['Ada']);
    await manager.shutdown();
    await assert.rejects(
      manager.sendMessage(id, 'hello'),
      (err: unknown) => err instanceof HireError && err.message === 'The office is still opening your account. Try again in a moment.',
    );
  });

  it('keeps the id for one the office has never seen', async () => {
    const { manager } = office(['Ada']);
    await assert.rejects(
      manager.sendMessage('a-nobody', 'hello'),
      (err: unknown) => err instanceof HireError && err.reason === 'not_found' && err.message === 'No agent a-nobody is at a desk.',
    );
  });
});

describe('a review across a restart', () => {
  const game = { onAnswer() {} } as unknown as Game;
  const restart = (repos: Repositories) => {
    const manager = new AgentManager(structuredClone(DEFAULT_CONFIG), repos, {} as WorkSources, new EventBus(), game);
    manager.restoreFromDb();
    const find = (id: string) => manager.listAgents().find((a) => a.id === id);
    return { manager, find };
  };

  it('keeps the reviewer’s side of the link', () => {
    const repos = new Repositories(openDb(':memory:'));
    const ada = seated('Ada', 0);
    const rex = { ...seated('Rex', -1), reviewingId: ada.id, reviewRounds: 1 };
    repos.insertAgent({ ...ada, status: 'in_review', reviewerId: rex.id });
    repos.insertAgent(rex);

    const { find } = restart(repos);
    assert.equal(find(rex.id)?.reviewingId, ada.id);
    assert.equal(find(rex.id)?.reviewRounds, 1);
    assert.equal(find(ada.id)?.reviewerId, rex.id);
  });

  it('mends a link only the worker had, so End review still works', async () => {
    const repos = new Repositories(openDb(':memory:'));
    const ada = seated('Ada', 0);
    const rex = seated('Rex', -1);
    repos.insertAgent({ ...ada, status: 'in_review', reviewerId: rex.id });
    repos.insertAgent(rex);

    const { manager, find } = restart(repos);
    assert.equal(find(rex.id)?.reviewingId, ada.id);
    await manager.dismissReviewer(rex.id, 'dismissed');
    assert.equal(find(rex.id), undefined);
    assert.equal(find(ada.id)?.reviewerId, null);
  });

  it('drops a link to a reviewer who has left', () => {
    const repos = new Repositories(openDb(':memory:'));
    const ada = seated('Ada', 0);
    const rex = seated('Rex', -1);
    repos.insertAgent({ ...ada, status: 'in_review', reviewerId: rex.id });
    repos.insertAgent({ ...rex, status: 'done', endedAt: new Date().toISOString() });

    const { find } = restart(repos);
    assert.equal(find(ada.id)?.reviewerId, null);
    assert.equal(find(ada.id)?.status, 'idle');
    assert.equal(repos.getAgent(ada.id)?.reviewerId, null);
  });
});

describe('hiring a reviewer', () => {
  const tick = () => new Promise((resolve) => setImmediate(resolve));

  /** Workers with finished work on a branch, and a fake runner for each reviewer hired. */
  function finished(names: string[], reviewer: { menu?: ModelMenu; applyError?: Error } = {}) {
    const o = office(names);
    for (const w of o.workers) {
      const { record } = o.manager['live'].get(w.id)!;
      record.repoPath = '/tmp/agent-office-test';
      record.branch = `feat/${record.ticketKey}`;
    }
    const hired: FakeRunner[] = [];
    const builtFor: RunnerMode[] = [];
    o.manager['makeRunner'] = (record: Agent) => {
      const runner = new FakeRunner({ worktreePath: '/tmp/agent-office-test' });
      runner.startMenu = reviewer.menu ?? null;
      runner.applyError = reviewer.applyError ?? null;
      hired.push(runner);
      builtFor.push(record.runnerMode);
      return runner;
    };
    return { ...o, hired, builtFor };
  }

  /** A Claude Code session's own menu, where Default comes to Opus 5.5. */
  const claudeSession: ModelMenu = {
    models: [{ value: 'opus', label: 'Opus 5.5' }, { value: 'sonnet', label: 'Sonnet 5.5' }],
    efforts: [],
  };
  const copilotSession: ModelMenu = {
    models: [{ value: 'claude-sonnet-5.5', label: 'Claude Sonnet 5.5' }, { value: 'gpt-5', label: 'GPT-5' }, { value: 'grok-code-fast-1', label: 'Grok Code Fast 1' }],
    efforts: [{ value: 'medium', label: 'Medium' }],
    startedOn: { model: 'claude-sonnet-5.5' },
  };
  const codexSession: ModelMenu = {
    models: [{ value: 'gpt-6-astra', label: 'GPT-6 Astra' }, { value: 'gpt-6.1-sol', label: 'GPT-6.1 Sol' }, { value: 'gpt-6-luna', label: 'GPT-6 Luna' }],
    efforts: [{ value: 'medium', label: 'Medium' }],
    startedOn: { model: 'gpt-6-astra' },
  };
  const failed = { ok: false, version: null, error: 'Not signed in', modelMenu: CLAUDE_MODEL_MENU };

  /** Puts a worker on a runner whose session offers `menu`. */
  function onRunner(o: ReturnType<typeof finished>, mode: RunnerMode, menu: ModelMenu | null, chosenModel: string | null = null) {
    const live = o.manager['live'].get(o.workers[0]!.id)!;
    live.record.runnerMode = mode;
    live.record.chosenModel = chosenModel;
    o.workers[0]!.runner['setMenu'](menu);
  }

  it('picks another runner than the worker, unless told otherwise', async () => {
    const { manager, workers } = office();
    const worker = manager['live'].get(workers[0]!.id)!;
    const pick = (mode: RunnerMode, menu: ModelMenu | null = null) => {
      worker.record.runnerMode = mode;
      workers[0]!.runner['setMenu'](menu);
      return manager['pickReviewerRunner'](worker);
    };
    assert.equal(await pick('acp'), 'codex');
    assert.equal(await pick('codex'), 'claude');
    assert.equal(await pick('copilot', { models: [{ value: 'gpt-5', label: 'GPT-5' }], efforts: [], startedOn: { model: 'gpt-5' } }), 'claude');
    manager['cfg'].agents.review.reviewerRunner = 'same';
    assert.equal(await pick('acp'), 'acp');
    manager['cfg'].agents.review.reviewerRunner = 'copilot';
    assert.equal(await pick('acp'), 'copilot');
  });

  it('skips a runner that is turned off or not signed in', async () => {
    const { manager, workers } = office();
    const worker = manager['live'].get(workers[0]!.id)!;
    const pick = (mode: RunnerMode) => {
      worker.record.runnerMode = mode;
      return manager['pickReviewerRunner'](worker);
    };
    manager['cfg'].agents.enabledRunners = ['claude', 'acp', 'copilot'];
    assert.equal(await pick('acp'), 'copilot');
    manager['cliChecks'].set('claude', Promise.resolve(failed));
    assert.equal(await pick('codex'), 'acp');
    manager['cfg'].agents.enabledRunners = ['claude'];
    assert.equal(await pick('claude'), 'claude');
  });

  it('reviews on the agent picked in Settings', async () => {
    const o = finished(['Ada']);
    o.manager.setReviewer('acp', '');
    onRunner(o, 'claude', claudeSession, 'sonnet');
    const reviewer = await o.manager.hireReviewer(o.workers[0]!.id);
    const record = o.manager['live'].get(reviewer!.id)!.record;
    assert.equal(record.runnerMode, 'acp');
    assert.equal(record.chosenModel, 'opus');

    // On the worker's own agent too, it starts on the preset Settings shows, not the worker's model.
    const p = finished(['Bo']);
    p.manager.setReviewer('claude', '');
    onRunner(p, 'claude', claudeSession, 'sonnet');
    const own = await p.manager.hireReviewer(p.workers[0]!.id);
    assert.equal(p.manager['live'].get(own!.id)!.record.chosenModel, 'opus');
  });

  it('clears a stopped review once a new reviewer comes (ASK-284)', async () => {
    const o = finished(['Ada']);
    const ada = o.manager['live'].get(o.workers[0]!.id)!;
    ada.record.status = 'needs_you';
    ada.record.reviewStopped = true;
    await o.manager.hireReviewer(ada.record.id);
    assert.equal(ada.record.reviewStopped, false);
    assert.equal(o.manager['repos'].getAgent(ada.record.id)?.reviewStopped, undefined);
  });

  it('picks a different agent from the worker when the one picked in Settings is off or failing, and says so', async () => {
    const lines = (o: ReturnType<typeof finished>, id: string) =>
      o.manager['repos'].listMessages(o.manager['live'].get(id)!.record.conversationId).filter((m) => m.role === 'tool').map((m) => m.text);

    const off = finished(['Ada']);
    off.manager.setReviewer('copilot', 'grok-code-fast-1');
    off.manager['cfg'].agents.enabledRunners = ['claude', 'acp', 'codex'];
    onRunner(off, 'claude', claudeSession);
    const a = await off.manager.hireReviewer(off.workers[0]!.id);
    assert.equal(off.manager['live'].get(a!.id)!.record.runnerMode, 'codex');
    assert.equal(off.manager['live'].get(a!.id)!.record.chosenModel, 'gpt-6.1-sol');
    assert.deepEqual(lines(off, a!.id), ['Copilot is off or not ready, so this review runs on Codex instead']);

    const failing = finished(['Bo']);
    failing.manager.setReviewer('codex', '');
    failing.manager['cliChecks'].set('codex', Promise.resolve(failed));
    onRunner(failing, 'claude', claudeSession);
    const b = await failing.manager.hireReviewer(failing.workers[0]!.id);
    assert.equal(failing.manager['live'].get(b!.id)!.record.runnerMode, 'copilot');
    assert.deepEqual(lines(failing, b!.id), ['Codex is off or not ready, so this review runs on Copilot instead']);

    const ready = finished(['Cy']);
    ready.manager.setReviewer('codex', '');
    onRunner(ready, 'claude', claudeSession);
    const c = await ready.manager.hireReviewer(ready.workers[0]!.id);
    assert.deepEqual(lines(ready, c!.id), []);
  });

  it('uses the model saved for the picked agent, and its preset once the agent no longer lists it', async () => {
    const o = finished(['Ada'], { menu: codexSession });
    o.manager.setReviewer('codex', 'gpt-6-luna');
    onRunner(o, 'claude', claudeSession, 'sonnet');
    const reviewer = await o.manager.hireReviewer(o.workers[0]!.id);
    assert.equal(o.manager['live'].get(reviewer!.id)!.record.chosenModel, 'gpt-6-luna');

    const p = finished(['Bo'], { menu: codexSession });
    p.manager.setReviewer('codex', 'gpt-gone');
    onRunner(p, 'claude', claudeSession, 'sonnet');
    const gone = await p.manager.hireReviewer(p.workers[0]!.id);
    assert.equal(p.manager['live'].get(gone!.id)!.record.runnerMode, 'codex');
    assert.equal(p.manager['live'].get(gone!.id)!.record.chosenModel, 'gpt-6.1-sol');

    // On the worker's own agent, the saved model wins over the worker's.
    const q = finished(['Cy']);
    q.manager.setReviewer('claude', 'haiku');
    onRunner(q, 'claude', claudeSession, 'sonnet');
    const own = await q.manager.hireReviewer(q.workers[0]!.id);
    assert.equal(q.manager['live'].get(own!.id)!.record.chosenModel, 'haiku');
  });

  it('keeps a saved model off its Sol-less Codex rather than moving to the worker’s agent', async () => {
    const noSol = { ...codexSession, models: codexSession.models.filter((m) => m.value !== 'gpt-6.1-sol') };
    const o = finished(['Ada'], { menu: noSol });
    o.manager.setReviewer('codex', 'gpt-6-luna');
    onRunner(o, 'claude', claudeSession, 'sonnet');
    const reviewer = await o.manager.hireReviewer(o.workers[0]!.id);
    assert.equal(o.manager['live'].get(reviewer!.id)!.record.runnerMode, 'codex');
    assert.equal(o.manager['live'].get(reviewer!.id)!.record.chosenModel, 'gpt-6-luna');
  });

  it('reviews OpenAI work on Opus and Claude work on Sol, always at Medium', async () => {
    const o = finished(['Ada']);
    onRunner(o, 'codex', null);
    const reviewer = await o.manager.hireReviewer(o.workers[0]!.id);
    assert.equal(o.manager['live'].get(reviewer!.id)!.record.runnerMode, 'claude');
    assert.equal(o.manager['live'].get(reviewer!.id)!.record.chosenModel, 'opus');
    assert.equal(o.manager['live'].get(reviewer!.id)!.record.effort, 'medium');

    const p = finished(['Bo']);
    const codex = await p.manager.hireReviewer(p.workers[0]!.id);
    assert.equal(p.manager['live'].get(codex!.id)!.record.runnerMode, 'codex');
    assert.equal(p.manager['live'].get(codex!.id)!.record.chosenModel, 'gpt-6.1-sol');
    assert.equal(p.manager['live'].get(codex!.id)!.record.effort, 'medium');
  });

  it('keeps the worker model when no different provider is available', async () => {
    const o = finished(['Ada'], { menu: claudeSession });
    o.manager['cfg'].agents.enabledRunners = ['acp', 'claude'];
    onRunner(o, 'acp', claudeSession);
    const reviewer = await o.manager.hireReviewer(o.workers[0]!.id);
    const record = o.manager['live'].get(reviewer!.id)!.record;
    assert.equal(record.runnerMode, 'acp');
    assert.equal(record.chosenModel, 'opus');
    assert.equal(record.effort, 'medium');
    assert.deepEqual(o.hired[0]!.applied, []);
  });

  it('uses a live runner menu to avoid the worker’s model, without failing when the switch is rejected', async () => {
    const o = finished(['Ada'], { menu: copilotSession });
    o.manager['cfg'].agents.review.reviewerRunner = 'copilot';
    onRunner(o, 'claude', claudeSession, 'sonnet');
    const reviewer = await o.manager.hireReviewer(o.workers[0]!.id);
    const record = o.manager['live'].get(reviewer!.id)!.record;
    assert.equal(record.chosenModel, 'grok-code-fast-1');
    assert.equal(record.effort, 'medium');
    assert.deepEqual(o.hired[0]!.applied, [{ permission: 'ask', model: 'grok-code-fast-1', effort: 'medium' }]);

    const p = finished(['Bo'], { menu: copilotSession, applyError: new Error('cannot switch') });
    p.manager['cfg'].agents.review.reviewerRunner = 'copilot';
    onRunner(p, 'claude', claudeSession, 'sonnet');
    const unchanged = await p.manager.hireReviewer(p.workers[0]!.id);
    assert.equal(p.manager['live'].get(unchanged!.id)!.record.chosenModel, null);
    assert.equal(p.manager['live'].get(unchanged!.id)!.record.effort, 'medium');
    assert.equal(p.hired[0]!.prompts.length, 1);
  });

  it('returns to the worker model when Copilot offers no Grok', async () => {
    const withoutGrok = { ...copilotSession, models: copilotSession.models.filter((m) => !m.label.includes('Grok')) };
    const o = finished(['Ada'], { menu: withoutGrok });
    // The runner it moves to is Claude Code, which lists Claude Code's models.
    const make = o.manager['makeRunner'];
    o.manager['makeRunner'] = (record: Agent) => {
      const runner = make(record, null) as FakeRunner;
      if (record.runnerMode === 'claude') runner.startMenu = claudeSession;
      return runner;
    };
    o.manager['cfg'].agents.review.reviewerRunner = 'copilot';
    onRunner(o, 'claude', claudeSession, 'sonnet');
    const reviewer = await o.manager.hireReviewer(o.workers[0]!.id);
    const record = o.manager['live'].get(reviewer!.id)!.record;
    assert.equal(record.runnerMode, 'claude');
    assert.equal(record.chosenModel, 'sonnet');
    assert.equal(record.effort, 'medium');
    assert.deepEqual(o.builtFor, ['copilot', 'claude']);
    const lines = o.manager['repos'].listMessages(record.conversationId).filter((m) => m.role === 'tool').map((m) => m.text);
    assert.deepEqual(lines, ['Copilot offers no Grok model, so this review runs on Claude Code instead']);
  });

  it('falls back to the worker’s runner and keeps its model', async () => {
    const o = finished(['Ada']);
    o.manager['cfg'].agents.enabledRunners = ['claude'];
    onRunner(o, 'claude', claudeSession);
    const reviewer = await o.manager.hireReviewer(o.workers[0]!.id);
    assert.equal(o.manager['live'].get(reviewer!.id)!.record.runnerMode, 'claude');
    assert.equal(o.manager['live'].get(reviewer!.id)!.record.chosenModel, 'opus');

    const pick = (mode: RunnerMode) => o.manager['pickReviewerModel'](o.manager['live'].get(o.workers[0]!.id)!, mode);
    onRunner(o, 'claude', claudeSession, 'fable');
    assert.equal(pick('claude'), 'fable');
    onRunner(o, 'claude', { models: [{ value: 'fable', label: 'Fable' }], efforts: [], startedOn: { model: 'fable' } });
    assert.equal(pick('claude'), null);
  });

  it('chooses Sol rather than Astra for an OpenAI review', () => {
    const o = finished(['Ada']);
    onRunner(o, 'claude', claudeSession, 'opus');
    const pick = (menu: ModelMenu) => o.manager['pickReviewerModel'](o.manager['live'].get(o.workers[0]!.id)!, 'codex', menu);
    assert.equal(pick(codexSession), 'gpt-6.1-sol');
    assert.equal(pick({ ...codexSession, models: codexSession.models.filter((m) => m.value !== 'gpt-6.1-sol') }), null);
  });

  it("starts a Cursor reviewer on Cursor's own first Opus, and reads a saved opus as that one", () => {
    const o = finished(['Ada']);
    onRunner(o, 'claude', claudeSession, 'opus');
    const cursor: ModelMenu = {
      models: [
        { value: 'grok-4.7[fast=true]', label: 'Grok 4.7' },
        { value: 'claude-opus-5-5[context=300k,effort=medium]', label: 'Claude Opus 5.5' },
        { value: 'claude-opus-4-5[thinking=true]', label: 'Claude Opus 4.5' },
        { value: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
      ],
      efforts: [],
    };
    const review = o.manager['cfg'].agents.review;
    review.reviewerRunner = 'acp';
    const pick = (menu?: ModelMenu) => o.manager['pickReviewerModel'](o.manager['live'].get(o.workers[0]!.id)!, 'acp', menu);
    assert.equal(pick(cursor), 'claude-opus-5-5[context=300k,effort=medium]');
    // Before Cursor has said its models, Opus is Claude Code's.
    assert.equal(pick(), 'opus');
    review.reviewerModel = 'opus';
    assert.equal(pick(cursor), 'claude-opus-5-5[context=300k,effort=medium]');
    review.reviewerModel = 'sonnet';
    assert.equal(pick(cursor), 'claude-sonnet-5-5');
    review.reviewerModel = 'grok-4.7[fast=true]';
    assert.equal(pick(cursor), 'grok-4.7[fast=true]');
  });

  it('stays on the worker’s runner and model when told to', async () => {
    const o = finished(['Ada']);
    o.manager['cfg'].agents.review.reviewerRunner = 'same';
    onRunner(o, 'claude', claudeSession, 'sonnet');
    const reviewer = await o.manager.hireReviewer(o.workers[0]!.id);
    assert.equal(o.manager['live'].get(reviewer!.id)!.record.runnerMode, 'claude');
    assert.equal(o.manager['live'].get(reviewer!.id)!.record.chosenModel, 'sonnet');
  });

  it('moves to the worker’s runner and model when its own cannot sign in', async () => {
    const o = finished(['Ada']);
    o.manager['cfg'].agents.effort = 'xhigh';
    const toasts: string[] = [];
    o.manager['bus'].subscribe((e) => {
      if (e.type === 'toast') toasts.push(e.toast.text);
    });
    onRunner(o, 'claude', claudeSession);
    const reviewer = await o.manager.hireReviewer(o.workers[0]!.id);
    assert.equal(o.manager['live'].get(reviewer!.id)!.record.runnerMode, 'codex');
    assert.equal(o.manager['live'].get(reviewer!.id)!.record.effort, 'medium');

    o.manager['fail'](o.manager['live'].get(reviewer!.id)!, 'Authentication required');
    await tick();
    const moved = o.manager['live'].get(reviewer!.id)!.record;
    assert.equal(moved.runnerMode, 'claude');
    assert.equal(moved.chosenModel, 'opus');
    assert.equal(moved.effort, 'medium');
    assert.deepEqual(o.builtFor, ['codex', 'claude']);
    assert.match(toasts.at(-1)!, /reviews on Claude Code with Opus 5\.5 instead/);
  });

  it('seats nobody at a desk, and briefs the reviewer to send a decision', async () => {
    const { manager, workers, hired, builtFor } = finished(['Ada']);
    const reviewer = await manager.hireReviewer(workers[0]!.id);
    assert.ok(reviewer);
    assert.equal(reviewer.deskIndex, -1);
    assert.equal(reviewer.reviewingId, workers[0]!.id);
    assert.equal(reviewer.status, 'reviewing');
    assert.deepEqual(builtFor, ['codex']);
    assert.equal(workers[0]!.view().status, 'in_review');
    assert.equal(workers[0]!.view().reviewerId, reviewer.id);
    assert.match(hired[0]!.prompts[0]!, /`approved`[\s\S]*`changes_requested`[\s\S]*`needs_user`/);
  });

  it('only reviews work on a branch, once at a time', async () => {
    const { manager, workers } = finished(['Ada', 'Bo']);
    manager['live'].get(workers[1]!.id)!.record.branch = null;
    await assert.rejects(() => manager.hireReviewer(workers[1]!.id), /branch/);
    await manager.hireReviewer(workers[0]!.id);
    await assert.rejects(() => manager.hireReviewer(workers[0]!.id), /already has a reviewer/);
  });

  it('queues past the limit, counting a reviewer that waits on a re-check', async () => {
    const { manager, workers, hired } = finished(['Ada', 'Bo']);
    manager['cfg'].agents.review.maxConcurrent = 1;
    const first = await manager.hireReviewer(workers[0]!.id);
    hired[0]!.send({ kind: 'turn_end', text: 'end_turn' });

    assert.equal(await manager.hireReviewer(workers[1]!.id), null);
    assert.equal(workers[1]!.view().status, 'awaiting_review');
    assert.equal(manager.reviewQueueView().length, 1);

    await manager.dismissReviewer(first!.id, 'dismissed');
    await tick();
    assert.ok(workers[1]!.view().reviewerId);
    assert.equal(manager.reviewQueueView().length, 0);
  });
});

describe('the office’s model menu for Claude Code', () => {
  const session: ModelMenu = {
    models: [{ value: 'opus', label: 'Opus 5.5' }, { value: 'sonnet', label: 'Sonnet 5.5' }],
    efforts: [],
  };

  it('keeps the office’s own models, with their versions, and no Default', () => {
    const menu = namedModels(CLAUDE_MODEL_MENU, session);
    assert.deepEqual(menu.models.map((m) => m.value), CLAUDE_MODEL_MENU.models.map((m) => m.value));
    assert.deepEqual(menu.models.map((m) => m.label), ['Fable', 'Opus 5.5', 'Sonnet 5.5', 'Haiku']);
    assert.equal(menu.models[0], CLAUDE_MODEL_MENU.models[0]);
    assert.equal(menu.efforts, CLAUDE_MODEL_MENU.efforts);
  });

  it('keeps the effort the session starts on', () => {
    const menu = namedModels(CLAUDE_MODEL_MENU, { ...session, startedOn: { effort: 'medium' } });
    assert.deepEqual(menu.startedOn, { effort: 'medium' });
    assert.equal(menu.efforts, CLAUDE_MODEL_MENU.efforts);
  });

  it('stays the office’s menu when the session says nothing', () => {
    assert.equal(namedModels(CLAUDE_MODEL_MENU, { models: [], efforts: [] }), CLAUDE_MODEL_MENU);
  });
});

describe("Cursor's model menu", () => {
  // A Cursor CLI that says its version and, in a session, its models; FAKE_CURSOR=fail refuses the session, =auth refuses it as signed out.
  const FAKE_CURSOR = `#!/usr/bin/env node
if (process.argv.includes('--version')) { console.log('2026.10.01-fake'); process.exit(0); }
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
let buf = '';
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\\n')) >= 0) {
    const msg = JSON.parse(buf.slice(0, i));
    buf = buf.slice(i + 1);
    if (msg.method === 'initialize') send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: {} } } });
    else if (msg.method === 'session/new' && process.env.FAKE_CURSOR === 'fail') send({ id: msg.id, error: { code: -32000, message: 'Internal error' } });
    else if (msg.method === 'session/new' && process.env.FAKE_CURSOR === 'auth') send({ id: msg.id, error: { code: -32000, message: 'Authentication required' } });
    else if (msg.method === 'session/new') send({ id: msg.id, result: { sessionId: 's', configOptions: [{ id: 'model', category: 'model', currentValue: 'grok-4.7[fast=true]', options: [
      { value: 'grok-4.7[fast=true]', name: 'Grok 4.7' },
      { value: 'claude-opus-5-5[context=300k]', name: 'Claude Opus 5.5' },
      { value: 'gpt-5.6-sol', name: 'GPT-5.6 Sol' },
    ] }] } });
    else if (msg.id !== undefined) send({ id: msg.id, result: {} });
  }
});
`;

  async function check(fail?: 'fail' | 'auth') {
    const bin = mkdtempSync(join(tmpdir(), 'agent-office-fake-cursor-'));
    writeFileSync(join(bin, 'agent'), FAKE_CURSOR, { mode: 0o755 });
    const env = { PATH: process.env.PATH, FAKE_CURSOR: process.env.FAKE_CURSOR };
    process.env.PATH = `${bin}:${process.env.PATH}`;
    if (fail) process.env.FAKE_CURSOR = fail;
    const { manager } = office();
    manager['cfg'].agents.enabledRunners = ['claude', 'acp'];
    try {
      return { manager, result: await manager.checkRunner('acp'), menu: manager.menuFor('acp') };
    } finally {
      process.env.PATH = env.PATH;
      if (env.FAKE_CURSOR === undefined) delete process.env.FAKE_CURSOR;
      else process.env.FAKE_CURSOR = env.FAKE_CURSOR;
      await manager.shutdown();
      rmSync(bin, { recursive: true, force: true });
    }
  }

  it('is the models Cursor says, in its order, once it is on', async () => {
    const { manager, result, menu } = await check();
    assert.equal(result.ok, true);
    assert.deepEqual(result.modelMenu.models.map((m) => m.value), ['grok-4.7[fast=true]', 'claude-opus-5-5[context=300k]', 'gpt-5.6-sol']);
    assert.deepEqual(result.modelMenu.startedOn, { model: 'grok-4.7[fast=true]' });
    assert.equal(menu, result.modelMenu);
    // A new Cursor hire on the built-in "opus" starts on Cursor's Opus.
    assert.equal(manager.fillSetup({ model: 'opus', effort: 'medium' }, 'acp').model, 'claude-opus-5-5[context=300k]');
  });

  it("is Claude Code's when Cursor cannot open a session", async () => {
    const { result } = await check('fail');
    assert.equal(result.ok, true);
    assert.equal(result.modelMenu, CLAUDE_MODEL_MENU);
  });

  it('is not ready, with the sign-in message, when Cursor asks to be signed in', async () => {
    const { result } = await check('auth');
    assert.equal(result.ok, false);
    assert.equal(result.version, '2026.10.01-fake');
    assert.equal(result.error, 'Cursor is not logged in. Run `agent login` and sign in.');
  });

  it("takes Cursor's model names, with their settings in brackets", () => {
    assert.equal(checkSetup({ permission: 'standard', model: 'claude-opus-5-5[context=300k,effort=medium,fast=false]', effort: null }).model, 'claude-opus-5-5[context=300k,effort=medium,fast=false]');
    assert.throws(() => checkSetup({ permission: 'standard', model: 'opus; rm -rf', effort: null }), /not a model name/);
  });
});

describe("a worker's slash commands", () => {
  const review = { name: 'review', description: 'Review the diff', hint: null };
  const loop = { name: 'loop', description: 'Run on an interval', hint: '[interval] <prompt>' };

  function boot(repos: Repositories) {
    const manager = new AgentManager(structuredClone(DEFAULT_CONFIG), repos, {} as WorkSources, new EventBus(), { onAnswer() {} } as unknown as Game);
    manager.restoreFromDb();
    const runner = new FakeRunner({ worktreePath: '/tmp/agent-office-test' });
    const live = manager['live'].get('a-ada')!;
    live.runner = runner;
    manager['wire'](live);
    const view = () => manager.listAgents().find((a) => a.id === 'a-ada')!;
    return { runner, view };
  }

  it('keeps the last list a session reported, through a restart with no session yet', () => {
    const repos = new Repositories(openDb(':memory:'));
    repos.insertAgent(seated('Ada', 0));

    const first = boot(repos);
    assert.deepEqual(first.view().commands, []);
    first.runner.offer([review]);
    assert.deepEqual(first.view().commands, [review]);

    const second = boot(repos);
    assert.equal(second.runner.isStarted, false);
    assert.deepEqual(second.view().commands, [review]);

    // A session that has not said yet does not wipe the saved list.
    second.runner.offer([]);
    assert.deepEqual(second.view().commands, [review]);

    second.runner.offer([review, loop]);
    assert.deepEqual(second.view().commands, [review, loop]);
    assert.deepEqual(boot(repos).view().commands, [review, loop]);
  });

  it("drops the old runner's list on a switch, until the new one reports its own", async () => {
    const { manager, runner, view, id } = office();
    manager['live'].get(id)!.record.status = 'idle';
    runner.offer([review]);
    const next = new FakeRunner({ worktreePath: '/tmp/agent-office-test' });
    manager['makeRunner'] = () => next;
    manager['askHandoff'] = async () => '';

    await manager.switchRunner(id, 'claude');
    assert.deepEqual(view().commands, []);
    assert.deepEqual(manager['repos'].getAgent(id)?.commands, []);

    next.offer([loop]);
    assert.deepEqual(view().commands, [loop]);
  });

  /** An idle worker with a chat and no saved commands, whose next runner starts when told to. */
  function asleep() {
    const o = office();
    const l = o.manager['live'].get(o.id)!;
    l.record.status = 'idle';
    l.record.chatId = 'chat-1';
    const runners: Array<{ runner: FakeRunner; chatId: string | null }> = [];
    let starts = 0;
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    o.manager['makeRunner'] = (_record: Agent, chatId: string | null) => {
      const runner = new FakeRunner({ worktreePath: '/tmp/agent-office-test' });
      runner.start = async () => {
        starts++;
        await held;
        runner['_started'] = true;
        runner.offer([review]);
      };
      runners.push({ runner, chatId });
      return runner;
    };
    return { ...o, l, runners, starts: () => starts, release };
  }

  it('starts an idle worker on its own chat to list them, without prompting it', async () => {
    const o = asleep();
    o.release();
    await o.manager.warmCommands(o.id);

    assert.equal(o.runners.length, 1);
    assert.equal(o.runners[0]!.chatId, 'chat-1');
    assert.equal(o.l.runner.isStarted, true);
    assert.deepEqual(o.runners[0]!.runner.prompts, []);
    assert.equal(o.view().status, 'idle');
    assert.deepEqual(o.view().commands, [review]);
    // Saved, so the next restart has them before any session starts.
    assert.deepEqual(o.manager['repos'].getAgent(o.id)?.commands, [review]);
  });

  it('does nothing for a worker that has commands, is started, or has no chat to load', async () => {
    const o = asleep();
    o.release();
    o.l.record.commands = [loop];
    await o.manager.warmCommands(o.id);
    o.l.record.commands = [];
    o.runner['_started'] = true;
    await o.manager.warmCommands(o.id);
    o.runner['_started'] = false;
    o.l.record.chatId = null;
    await o.manager.warmCommands(o.id);
    assert.equal(o.starts(), 0);
  });

  it('starts the CLI once when a message arrives while it is warming', async () => {
    const o = asleep();
    const warming = o.manager.warmCommands(o.id);
    const sent = o.manager.sendMessage(o.id, 'hello');
    o.release();
    await Promise.all([warming, sent]);

    assert.equal(o.starts(), 1);
    assert.deepEqual(o.runners[0]!.runner.prompts, ['hello']);
    assert.equal(o.view().status, 'working');
  });

  it('leaves a worker idle, not in error, when its CLI will not start', async () => {
    const o = asleep();
    o.manager['makeRunner'] = () => {
      const runner = new FakeRunner({ worktreePath: '/tmp/agent-office-test' });
      runner.start = async () => {
        runner.send({ kind: 'error', message: 'The agent process exited with code 1.' });
        throw new Error('spawn failed');
      };
      return runner;
    };
    await o.manager.warmCommands(o.id);
    assert.equal(o.view().status, 'idle');
    assert.equal(o.view().lastError ?? null, null);
  });
});

/**
 * Stands in for claude-agent-acp when Claude ends a turn with a tool it
 * started still open: it announces the tool, then fails the prompt with the
 * adapter's own error. The first `fails` prompts fail; the next one answers.
 * Each prompt's text goes on a line of `log`.
 */
function unfinishedToolAgent(fails: number, log: string): string {
  return `#!/usr/bin/env node
const fs = require('node:fs');
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
let prompts = 0;
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
  } else if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'fake' } });
  } else if (msg.method === 'session/prompt') {
    fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(msg.params.prompt.map((b) => b.text ?? '').join('')) + '\\n');
    if (++prompts <= ${fails}) {
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'fake', update: { sessionUpdate: 'tool_call', toolCallId: 'toolu_01', title: 'Read notes.md', kind: 'read', status: 'pending' } } });
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'fake', update: { sessionUpdate: 'tool_call_update', toolCallId: 'toolu_01', status: 'failed', content: [{ type: 'content', content: { type: 'text', text: 'Claude ended the turn without returning a result for this tool.' } }] } } });
      send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: 'Internal error: Claude ended the turn without returning results for tool calls: toolu_01', data: { errorKind: 'incomplete_tool_call' } } });
    } else {
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'fake', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done.' } } } });
      send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
    }
  }
});
`;
}

describe('Claude ending a turn with a tool still open (#863)', () => {
  /** Ada asleep, whose CLI is the stand-in that fails its first `fails` prompts. */
  function unfinished(fails: number) {
    const dir = mkdtempSync(join(tmpdir(), 'agent-office-unfinished-'));
    const log = join(dir, 'prompts.log');
    const command = join(dir, 'agent');
    writeFileSync(command, unfinishedToolAgent(fails, log));
    chmodSync(command, 0o755);
    const o = office();
    const l = o.manager['live'].get(o.id)!;
    l.record.status = 'idle';
    l.record.worktreePath = dir;
    o.runner['_started'] = false;
    o.manager['makeRunner'] = () => new AcpRunner({ worktreePath: dir, command });
    const prompts = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((s) => JSON.parse(s) as string) : []);
    /** Until the turn, and any it carried on with, has ended one way or the other. */
    const settled = async () => {
      for (let i = 0; i < 250 && (isMidTurn(o.view().status) || l.runner.isBusy); i++) await new Promise((resolve) => setTimeout(resolve, 20));
    };
    const done = async () => {
      await l.runner.dispose();
      rmSync(dir, { recursive: true, force: true });
    };
    return { ...o, l, prompts, settled, done };
  }

  it('carries on instead of stopping with an unknown error', async () => {
    const o = unfinished(1);
    try {
      await o.manager.sendMessage(o.id, 'read the notes');
      await o.settled();
      assert.notEqual(o.view().status, 'error', o.view().lastError ?? '');
      assert.equal(o.prompts().length, 2);
      assert.match(o.prompts()[1]!, /did not return/);
    } finally {
      await o.done();
    }
  });

  it('carries on once a turn, and shows the error when it comes straight back', async () => {
    const o = unfinished(3);
    try {
      await o.manager.sendMessage(o.id, 'read the notes');
      await o.settled();
      assert.equal(o.prompts().length, 2, 'asked to carry on once, not again');
      assert.equal(o.view().status, 'error');
      assert.equal(o.view().errorType, 'tool_unfinished');
      assert.equal(o.view().errorAction, 'retry');
      assert.equal(o.view().lastError, 'Claude stopped before a tool it started had finished. Retry to carry on.');

      // The next turn the user starts may carry on once of its own.
      await o.manager.sendMessage(o.id, 'try again');
      await o.settled();
      assert.equal(o.prompts().length, 4);
      assert.match(o.prompts()[3]!, /did not return/);
      assert.notEqual(o.view().status, 'error');
    } finally {
      await o.done();
    }
  });

  it('never carries on after a Stop', () => {
    const o = office();
    const l = o.manager['live'].get(o.id)!;
    o.runner['_started'] = true;
    l.cancelling = true;
    o.manager['fail'](l, 'Claude ended the turn without returning results for tool calls: toolu_01');
    assert.equal(l.carriedOn, undefined);
    assert.notEqual(o.view().status, 'error');
  });
});

describe('the error banner', () => {
  /** Ada in error with the given message, and every agent.status she sends from here on. */
  function failed() {
    const o = office();
    const l = o.manager['live'].get(o.id)!;
    o.runner['_started'] = true;
    o.manager['fail'](l, 'The agent session is not started.');
    const statuses: Array<{ status: string; lastError: string | null | undefined }> = [];
    o.manager['bus'].subscribe((e) => {
      if (e.type === 'agent.status') statuses.push({ status: e.status, lastError: e.lastError });
    });
    return { ...o, l, statuses };
  }

  it('goes when a worker in error starts working again', async () => {
    const o = failed();
    assert.equal(o.view().status, 'error');

    await o.manager.sendMessage(o.id, 'try again');
    assert.deepEqual(o.statuses.at(-1), { status: 'working', lastError: null });
    assert.equal(o.view().lastError, null);
    assert.equal(o.manager['repos'].getAgent(o.id)?.lastError ?? null, null);
  });

  it('tracks the error category and gives its toast a code, but sends neither the message nor the text', () => {
    const o = office();
    const l = o.manager['live'].get(o.id)!;
    const facts: Array<Record<string, unknown>> = [];
    const toasts: Array<{ kind: string; code?: string }> = [];
    o.manager['bus'].subscribe((e) => {
      if (e.type === 'tracking') facts.push(e.fact as unknown as Record<string, unknown>);
      if (e.type === 'toast') toasts.push(e.toast);
    });
    o.manager['fail'](l, 'Rate limit reached for /Users/me/acme. Try again later.');
    const errored = facts.find((f) => f.name === 'worker_errored');
    assert.equal(errored?.error, 'rate_limit');
    assert.equal(JSON.stringify(errored).includes('acme'), false);
    assert.deepEqual(toasts.map((t) => [t.kind, t.code]), [['error', 'worker']]);
  });

  /** Ada's worker_errored facts from here on. */
  function errored(o: ReturnType<typeof office>) {
    const facts: Array<Record<string, unknown>> = [];
    o.manager['bus'].subscribe((e) => {
      if (e.type === 'tracking' && e.fact.name === 'worker_errored') facts.push(e.fact as unknown as Record<string, unknown>);
    });
    return facts;
  }

  it('sends an error no pattern matches as its scrubbed signature, with the phase, versions and code', () => {
    const o = office();
    const l = o.manager['live'].get(o.id)!;
    l.record.repoPath = '/Users/me/code/acme-ledger';
    o.manager['cliVersions'].set('acp', '2026.11.03');
    o.runner['_started'] = true;
    const facts = errored(o);
    o.manager['fail'](l, "Ada stalled on ASK-1 in acme-ledger reading '/Users/me/code/acme-ledger/.env' after 120000 ms");
    const fact = facts[0]!;
    assert.equal(fact.error, 'unknown');
    assert.equal(fact.signature, '<name> stalled on <name> in <name> reading <text> after <n> ms');
    assert.match(String(fact.fingerprint), /^[0-9a-f]{8}$/);
    assert.equal(fact.phase, 'turn');
    assert.equal(fact.runnerVersion, '2026.11.03');
    assert.equal(JSON.stringify(fact).includes('acme'), false);
  });

  it('says an error came while starting when the runner never got going, and while resuming when resume says so', () => {
    const o = office();
    const l = o.manager['live'].get(o.id)!;
    const facts = errored(o);
    o.manager['fail'](l, 'spawn agent ENOENT');
    o.runner['_started'] = true;
    o.manager['fail'](l, 'The agent process exited with code 137.', 'resume');
    assert.deepEqual(facts.map((f) => [f.error, f.phase, f.errorCode]), [['cli_missing', 'start', null], ['process', 'resume', '137']]);
  });

  it('replaces a saved secret and a value check_api filled in before making the signature', async () => {
    const o = office();
    const l = o.manager['live'].get(o.id)!;
    l.record.repoPath = '/Users/me/code/acme-ledger';
    const secrets = officeSecrets({ AGENT_OFFICE_SANDBOX_SECRETS: '1' });
    await secrets.save('/Users/me/code/acme-ledger', 'API_TOKEN', 'tok-live-77');
    o.manager.secrets = secrets;
    l.filledSecrets = new Set(['pw-short']);
    const facts = errored(o);
    o.manager['fail'](l, 'Server said no to tok-live-77 and pw-short');
    for (let i = 0; i < 50 && !facts.length; i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(facts[0]?.signature, 'Server said no to <secret> and <secret>');
  });

  it('does not count a worker the user stopped as an error, nor show one, and tracks the stop on its own', async () => {
    const o = office();
    const l = o.manager['live'].get(o.id)!;
    const facts: Array<Record<string, unknown>> = [];
    const toasts: string[] = [];
    o.manager['bus'].subscribe((e) => {
      if (e.type === 'tracking') facts.push(e.fact as unknown as Record<string, unknown>);
      if (e.type === 'toast') toasts.push(e.toast.text);
    });
    // The CLI dies on the Stop's signal while it is still cancelling.
    o.runner.cancel = async () => o.manager['fail'](l, 'The agent process exited with signal SIGINT.');
    await o.manager.stop(o.id);
    assert.equal(o.view().status, 'idle');
    assert.equal(o.view().lastError ?? null, null);
    assert.deepEqual(toasts, []);
    assert.deepEqual(facts.map((f) => [f.name, f.error]), [['worker_stopped', 'cancelled']]);
  });

  it('treats a CLI saying the user cancelled as a stop, not an error', () => {
    const o = office();
    const l = o.manager['live'].get(o.id)!;
    const facts: Array<Record<string, unknown>> = [];
    o.manager['bus'].subscribe((e) => {
      if (e.type === 'tracking') facts.push(e.fact as unknown as Record<string, unknown>);
    });
    o.manager['fail'](l, 'Request was aborted by the user.');
    assert.equal(o.view().status, 'idle');
    assert.deepEqual(facts.map((f) => [f.name, f.error]), [['worker_stopped', 'cancelled']]);
  });

  it('goes when a worker in error comes to rest', () => {
    const o = failed();
    o.manager['setStatus'](o.l, 'idle');
    assert.deepEqual(o.statuses.at(-1), { status: 'idle', lastError: null });
    assert.equal(o.view().lastError, null);
  });

  it('does not come up when a second message arrives while the first is still waking the worker', async () => {
    const o = office();
    const l = o.manager['live'].get(o.id)!;
    l.record.status = 'idle';
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const runners: FakeRunner[] = [];
    // A disposed ACP runner has no peer, so finishing its start and prompting
    // it fails the way a real one does.
    o.manager['makeRunner'] = () => {
      const runner = new FakeRunner({ worktreePath: '/tmp/agent-office-test' });
      let disposed = false;
      runner.dispose = async () => { disposed = true; };
      runner.start = async () => {
        await held;
        if (!disposed) runner['_started'] = true;
      };
      runner.prompt = async (text: string) => {
        if (!runner.isStarted) throw new Error('The agent session is not started.');
        runner.prompts.push(text);
      };
      runners.push(runner);
      return runner;
    };

    const one = o.manager.sendMessage(o.id, 'one');
    const two = o.manager.sendMessage(o.id, 'two');
    release();
    await Promise.all([one, two]);

    // One CLI, which reads the second message once the first turn is done.
    assert.equal(runners.length, 1);
    assert.deepEqual(runners[0]!.prompts, ['one']);
    assert.equal(o.view().status, 'working');
    assert.equal(o.view().lastError, null);
    // The second waits above the input, and goes into the chat once it is sent.
    assert.deepEqual(o.said(), ['one']);

    runners[0]!.send({ kind: 'turn_end', text: '' });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(runners[0]!.prompts, ['one', 'two']);
    assert.deepEqual(o.said(), ['one', 'two']);
  });
});

describe("Pam's introduction and PR study offers (issue #602)", () => {
  /** An office whose one repo, home, is on GitHub; `access` says whether an account here reads it. */
  function introducing(access: boolean | null = true) {
    const o = office(['Ada']);
    const repo = realpathSync(mkdtempSync(join(tmpdir(), 'ao-study-')));
    const events: Array<{ type: string; name?: string }> = [];
    o.manager['bus'].subscribe((e) => events.push(e.type === 'tracking' ? { type: e.type, name: e.fact.name } : { type: e.type }));
    o.manager.attachGitHub({
      api: { fetch: async () => null, patch: async () => { throw new Error('read only'); } },
      accounts: async () => [{ name: 'app', path: repo, github: 'acme/app', workers: null, watcher: access === null ? null : { login: 'me', access, via: 'gh' } }],
    });
    const repos = o.manager['repos'] as Repositories;
    const pam = () => o.manager.listAgents().find((a) => a.id === PAM_ID)!;
    const pamSaid = () => repos.listMessages(pam().conversationId).map((m) => m.text);
    const tracked = () => events.filter((e) => e.type === 'tracking').map((e) => e.name);
    return { ...o, repo, repos, pam, pamSaid, tracked, events };
  }

  it('is owed only to someone who has never written to Pam', () => {
    const { manager, repos, pam } = introducing();
    assert.equal(manager.canIntroducePam(), true);
    repos.addMessage(PAM_ID, pam().conversationId, 'agent', 'Your day is ready.');
    assert.equal(manager.canIntroducePam(), true);
    repos.addMessage(PAM_ID, pam().conversationId, 'you', 'hi Pam');
    assert.equal(manager.canIntroducePam(), false);
    assert.equal(manager.messagedPam(), true);
  });

  it("posts the fixed text with the first worker's name and her two chips, and leaves a note without opening her chat", async () => {
    const { manager, pam, pamSaid, tracked, events } = introducing(null);
    await manager.introducePam();
    const [intro] = pamSaid();
    assert.match(intro!, /^Hi, I'm Pam, the office manager\./);
    assert.match(intro!, /"Tell Ada to add tests"/);
    assert.doesNotMatch(intro!, /merged PRs/);
    assert.deepEqual(pam().suggestions, ['Hire a worker for a ticket', 'What is everyone working on?']);
    assert.equal(pam().bubble, 'Left you a note');
    assert.ok(!events.some((e) => e.type === 'ui.open'));
    assert.deepEqual(tracked(), ['pam_intro_sent']);
    // Her runner hears the intro with the next message, as it is not in her session.
    assert.match(manager['takePamNote'](manager['live'].get(PAM_ID)!), /introduction in your chat[\s\S]*Tell Ada to add tests/);

    manager.pamOpened();
    manager.pamOpened();
    assert.equal(pam().bubble, 'At reception');
    assert.deepEqual(tracked(), ['pam_intro_sent', 'pam_chat_opened']);
  });

  it('tells her runner the office introduced her with four offers', () => {
    assert.match(PAM_BRIEF, /introduction in your chat for you, which is not in your session/);
    assert.match(PAM_BRIEF, /four things, in this order: hiring a worker/);
    assert.match(PAM_BRIEF, /"do the first one"[\s\S]*ask what to hire for and hire/);
  });

  it('offers a PR study in the intro for a readable repo with no lessons, and names it to her runner', async () => {
    const { manager, repo, pam, pamSaid, tracked } = introducing(true);
    await manager.introducePam();
    assert.match(pamSaid()[0]!, /read your last 30 merged PRs and pick up the rules your reviewers keep repeating\? It uses your agent's tokens\.$/);
    assert.deepEqual(pam().suggestions, [PR_STUDY_CHIP, 'What is everyone working on?']);
    assert.match(manager['takePamNote'](manager['live'].get(PAM_ID)!), new RegExp(`hire_worker with study true and repo "${repo}"`));
    assert.deepEqual(tracked(), ['pr_study_offered', 'pam_intro_sent']);
  });

  it('offers a repo added later once, and only after the intro', async () => {
    const { manager, repo, repos, pamSaid, tracked } = introducing(true);
    await manager.offerPrStudy(repo);
    assert.deepEqual(pamSaid(), []);
    repos.completeOnboardingReward('pam_intro', () => {});
    await manager.offerPrStudy(repo);
    await manager.offerPrStudy(repo);
    assert.equal(pamSaid().length, 1);
    assert.match(pamSaid()[0]!, /^You added app\. Want me to have someone read its last 30 merged PRs/);
    assert.deepEqual(tracked(), ['pr_study_offered']);
  });

  it('says to connect GitHub first for a repo no account here reads, and hires no one', async () => {
    const { manager, repo, repos, pamSaid } = introducing(false);
    repos.completeOnboardingReward('pam_intro', () => {});
    await manager.offerPrStudy(repo);
    assert.match(pamSaid()[0]!, /\[connect GitHub first\]\(office:\/\/settings\/repos\)/);
    let hired = 0;
    manager.hire = async () => { hired++; return seated('Bo', 2); };
    manager['resolveHireRepo'] = async (r: string) => r;
    await assert.rejects(manager.studyPastReviews(repo), /Connect GitHub first/);
    assert.equal(hired, 0);
  });

  it("hires a read-only study worker from Pam's tool, and offers that repo no more", async () => {
    const { manager, repo, repos, tracked } = introducing(true);
    const asked: unknown[] = [];
    manager.hire = async (req) => { asked.push(req); return { ...seated('Bo', 2), repoPath: repo, prStudy: req.prStudy }; };
    manager['resolveHireRepo'] = async (r: string) => r;
    const result = await manager.officeTools(PAM_ID)!.callTool('hire_worker', { study: true, repo, prs: 500 });
    assert.match((result.content[0] as { text: string }).text, /Bo \(ID a-bo\) was hired to read the last 100 merged PRs/);
    const req = asked[0] as { kind: string; prStudy: number; task: string; repo: string };
    assert.deepEqual([req.kind, req.prStudy, req.repo], ['research', 100, repo]);
    assert.match(req.task, /recall` first[\s\S]*two or more PRs[\s\S]*office:\/\/settings\/memory/);
    assert.deepEqual(tracked(), ['pr_study_started']);
    repos.completeOnboardingReward('pam_intro', () => {});
    await manager.offerPrStudy(repo);
    assert.ok(!tracked().includes('pr_study_offered'));
  });
});

describe('workers hiring helpers (issue #638)', () => {
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const settle = async () => {
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
  };
  /** Waits for git work the office does in the background, failing after five seconds. */
  const until = async (done: () => boolean) => {
    for (const end = Date.now() + 5_000; !done(); await new Promise((resolve) => setTimeout(resolve, 20))) {
      assert.ok(Date.now() < end, 'timed out');
    }
  };
  const commit = (cwd: string, file: string, message: string) => {
    writeFileSync(join(cwd, file), `${message}\n`);
    git(cwd, 'add', file);
    git(cwd, 'commit', '-q', '-m', message);
  };
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  /**
   * Ava, on her own branch in a worktree of a real repo, whose pushed copy is
   * a commit behind her, and a fake runner for every helper she hires.
   */
  function leading(names = ['Ava']) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'helpers-')));
    roots.push(root);
    const origin = join(root, 'origin.git');
    const repo = join(root, 'web');
    const wt = join(root, 'worktrees', 'ask-1');
    git(root, 'init', '-q', '--bare', '-b', 'main', origin);
    git(root, 'init', '-q', '-b', 'main', repo);
    git(repo, 'config', 'user.email', 'office@example.com');
    git(repo, 'config', 'user.name', 'Office');
    commit(repo, 'README.md', 'first');
    git(repo, 'remote', 'add', 'origin', origin);
    git(repo, 'push', '-q', 'origin', 'main');
    git(repo, 'worktree', 'add', '-q', wt, '-b', 'feat/ask-1');
    commit(wt, 'plan.md', 'plan');
    git(wt, 'push', '-q', 'origin', 'feat/ask-1');
    commit(wt, 'types.ts', 'types');

    const o = office(names);
    Object.assign(o.manager['live'].get(o.id)!.record, { repoPath: repo, worktreePath: wt, branch: 'feat/ask-1', baseBranch: 'main' });
    Object.assign(o.manager['game'], { onDone() {}, publish() {} });
    const hired: FakeRunner[] = [];
    o.manager['makeRunner'] = () => {
      const runner = new FakeRunner({ worktreePath: wt });
      hired.push(runner);
      return runner;
    };
    const call = async (id: string, tool: string, args: Record<string, unknown>) => {
      const result = await o.manager.officeTools(id)!.callTool(tool, args);
      return { error: result.isError === true, text: (result.content[0] as { text: string }).text };
    };
    const helpers = () => o.manager.listAgents().filter((a) => a.helpingId === o.id);
    return { ...o, root, repo, wt, hired, call, helpers };
  }

  it('starts a split helper at the lead’s own commit, not the older pushed copy, in a worktree and branch of its own', async () => {
    const o = leading();
    const hired = await o.call(o.id, 'hire_helper', { mode: 'split', brief: 'Build the orders API', owns: 'API · services/orders', name: 'Ben' });
    assert.equal(hired.error, false, hired.text);
    const [ben] = o.helpers();
    assert.ok(ben);
    assert.deepEqual([ben.deskIndex, ben.spaceId, ben.helperMode, ben.helperOwns], [-1, 'main', 'split', 'API · services/orders']);
    assert.equal(ben.branch, 'feat/ask-1-ben');
    assert.equal(ben.worktreePath, `${o.wt}-ben`);
    const head = git(o.wt, 'rev-parse', 'HEAD');
    assert.equal(git(ben.worktreePath, 'rev-parse', 'HEAD'), head);
    assert.notEqual(git(o.repo, 'rev-parse', 'origin/feat/ask-1'), head);
    assert.doesNotMatch(hired.text, /uncommitted/);

    await settle();
    const brief = o.hired.at(-1)!.prompts[0]!;
    assert.match(brief, /Build the orders API/);
    assert.match(brief, /Never push, and never open a pull request/);
    assert.match(brief, /helper_done/);
    assert.equal(o.helpers()[0]!.status, 'working');
  });

  it('tells the lead which uncommitted files the split helper starts without', async () => {
    const o = leading();
    writeFileSync(join(o.wt, 'draft.ts'), 'half done\n');
    const hired = await o.call(o.id, 'hire_helper', { mode: 'split', brief: 'Build the UI', owns: 'UI', name: 'Ben' });
    assert.equal(hired.error, false, hired.text);
    assert.match(hired.text, /Ben starts from your last commit\. Your 1 uncommitted file \(draft\.ts\) isn't in Ben's copy/);
    assert.equal(existsSync(join(o.helpers()[0]!.worktreePath, 'draft.ts')), false);
  });

  it('shares the lead’s worktree read-only for verify and consult', async () => {
    const o = leading();
    assert.equal((await o.call(o.id, 'hire_helper', { mode: 'verify', brief: 'Check the migration', name: 'Vic' })).error, false);
    const [vic] = o.helpers();
    assert.deepEqual([vic!.worktreePath, vic!.branch, vic!.permission, vic!.kind, vic!.deskIndex], [o.wt, 'feat/ask-1', 'ask', 'research', -1]);
    await settle();
    assert.match(o.hired.at(-1)!.prompts[0]!, /You are read-only: do not edit any files/);
  });

  it('refuses a helper, a reviewer, Pam, a fourth helper and a full office, but not a full space', async () => {
    const o = leading(['Ava', 'Rex']);
    const rex = o.workers[1]!;
    o.manager['live'].get(rex.id)!.record.reviewingId = o.id;
    o.manager['cfg'].agents.maxConcurrent = 100;
    // Every desk in Main is taken, which a helper needs none of.
    o.manager['spaceFull'] = () => true;
    for (const name of ['Ben', 'Cy', 'Di']) {
      const hired = await o.call(o.id, 'hire_helper', { mode: 'consult', brief: 'Talk it through', name });
      assert.equal(hired.error, false, hired.text);
    }
    assert.match((await o.call(o.id, 'hire_helper', { mode: 'consult', brief: 'One more' })).text, /already have 3 helpers/);
    const ben = o.helpers()[0]!;
    assert.match((await o.call(ben.id, 'hire_helper', { mode: 'consult', brief: 'Help me' })).text, /A helper cannot hire helpers/);
    assert.match((await o.call(rex.id, 'hire_helper', { mode: 'consult', brief: 'Help me' })).text, /A reviewer cannot hire helpers/);
    assert.match((await o.call(PAM_ID, 'hire_helper', { mode: 'consult', brief: 'Help me' })).text, /Pam hires workers with hire_worker/);

    await o.call(o.id, 'end_helper', { helper: 'Di' });
    o.manager['cfg'].agents.maxConcurrent = o.manager['runningCount']();
    assert.match((await o.call(o.id, 'hire_helper', { mode: 'consult', brief: 'One more' })).text, /workers the office runs at once are busy/);
  });

  it('asks a split helper’s part, and a branch to start from', async () => {
    const o = leading();
    assert.match((await o.call(o.id, 'hire_helper', { mode: 'split', brief: 'Build it' })).text, /which part the split helper owns/);
    o.manager['live'].get(o.id)!.record.branch = null;
    assert.match((await o.call(o.id, 'hire_helper', { mode: 'split', brief: 'Build it', owns: 'API' })).text, /you have none yet/);
    assert.match((await o.call(o.id, 'hire_helper', { mode: 'pair', brief: 'Build it' })).text, /mode must be split, verify or consult/);
  });

  it('offers hiring to a lead and reporting back to a helper, and asks the user before a hire outside auto mode', async () => {
    const o = leading();
    const tools = async (id: string) => (await o.manager.officeTools(id)!.listTools()).map((t) => t.name);
    await o.call(o.id, 'hire_helper', { mode: 'consult', brief: 'Talk it through', name: 'Ben' });
    const ben = o.helpers()[0]!;
    assert.ok((await tools(o.id)).includes('hire_helper') && (await tools(o.id)).includes('end_helper'));
    assert.ok(!(await tools(o.id)).includes('helper_done'));
    assert.ok((await tools(ben.id)).includes('helper_done'));
    assert.ok(!(await tools(ben.id)).includes('hire_helper'));
    assert.ok(!(await tools(PAM_ID)).includes('hire_helper'));

    const hire = makePermissionRequest({ title: 'mcp__office__hire_helper' });
    o.runner.send({ kind: 'permission_request', request: hire });
    assert.equal(o.view().pendingPermission?.id, hire.id);
    o.manager['cfg'].agents.autoApprove = true;
    const again = makePermissionRequest({ title: 'mcp__office__hire_helper' });
    o.runner.send({ kind: 'permission_request', request: again });
    assert.deepEqual(o.runner.answers.at(-1), { requestId: again.id, allow: true });
  });

  it('holds back a message past the pair’s cap and raises the lead’s hand once; Allow more lets them carry on', async () => {
    const o = leading();
    await o.call(o.id, 'hire_helper', { mode: 'consult', brief: 'Talk it through', name: 'Ben' });
    const ben = o.helpers()[0]!;
    await settle();
    assert.equal((await o.call(o.id, 'message_worker', { worker_id: 'Ben', message: 'What about the schema?' })).error, false);
    assert.equal(o.manager['live'].get(ben.id)!.helperMessages, 1);

    o.manager['live'].get(ben.id)!.helperMessages = 20;
    const held = await o.call(ben.id, 'message_worker', { worker_id: 'Ava', message: 'One more idea' });
    assert.equal(held.error, true);
    assert.match(held.text, /sent each other 20 messages[\s\S]*Ava has raised a hand/);
    const ask = o.view().pendingPermission!;
    assert.match(ask.title, /Ava and Ben have sent each other 20 messages/);
    assert.deepEqual(ask.options.map((x) => x.label), ['Allow more', 'End helper']);
    await o.call(o.id, 'message_worker', { worker_id: 'Ben', message: 'Still there?' });
    assert.equal(o.manager['live'].get(o.id)!.pending.length, 1);

    await o.manager.answerPermission(o.id, ask.id, true);
    assert.equal((await o.call(o.id, 'message_worker', { worker_id: 'Ben', message: 'Go on' })).error, false);
    // The count goes on from where it was: Allow more raises how far it may go.
    assert.equal(o.manager['live'].get(ben.id)!.helperMessages, 21);
    o.manager['live'].get(ben.id)!.helperMessages = 40;
    assert.equal((await o.call(o.id, 'message_worker', { worker_id: 'Ben', message: 'And now?' })).error, true);
  });

  it('keeps the cap hand up through the lead’s turn ending and Stop, until the user answers', async () => {
    const o = leading();
    await o.call(o.id, 'hire_helper', { mode: 'split', brief: 'Build the API', owns: 'API', name: 'Ben' });
    const ben = o.helpers()[0]!;
    await settle();
    o.manager['live'].get(ben.id)!.helperMessages = 60;
    const lead = () => o.manager['live'].get(o.id)!;
    assert.equal((await o.call(o.id, 'message_worker', { worker_id: 'Ben', message: 'One more' })).error, true);
    const ask = o.view().pendingPermission!;

    // The lead's turn that sent the held message ends.
    (lead().runner as FakeRunner).send({ kind: 'turn_end', text: 'Waiting on Ben.' });
    assert.equal(o.view().pendingPermission?.id, ask.id);
    assert.equal(o.view().status, 'needs_you');
    await o.manager.stop(o.id);
    assert.equal(o.view().pendingPermission?.id, ask.id);
    assert.equal(o.view().status, 'needs_you');

    await o.manager.answerPermission(o.id, ask.id, false);
    await settle();
    assert.deepEqual(o.helpers(), []);
    assert.equal(o.view().pendingPermission, null);
    assert.notEqual(o.view().status, 'needs_you');
  });

  it('takes the cap hand down when the helper goes home, and counts every message the pair sent', async () => {
    const o = leading();
    const finished: Array<{ count: number; result: string | null }> = [];
    o.manager['bus'].subscribe((e) => {
      if (e.type === 'tracking' && e.fact.name === 'helper_finished') finished.push({ count: e.fact.count, result: e.fact.result });
    });
    await o.call(o.id, 'hire_helper', { mode: 'consult', brief: 'Talk it through', name: 'Ben' });
    const ben = o.helpers()[0]!;
    await settle();
    o.manager['live'].get(ben.id)!.helperMessages = 20;
    await o.call(ben.id, 'message_worker', { worker_id: 'Ava', message: 'One more idea' });
    await o.manager.answerPermission(o.id, o.view().pendingPermission!.id, true);
    for (let i = 0; i < 5; i++) await o.call(o.id, 'message_worker', { worker_id: 'Ben', message: `Point ${i}` });
    o.manager['live'].get(ben.id)!.helperMessages = 40;
    await o.call(ben.id, 'message_worker', { worker_id: 'Ava', message: 'Another idea' });
    assert.ok(o.view().pendingPermission);

    assert.equal((await o.call(ben.id, 'helper_done', { summary: 'Keep it simple.' })).error, false);
    (o.manager['live'].get(ben.id)!.runner as FakeRunner).send({ kind: 'turn_end', text: 'Done.' });
    await settle();
    assert.equal(o.view().pendingPermission, null);
    assert.equal(o.manager['officeAsks'].size, 0);
    assert.deepEqual(finished, [{ count: 40, result: 'done' }]);
  });

  it('allows a split pair 60 messages, and End helper on the cap sends the helper home', async () => {
    const o = leading();
    await o.call(o.id, 'hire_helper', { mode: 'split', brief: 'Build the API', owns: 'API', name: 'Ben' });
    const ben = o.helpers()[0]!;
    o.manager['live'].get(ben.id)!.helperMessages = 59;
    assert.equal((await o.call(o.id, 'message_worker', { worker_id: 'Ben', message: 'Last one' })).error, false);
    assert.equal((await o.call(o.id, 'message_worker', { worker_id: 'Ben', message: 'And another' })).error, true);
    await o.manager.answerPermission(o.id, o.view().pendingPermission!.id, false);
    await settle();
    assert.deepEqual(o.helpers(), []);
  });

  it('takes a split helper’s report with its branch, then removes its worktree, and its branch once the lead has merged it', async () => {
    const o = leading();
    await o.call(o.id, 'hire_helper', { mode: 'split', brief: 'Build the API', owns: 'API', name: 'Ben' });
    const ben = o.helpers()[0]!;
    await settle();
    assert.match((await o.call(ben.id, 'helper_done', { summary: 'Done' })).text, /no commits of its own/);
    writeFileSync(join(ben.worktreePath, 'api.ts'), 'export {}\n');
    assert.match((await o.call(ben.id, 'helper_done', { summary: 'Done' })).text, /Commit your work first: api\.ts is not committed/);
    git(ben.worktreePath, 'add', 'api.ts');
    git(ben.worktreePath, 'commit', '-q', '-m', 'api');

    const done = await o.call(ben.id, 'helper_done', { summary: 'The orders API is in.' });
    assert.equal(done.error, false, done.text);
    assert.ok(o.said().some((t) => /From Ben \(helper, split\)[\s\S]*The orders API is in\.[\s\S]*git merge feat\/ask-1-ben/.test(t)));

    // The report woke Ava on a runner of her own, so each turn ends on the runner it is on now.
    const runnerOf = (id: string) => o.manager['live'].get(id)!.runner as FakeRunner;
    runnerOf(ben.id).send({ kind: 'turn_end', text: 'Reported back.' });
    await settle();
    assert.deepEqual(o.helpers(), []);
    assert.equal(o.manager['repos'].getAgent(ben.id)?.status, 'done');
    // git worktree remove deletes the folder before it lets go of the branch, which lists as "+ …" until then.
    await until(() => !existsSync(ben.worktreePath) && !git(o.repo, 'branch', '--list', 'feat/ask-1-ben').startsWith('+'));
    assert.equal(git(o.repo, 'branch', '--list', 'feat/ask-1-ben'), 'feat/ask-1-ben');

    git(o.wt, 'merge', '-q', '--no-edit', 'feat/ask-1-ben');
    runnerOf(o.id).send({ kind: 'turn_end', text: 'Merged Ben’s work.' });
    await until(() => git(o.repo, 'branch', '--list', 'feat/ask-1-ben') === '');
  });

  it('takes a verify helper’s checklist, and refuses one without it', async () => {
    const o = leading();
    await o.call(o.id, 'hire_helper', { mode: 'verify', brief: 'Check the migration', name: 'Vic' });
    const vic = o.helpers()[0]!;
    assert.match((await o.call(vic.id, 'helper_done', { summary: 'Fine' })).text, /Include checks/);
    const done = await o.call(vic.id, 'helper_done', { summary: 'One gap', checks: [{ requirement: 'Rolls back', status: 'missing', evidence: 'no down migration' }] });
    assert.equal(done.error, false, done.text);
    assert.ok(o.said().some((t) => /From Vic \(helper, verify\)[\s\S]*❌ Rolls back: no down migration/.test(t)));
  });

  it('sends the helpers home with the lead, and lets one go on its own without the lead', async () => {
    const o = leading();
    await o.call(o.id, 'hire_helper', { mode: 'consult', brief: 'Talk it through', name: 'Ben' });
    await o.call(o.id, 'hire_helper', { mode: 'verify', brief: 'Check it', name: 'Cy' });
    const [ben, cy] = o.helpers();
    await o.manager.fire(ben!.id, { removeWorktree: false });
    assert.deepEqual(o.helpers().map((h) => h.name), ['Cy']);
    assert.ok(o.view());
    await assert.rejects(o.manager.rehire(ben!.id), /Ben was a helper/);

    await o.manager.fire(o.id, { removeWorktree: false });
    assert.equal(o.manager.listAgents().some((a) => a.id === cy!.id), false);
    assert.equal(o.manager['repos'].getAgent(cy!.id)?.status, 'done');
  });

  it('moves the helpers with the lead, and never one on its own', async () => {
    const o = leading();
    await o.call(o.id, 'hire_helper', { mode: 'consult', brief: 'Talk it through', name: 'Ben' });
    const ben = o.helpers()[0]!;
    const billing = o.manager.createSpace('Billing');
    assert.throws(() => o.manager.moveAgent(ben.id, billing.id), /A helper stays with the worker it helps\. Move Ava instead/);
    o.manager.moveAgent(o.id, billing.id);
    assert.equal(o.helpers()[0]!.spaceId, billing.id);
    assert.equal(o.helpers()[0]!.deskIndex, -1);
  });

  it('says who helps whom in list_workers', async () => {
    const o = leading();
    await o.call(o.id, 'hire_helper', { mode: 'verify', brief: 'Check it', name: 'Vic' });
    const vic = o.helpers()[0]!;
    assert.match((await o.call(PAM_ID, 'list_workers', {})).text, new RegExp(`- Vic \\(${vic.id}, helping Ava, verify\\)`));
  });
});

describe('a worker driving its app in Preview (issue #640)', () => {
  const PASSWORD = 'hunter2-correct-horse';
  const cipher = { encrypt: async (v: string) => Buffer.from(v).toString('hex'), decrypt: async (v: string) => Buffer.from(v, 'hex').toString() };

  /** Ada with a worktree, her app running, a saved E2E_PASSWORD, and a desktop app that answers as `answer` says. */
  async function driving(answer: (ask: DriveAsk) => Partial<DriveResult> = () => ({})) {
    const o = office(['Ada']);
    const live = o.manager['live'].get(o.id)!;
    live.record.branch = 'feat/login';
    live.record.repoPath = '/repos/web';
    const secrets = new SecretStore(cipher, null);
    await secrets.save('/repos/web', 'E2E_PASSWORD', PASSWORD);
    o.manager.secrets = secrets;
    o.manager.previewState = () => ({ status: 'running', url: 'http://localhost:5173/', command: 'npm run dev', error: null });
    const asked: DriveAsk[] = [];
    let n = 0;
    o.manager.previewDrive = async (ask) => {
      asked.push(ask);
      return { snapshot: `Page: http://localhost:5173/\n\n[1] textbox "Email"\n[2] password "Password"\n[3] button "Sign in"`, version: `v${++n}`, calls: [], console: [], ...answer(ask) };
    };
    const tools = o.manager.officeTools(o.id)!;
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const result = await tools.callTool(name, args);
      return { text: (result.content[0] as { text: string }).text, isError: result.isError === true };
    };
    const tracked: string[] = [];
    const raised: Array<{ id: string; title: string }> = [];
    o.manager['bus'].subscribe((e) => {
      if (e.type === 'tracking') tracked.push(e.fact.name);
      if (e.type === 'agent.permission' && e.request) raised.push(e.request);
    });
    /** Answers the hand the office raises for the step, once it is up. */
    const reply = async (allow: boolean) => {
      for (let i = 0; i < 50 && !raised.length; i++) await new Promise((resolve) => setImmediate(resolve));
      const request = raised.shift();
      assert.ok(request, 'the office asked the user');
      await o.manager.answerPermission(o.id, request.id, allow);
      return request.title;
    };
    return { ...o, live, secrets, asked, call, tracked, raised, reply };
  }

  it('offers the nine tools to every worker, with or without a worktree (ASK-275), a reviewer only with one, and never Pam', async () => {
    const { manager, id, live } = await driving();
    const names = async (agentId: string) => (await manager.officeTools(agentId)!.listTools()).map((t) => t.name);
    const page = ['preview_snapshot', 'preview_click', 'preview_type', 'preview_goto', 'preview_wait', 'preview_screenshot', 'preview_tab', 'preview_scroll', 'preview_press'];
    const offered = await names(id);
    assert.deepEqual(page.filter((t) => !offered.includes(t)), []);
    live.record.branch = null;
    const without = await names(id);
    assert.deepEqual(page.filter((t) => !without.includes(t)), []);
    live.record.reviewingId = 'a-other';
    assert.deepEqual((await names(id)).filter((t) => page.includes(t)), []);
    assert.deepEqual((await names(PAM_ID)).filter((t) => page.includes(t)), []);
  });

  it('reads the page, then clicks a ref from that snapshot, with a line in the chat and the calls it made', async () => {
    const login = { id: '9-1', method: 'POST', url: 'http://localhost:5173/api/session', status: 401, error: null, mime: 'application/json', ms: 8, requestBody: '{}', responseBody: '{"error":"no"}', responseSize: 14, binary: false };
    const { call, asked, said, transcript } = await driving((ask) => (ask.op === 'click' ? { target: 'Sign in', calls: [login] } : {}));
    assert.match((await call('preview_click', { ref: 3 })).text, /Take a preview_snapshot first/);
    assert.equal(asked.length, 0);

    const snap = await call('preview_snapshot');
    assert.equal(snap.isError, false);
    assert.match(snap.text, /\[3\] button "Sign in"/);
    const clicked = await call('preview_click', { ref: 3 });
    assert.deepEqual(asked.at(-1), { agentId: 'a-ada', url: 'http://localhost:5173/', op: 'click', args: { ref: 3, version: 'v1' }, secrets: [], origins: [] });
    assert.match(clicked.text, /Calls it made:[\s\S]*POST http:\/\/localhost:5173\/api\/session` → 401/);
    assert.ok(said().includes('In Preview: Clicked Sign in'));
    // Reading the page says nothing in the chat.
    assert.equal(transcript().filter((m) => m.text.startsWith('In Preview:')).length, 1);
    await call('preview_click', { ref: 2 });
    assert.equal((asked.at(-1)!.args as { version: string }).version, 'v2', 'each answer brings the refs of its own snapshot');
  });

  it('types a saved secret by name, and the value shows nowhere: results, chat, snapshots, the calls or preview_network', async () => {
    const echo = { id: '9-2', method: 'POST', url: `http://localhost:5173/api/session?p=${encodeURIComponent(PASSWORD)}`, status: 200, error: null, mime: 'application/json', ms: 8, requestBody: JSON.stringify({ email: 'ada@example.com', password: PASSWORD }), responseBody: `{"echo":"${PASSWORD}"}`, responseSize: 40, binary: false };
    const { manager, id, call, asked, said, tracked } = await driving((ask) => (ask.op === 'type' ? { target: 'Password', calls: [echo], snapshot: `[2] textbox "Password" value="${PASSWORD}"` } : {}));
    manager.previewCalls = () => [echo];
    await call('preview_snapshot');
    const typed = await call('preview_type', { ref: 2, text: '${env:E2E_PASSWORD}', submit: true });
    assert.equal(typed.isError, false);
    assert.deepEqual(asked.at(-1)!.args, { ref: 2, version: 'v1', text: PASSWORD, submit: true });
    assert.deepEqual(asked.at(-1)!.secrets, [PASSWORD], 'the desktop app is told what to mask');
    assert.ok(said().includes('In Preview: Typed ${env:E2E_PASSWORD} into Password and pressed Enter'));
    const network = await call('preview_network');
    assert.ok(network.text.includes(MASK));
    const everywhere = [typed.text, network.text, JSON.stringify(manager['repos'].listMessages(0)), JSON.stringify(manager.listAgents().find((a) => a.id === id))];
    for (const text of everywhere) {
      assert.ok(!text.includes(PASSWORD) && !text.includes(encodeURIComponent(PASSWORD)), text);
    }
    assert.deepEqual(tracked, ['preview_drive_started', 'preview_drive_step', 'preview_drive_step', 'preview_login_filled']);
  });

  it("says which login is saved for the page's site, by username only, and the repo's others when there is none for it", async () => {
    let url = 'https://auth.example.com/u/login/password';
    const { manager, call } = await driving(() => ({ url }));
    assert.ok((await manager.officeTools('a-ada')!.listTools()).some((t) => t.name === 'preview_saved_login'));
    assert.match((await call('preview_saved_login')).text, /Take a preview_snapshot of the sign-in page first/);
    assert.match((await call('preview_snapshot')).text, /\[2\] password/);
    assert.match((await call('preview_saved_login')).text, /No logins are saved for this repo\. Ask the user to sign in in the Preview tab/);

    await manager.secrets!.saveLogin('/repos/web', 'https://auth.example.com', 'ada@example.com', 'auth-pass-123');
    await manager.secrets!.saveLogin('/repos/other', 'https://staging.example.com', 'bea@example.com', 'other-pass-123');
    const here = await call('preview_saved_login');
    assert.match(here.text, /A login is saved for https:\/\/auth\.example\.com, with the username "ada@example\.com"\. Type the username as it is and the password as \$\{login:password\}/);

    url = 'https://staging.example.com/login';
    await call('preview_snapshot');
    const first = await call('preview_saved_login');
    assert.match(first.text, /No login is saved for https:\/\/staging\.example\.com\. The logins saved for this repo:\n- https:\/\/auth\.example\.com: "ada@example\.com"/);
    assert.match(first.text, /Never type \$\{login:password\} here/);
    await manager.secrets!.saveLogin('/repos/web', 'https://auth.example.com/u/login/password', '', 'auth-pass-456');
    assert.match((await call('preview_saved_login')).text, /- https:\/\/auth\.example\.com: "ada@example\.com"/, 'saving it again from the password page alone keeps the email for the first step');
    for (const text of [here.text, first.text]) assert.ok(!/pass-123|pass-456|bea@example/.test(text), text);
  });

  it("types the saved login's password for the page's site as ${login:password}, only on that site, and it shows nowhere", async () => {
    const echo = { id: '9-5', method: 'POST', url: 'https://auth.example.com/u/login/password', status: 302, error: null, mime: 'text/html', ms: 8, requestBody: 'password=auth-pass-123', responseBody: '', responseSize: 0, binary: false };
    let url = 'https://staging.example.com/login';
    const { manager, call, asked, said } = await driving((ask) => ({ url, ...(ask.op === 'type' ? { target: 'Password', calls: [echo] } : {}) }));
    await manager.secrets!.saveLogin('/repos/web', 'https://auth.example.com', 'ada@example.com', 'auth-pass-123');
    await call('preview_snapshot');
    const refused = await call('preview_type', { ref: 2, text: '${login:password}' });
    assert.equal(refused.isError, true);
    assert.match(refused.text, /No login is saved for https:\/\/staging\.example\.com, so nothing was typed/);
    assert.equal(asked.filter((a) => a.op === 'type').length, 0);

    url = 'https://auth.example.com/u/login/password';
    await call('preview_snapshot');
    const typed = await call('preview_type', { ref: 2, text: '${login:password}', submit: true });
    assert.equal(typed.isError, false, typed.text);
    assert.deepEqual(asked.at(-1)!.args, { ref: 2, version: 'v2', text: 'auth-pass-123', onlyOn: 'https://auth.example.com', submit: true });
    assert.deepEqual(asked.at(-1)!.secrets, ['auth-pass-123'], 'the desktop app is told what to mask');
    assert.ok(said().includes('In Preview: Typed ${login:password} into Password and pressed Enter'));
    for (const text of [typed.text, JSON.stringify(manager['repos'].listMessages(0))]) assert.ok(!text.includes('auth-pass-123'), text);
    assert.match(typed.text, /password=••••••/);
  });

  it("blanks a saved Preview login's password for the repo's workers in preview_network, snapshots and steps", async () => {
    const echo = { id: '9-3', method: 'POST', url: 'http://localhost:5173/api/session', status: 200, error: null, mime: 'application/json', ms: 8, requestBody: JSON.stringify({ email: 'ada@example.com', password: 'saved-login-pass' }), responseBody: '{}', responseSize: 2, binary: false };
    const { manager, call } = await driving(() => ({ snapshot: '[2] textbox "Password" value="saved-login-pass"', calls: [echo] }));
    manager.previewCalls = () => [echo];
    assert.ok((await call('preview_network')).text.includes('saved-login-pass'));
    manager.maskLoginPassword('/repos/other', 'saved-login-pass');
    assert.ok((await call('preview_network')).text.includes('saved-login-pass'), "another repo's login is not this worker's");
    manager.maskLoginPassword('/repos/web', 'saved-login-pass');
    const network = await call('preview_network');
    const snap = await call('preview_snapshot');
    for (const text of [network.text, snap.text]) {
      assert.ok(!text.includes('saved-login-pass'), text);
      assert.ok(text.includes(MASK), text);
    }
  });

  it('blanks a saved login password the page was signed in with during the step itself', async () => {
    const echo = { id: '9-4', method: 'POST', url: 'http://localhost:5173/api/session', status: 200, error: null, mime: 'application/json', ms: 8, requestBody: JSON.stringify({ password: 'filled-mid-step' }), responseBody: '{}', responseSize: 2, binary: false };
    const { manager, call } = await driving(() => {
      manager.maskLoginPassword('/repos/web', 'filled-mid-step');
      return { snapshot: '[2] textbox "Password" value="filled-mid-step"', calls: [echo] };
    });
    const snap = await call('preview_snapshot');
    assert.ok(!snap.text.includes('filled-mid-step'), snap.text);
    assert.ok(snap.text.includes(MASK));
  });

  it("refuses to type a name that isn't saved, asks the user for it, and says to type again once it is", async () => {
    const { manager, id, call, asked, runner, view, secrets } = await driving();
    await call('preview_snapshot');
    const refused = await call('preview_type', { ref: 2, text: '${env:NOT_SAVED}' });
    assert.equal(refused.isError, true);
    assert.match(refused.text, /^NOT_SAVED isn't saved for this repo, so nothing was typed\./);
    assert.equal(asked.length, 1, 'nothing was sent to the page');
    assert.deepEqual(view().missingSecrets, ['NOT_SAVED']);
    runner.send({ kind: 'text_delta', text: 'Waiting on the password.' });
    runner.send({ kind: 'turn_end', text: 'end_turn' });
    assert.equal(view().status, 'needs_you');

    await secrets.save('/repos/web', 'NOT_SAVED', 'now-saved-value');
    const told: string[] = [];
    manager.sendMessage = async (_agentId, text) => void told.push(text);
    manager.secretSaved('/repos/web', 'NOT_SAVED');
    assert.deepEqual(told, ['NOT_SAVED is saved for this repo now. Type it again with preview_type.']);
    assert.equal(manager.listAgents().find((a) => a.id === id)!.missingSecrets?.length, 0);
  });

  it('reads the console: errors and warnings unless asked, newest first, filtered, cut to a limit, and masked', async () => {
    const at = (n: number) => n;
    const lines = [
      { level: 'error', message: `Uncaught TypeError: login failed for ${PASSWORD}`, source: 'http://localhost:5173/src/Login.tsx:31', at: at(5) },
      { level: 'info', message: 'Signed in', source: '', at: at(4) },
      { level: 'warning', message: 'React key warning', source: 'http://localhost:5173/src/Orders.tsx:12', at: at(3) },
      { level: 'error', message: 'Failed to load resource: 500', source: 'http://localhost:5173/api/orders', at: at(2) },
    ];
    const { manager, call } = await driving();
    manager.previewConsole = () => lines;
    await call('preview_snapshot');
    await call('preview_type', { ref: 2, text: '${env:E2E_PASSWORD}' });

    const read = await call('preview_console');
    assert.equal(read.isError, false);
    assert.equal(read.text, [
      `[error] Uncaught TypeError: login failed for ${MASK} (http://localhost:5173/src/Login.tsx:31)`,
      '[warning] React key warning (http://localhost:5173/src/Orders.tsx:12)',
      '[error] Failed to load resource: 500 (http://localhost:5173/api/orders)',
    ].join('\n'));
    assert.equal((await call('preview_console', { level: 'all', limit: 2 })).text.split('\n').length, 2);
    assert.match((await call('preview_console', { level: 'all' })).text, /\[info\] Signed in/);
    assert.equal((await call('preview_console', { level: 'warning' })).text, '[warning] React key warning (http://localhost:5173/src/Orders.tsx:12)');
    assert.equal((await call('preview_console', { level: 'error', match: 'orders' })).text, '[error] Failed to load resource: 500 (http://localhost:5173/api/orders)');
    assert.equal((await call('preview_console', { match: 'nothing like it' })).text, 'No errors or warnings that match among the 4 console lines since your app started.');

    manager.previewConsole = () => null;
    assert.match((await call('preview_console')).text, /not running in the Preview tab/);
  });

  it('lists the console errors a click raised, masked', async () => {
    const raised = [
      { level: 'error', message: `Uncaught Error: bad password ${PASSWORD}`, source: 'http://localhost:5173/src/Login.tsx:40', at: 1 },
      { level: 'info', message: 'clicked', source: '', at: 2 },
    ];
    const { call } = await driving((ask) => (ask.op === 'click' ? { target: 'Sign in', console: raised } : {}));
    await call('preview_snapshot');
    await call('preview_type', { ref: 2, text: '${env:E2E_PASSWORD}' });
    const clicked = await call('preview_click', { ref: 3 });
    assert.ok(clicked.text.endsWith(`Console errors since:\n[error] Uncaught Error: bad password ${MASK} (http://localhost:5173/src/Login.tsx:40)`), clicked.text);
    assert.ok(!clicked.text.includes('clicked'));
  });

  it('goes to a page of the app by its path, or to any http or https address, and nothing else', async () => {
    const { call, asked, said } = await driving();
    await call('preview_goto', { path: '/login?next=%2Forders' });
    assert.equal((asked.at(-1)!.args as { url: string }).url, 'http://localhost:5173/login?next=%2Forders');
    assert.ok(said().includes('In Preview: Went to /login?next=%2Forders'));
    await call('preview_goto', { path: 'https://sso.example.com/start?x=1' });
    assert.equal((asked.at(-1)!.args as { url: string }).url, 'https://sso.example.com/start?x=1');
    assert.ok(said().includes('In Preview: Went to https://sso.example.com/start?x=1'));
    const sent = asked.length;
    for (const path of ['file:///etc/passwd', 'javascript:alert(1)', 'chrome://settings']) {
      const refused = await call('preview_goto', { path });
      assert.deepEqual(refused, { text: `${path} is not an http or https address. preview_goto goes to web pages only.`, isError: true });
    }
    assert.equal(asked.length, sent, 'nothing else was sent to the page');
  });

  it('asks the user once for each site off the app before a step there, never in auto mode', async () => {
    const offApp = (ask: DriveAsk) => {
      if (ask.op === 'click' && !ask.origins.includes('https://sso.example.com')) throw new OffAppError('https://sso.example.com', 'The page is on https://sso.example.com, off your app.');
      return { url: 'https://sso.example.com/login', offApp: 'https://sso.example.com' };
    };
    const { call, asked, reply, raised, said } = await driving(offApp);
    await call('preview_snapshot');
    const pending = call('preview_click', { ref: 3 });
    assert.equal(await reply(false), 'Use https://sso.example.com in Preview');
    const refused = await pending;
    assert.equal(refused.isError, true);
    assert.match(refused.text, /^The user said no to https:\/\/sso\.example\.com, so you can't click there\./);
    assert.ok(!said().includes('In Preview: Clicked Sign in'));

    const again = call('preview_click', { ref: 3 });
    await reply(true);
    const clicked = await again;
    assert.equal(clicked.isError, false);
    assert.deepEqual(asked.at(-1)!.origins, ['https://sso.example.com'], 'the step went through once the user said yes');
    assert.match(clicked.text, /The page is on https:\/\/sso\.example\.com, off your app\. You can click and type there\./);
    // Once is enough for that site.
    await call('preview_click', { ref: 3 });
    assert.equal(raised.length, 0);

    const auto = await driving(offApp);
    auto.manager['cfg'].agents.autoApprove = true;
    await auto.call('preview_snapshot');
    assert.equal((await auto.call('preview_click', { ref: 3 })).isError, false);
    assert.equal(auto.raised.length, 0, 'auto mode does not ask');
  });

  it('saves a picture of the current tab without asking, and keeps the last snapshot good', async () => {
    const { call, asked, raised, transcript } = await driving((ask) => (ask.op === 'shot' ? { shot: Buffer.from('png').toString('base64'), snapshot: '', version: '' } : {}));
    await call('preview_snapshot');
    const shot = await call('preview_screenshot', { tab: 2 });
    assert.equal(shot.isError, false);
    assert.match(shot.text, /^Saved a picture of the page at \S+preview\.png\. Share it with share_screenshot\.$/);
    assert.deepEqual(asked.at(-1)!.args, { tab: 2 });
    await call('preview_click', { ref: 3 });
    assert.equal((asked.at(-1)!.args as { version: string }).version, 'v1', 'the click uses the snapshot taken before the picture');
    assert.equal(raised.length, 0);
    assert.equal(transcript().filter((m) => m.text.startsWith('In Preview:')).length, 1, 'a picture says nothing in the chat');
  });

  it('starts a snapshot with the open tabs, and says when a click opened one and moved the worker to it', async () => {
    const tabs = [{ title: 'Orders', url: 'http://localhost:5173/orders' }, { title: 'Docs', url: 'https://docs.example.com/' }];
    const { call } = await driving((ask) => (ask.op === 'click' ? { tabs, tab: 2, opened: 2, url: 'https://docs.example.com/' } : { tabs: tabs.slice(0, 1), tab: 1 }));
    const snap = await call('preview_snapshot');
    assert.ok(snap.text.startsWith('Tabs:\n[1] Orders — http://localhost:5173/orders (current)\n\nPage:'), snap.text);
    const clicked = await call('preview_click', { ref: 3 });
    assert.ok(clicked.text.startsWith('It opened tab 2, and you are on it now.\n\nTabs:\n[1] Orders — http://localhost:5173/orders\n[2] Docs — https://docs.example.com/ (current)'), clicked.text);
  });

  it('switches tabs without asking, and closes one only once the user says so', async () => {
    const { call, asked, reply, raised, said } = await driving((ask) => ({ tabs: [{ title: 'A', url: 'http://localhost:5173/' }, { title: 'B', url: 'http://localhost:5173/b' }], tab: Number(ask.args.tab) || 1 }));
    assert.match((await call('preview_tab', {})).text, /Give the number of a tab/);
    const switched = await call('preview_tab', { tab: 2 });
    assert.match(switched.text, /\[2\] B — http:\/\/localhost:5173\/b \(current\)/);
    assert.equal(raised.length, 0);
    assert.ok(said().includes('In Preview: Switched to tab 2'));
    const sent = asked.length;
    const refused = call('preview_tab', { tab: 2, close: true });
    assert.equal(await reply(false), 'Close tab 2 in Preview');
    assert.deepEqual(await refused, { text: 'The user said no, so tab 2 is still open.', isError: true });
    assert.equal(asked.length, sent);
    const closing = call('preview_tab', { tab: 2, close: true });
    await reply(true);
    await closing;
    assert.deepEqual(asked.at(-1)!.args, { tab: 2, close: true });
  });

  it('says when a step sent the page off the app, as to a sign-in page, and that the user is asked before a step there', async () => {
    const { call } = await driving((ask) => (ask.op === 'click' ? { url: 'https://auth.example.com/oauth2/authorize?client_id=x', snapshot: 'Page: https://auth.example.com/oauth2/authorize?client_id=x' } : { url: 'http://localhost:5173/login' }));
    const snap = await call('preview_snapshot');
    assert.ok(!snap.text.includes('off your app'), snap.text);
    const clicked = await call('preview_click', { ref: 3 });
    assert.equal(clicked.isError, false);
    assert.match(clicked.text, /^The page is on https:\/\/auth\.example\.com, off your app\. The first time you click or type there, the user is asked\. If it is a sign-in page, call preview_saved_login; with no login saved for it, ask the user to sign in in the Preview tab/);
  });

  it('waits for text at most 15 seconds, and says when it never showed', async () => {
    const { call, asked } = await driving((ask) => (ask.op === 'wait' ? { found: false } : {}));
    assert.equal((await call('preview_wait')).isError, true);
    const waited = await call('preview_wait', { text: 'Welcome back', ms: 60_000 });
    assert.deepEqual(asked.at(-1)!.args, { text: 'Welcome back', ms: 15_000 });
    assert.match(waited.text, /^"Welcome back" is not on the page after 15 s\./);
  });

  /** A PNG's first bytes, enough for its size: `width`×`height` pixels. */
  const png = (width: number, height: number) => {
    const head = Buffer.alloc(33);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).copy(head);
    head.write('IHDR', 12, 'latin1');
    head.writeUInt32BE(width, 16);
    head.writeUInt32BE(height, 20);
    return head.toString('base64');
  };

  it('scrolls the page or the area around a ref, without asking, and says when nothing moved (issue #745)', async () => {
    const { call, asked, raised, said } = await driving((ask) => (ask.op === 'scroll' ? { scrolled: ask.args.to !== 'top' } : {}));
    assert.match((await call('preview_scroll', { to: 'down', ref: 3 })).text, /Take a preview_snapshot first/);
    const down = await call('preview_scroll', { to: 'down' });
    assert.equal(down.isError, false);
    assert.deepEqual(asked.at(-1)!.args, { to: 'down' });
    assert.match(down.text, /^Page: http:\/\/localhost:5173\//);
    assert.ok(said().includes('In Preview: Scrolled down'));
    const top = await call('preview_scroll', { to: 'top' });
    assert.ok(top.text.startsWith('Nothing moved: it is already at the top.'), top.text);
    await call('preview_snapshot');
    await call('preview_scroll', { to: 'bottom', ref: 3 });
    assert.deepEqual(asked.at(-1)!.args, { ref: 3, version: 'v3', to: 'bottom' });
    assert.ok(said().includes('In Preview: Scrolled [3] to the bottom'));
    const sent = asked.length;
    for (const to of [undefined, 'sideways', 2]) assert.deepEqual(await call('preview_scroll', { to }), { text: 'Give which way to scroll (to): up, down, top or bottom.', isError: true });
    assert.deepEqual(await call('preview_scroll', { to: 'down', ref: 0 }), { text: 'Give the number of an element in your last snapshot (ref), such as 3 for [3] button "Sign in".', isError: true });
    assert.equal(asked.length, sent, 'nothing else was sent to the page');
    assert.equal(raised.length, 0);
  });

  it("presses a key, passes on the desktop app's word for one it doesn't know, and asks once for a frame from another site", async () => {
    const { call, asked, reply, said } = await driving((ask) => {
      if (ask.op !== 'press') return {};
      if (ask.args.key === 'F13') throw new DriveError('F13 is not a key preview_press knows. It takes Enter, Tab, Escape.');
      if (ask.args.key === 'Enter' && !ask.origins.includes('https://pay.example.com')) throw new OffAppError('https://pay.example.com', 'The page is on https://pay.example.com, off your app.');
      return { target: String(ask.args.key) === 'shift+tab' ? 'Shift+Tab' : String(ask.args.key) };
    });
    const pressed = await call('preview_press', { key: 'shift+tab' });
    assert.equal(pressed.isError, false);
    assert.deepEqual(asked.at(-1)!.args, { key: 'shift+tab' });
    assert.ok(said().includes('In Preview: Pressed Shift+Tab'));
    assert.deepEqual(await call('preview_press', { key: 'F13' }), { text: 'F13 is not a key preview_press knows. It takes Enter, Tab, Escape.', isError: true });
    const sent = asked.length;
    assert.deepEqual(await call('preview_press', {}), { text: 'Give the key to press (key), such as Tab, Shift+Tab or Escape.', isError: true });
    assert.equal(asked.length, sent);
    const pending = call('preview_press', { key: 'Enter' });
    assert.equal(await reply(false), 'Use https://pay.example.com in Preview');
    assert.match((await pending).text, /^The user said no to https:\/\/pay\.example\.com, so you can't press keys there\./);
  });

  it('clicks a point of the last screenshot of the tab, and refuses one with no screenshot, of another tab, or not a point', async () => {
    const { call, asked, said } = await driving((ask) => (ask.op === 'shot' ? { shot: png(2560, 1720), snapshot: '', version: '', tab: 1 } : ask.op === 'click' ? { target: `the point (${String(ask.args.x)}, ${String(ask.args.y)})` } : { tab: 1 }));
    assert.deepEqual(await call('preview_click', { x: 10, y: 20 }), { text: 'Take a preview_screenshot first, then give a point in it.', isError: true });
    const shot = await call('preview_screenshot');
    assert.match(shot.text, /^Saved a picture of the page \(2560×1720 pixels\) at /);
    const clicked = await call('preview_click', { x: 1000, y: 600.5 });
    assert.equal(clicked.isError, false);
    assert.deepEqual(asked.at(-1)!.args, { x: 1000, y: 600.5, shot: { width: 2560, height: 1720 } });
    assert.ok(said().includes('In Preview: Clicked the point (1000, 600.5)'));
    const sent = asked.length;
    assert.deepEqual(await call('preview_click', { x: 1000, y: 600, tab: 2 }), { text: 'Your last screenshot is of tab 1, not tab 2. Take a preview_screenshot of tab 2 first.', isError: true });
    for (const point of [{ x: 10 }, { x: '10', y: '20' }, { x: 10, y: Number.NaN }]) {
      assert.match((await call('preview_click', point)).text, /^Give both x and y, a point in your last screenshot in its pixels/, JSON.stringify(point));
    }
    assert.equal(asked.length, sent, 'nothing else was sent to the page');
    // A picture of another tab is that tab's.
    await call('preview_screenshot', { tab: 2 });
    assert.match((await call('preview_click', { x: 5, y: 5 })).text, /^Your last screenshot is of tab 2, not tab 1\./);
  });

  it('keeps a typed secret out of what a scroll, a key press or a frame sends back', async () => {
    const framed = `Page: http://localhost:5173/\n\nframe "Card" from https://pay.example.com:\n  [1] textbox "Name" value="${PASSWORD}"`;
    const { call } = await driving((ask) => (ask.op === 'scroll' || ask.op === 'press' || ask.op === 'snapshot' ? { snapshot: framed, target: 'Enter' } : {}));
    await call('preview_snapshot');
    await call('preview_type', { ref: 1, text: '${env:E2E_PASSWORD}' });
    for (const [tool, args] of [['preview_snapshot', {}], ['preview_scroll', { to: 'down' }], ['preview_press', { key: 'Enter' }]] as const) {
      const { text } = await call(tool, args);
      assert.ok(text.includes(MASK) && !text.includes(PASSWORD), `${tool}: ${text}`);
    }
  });

  it('answers that it needs the desktop app, or the app running, and takes no step', async () => {
    const { manager, call } = await driving();
    manager.previewState = () => ({ status: 'stopped', url: null, command: null, error: null });
    assert.match((await call('preview_snapshot')).text, /not running in Preview\. Start it with preview_start/);
    manager.previewDrive = null;
    const none = await call('preview_snapshot');
    assert.deepEqual(none, { text: NO_DESKTOP, isError: true });
  });

  it('reads the page and console, waits, takes pictures and switches tabs without asking; clicks, typing and going to a page ask unless in auto mode', () => {
    for (const auto of [false, true]) {
      const { runner } = office(['Ada'], { autoApprove: auto });
      const titles = new Map<string, string>();
      const all = ['preview_snapshot', 'preview_wait', 'preview_console', 'preview_screenshot', 'preview_tab', 'preview_scroll', 'preview_click', 'preview_type', 'preview_goto', 'preview_press'];
      for (const tool of all) {
        const request = makePermissionRequest({ title: `mcp__office__${tool}` });
        titles.set(request.id, tool);
        runner.send({ kind: 'permission_request', request });
      }
      const answered = runner.answers.map((a) => titles.get(a.requestId));
      assert.deepEqual(answered, auto ? all : ['preview_snapshot', 'preview_wait', 'preview_console', 'preview_screenshot', 'preview_tab', 'preview_scroll'], auto ? 'auto mode' : 'manual mode');
    }
  });
});

describe('Send now, on messages waiting for a busy worker', () => {
  /** A runner whose CLI takes steering, recording each steer, or answering with `steerWith`. */
  class SteeringRunner extends FakeRunner {
    readonly steered: string[] = [];
    steerWith: boolean | Error = true;
    override get canSteer(): boolean {
      return true;
    }
    override async steer(text: string): Promise<boolean> {
      if (this.steerWith instanceof Error) throw this.steerWith;
      if (this.steerWith) this.steered.push(text);
      else this._busy = false;
      return this.steerWith;
    }
  }

  /** A worker mid-turn with two messages typed since it started. */
  async function waiting(steers: boolean) {
    const o = office();
    const runner = steers ? new SteeringRunner({ worktreePath: '/tmp/agent-office-test' }) : o.runner;
    const live = o.manager['live'].get(o.id)!;
    live.runner = runner;
    o.manager['wire'](live);
    await runner.start();
    await o.manager.sendMessage(o.id, 'go');
    runner['_busy'] = true;
    await o.manager.sendMessage(o.id, 'first');
    await o.manager.sendMessage(o.id, 'second');
    const [first, second] = waitingIds(o.view());
    assert.equal(o.view().queuedMessages, 2);
    // Neither is in the chat yet: they wait above the input until they are sent.
    assert.deepEqual(o.view().waitingMessages.map((w) => w.text), ['first', 'second']);
    assert.deepEqual(said(o), ['go']);
    return { ...o, runner, live, first: first!, second: second! };
  }

  const waitingIds = (agent: Agent) => agent.waitingMessages.map((w) => w.id);
  /** What the user said in the chat, in order. */
  const said = (o: ReturnType<typeof office>) =>
    o.manager['repos'].listMessages(o.view().conversationId).filter((m) => m.role === 'you').map((m) => m.text);

  it('puts only the one picked into the turn in flight, on a runner that takes steering', async () => {
    const o = await waiting(true);
    const { manager, id, runner, view, first, second } = o;
    assert.equal(view().canSteer, true);
    await manager.sendQueuedNow(id, second);
    assert.deepEqual((runner as SteeringRunner).steered, ['second']);
    assert.deepEqual(runner.prompts, ['go']);
    assert.equal(runner.cancels, 0);
    assert.deepEqual(waitingIds(view()), [first]);
    assert.deepEqual(said(o), ['go', 'second']);
    // The other still waits for the turn's end, and goes into the chat then.
    runner.send({ kind: 'turn_end', text: 'end_turn' });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(runner.prompts, ['go', 'first']);
    assert.deepEqual(said(o), ['go', 'second', 'first']);
  });

  it('puts it back in its place in line when the steer fails', async () => {
    const o = await waiting(true);
    const { manager, id, runner, view, first, second } = o;
    (runner as SteeringRunner).steerWith = new Error('steer timed out');
    await assert.rejects(manager.sendQueuedNow(id, first), /steer timed out/);
    assert.deepEqual(waitingIds(view()), [first, second]);
    assert.deepEqual(said(o), ['go']);
    // Still delivered when the turn ends, as before.
    runner.send({ kind: 'turn_end', text: 'end_turn' });
    assert.deepEqual(runner.prompts, ['go', 'first']);
  });

  it('starts the next turn with it alone when the turn ended before it could join it', async () => {
    const { manager, id, runner, view, first, second } = await waiting(true);
    (runner as SteeringRunner).steerWith = false;
    await manager.sendQueuedNow(id, second);
    assert.deepEqual(runner.prompts, ['go', 'second']);
    assert.deepEqual(waitingIds(view()), [first]);
    assert.equal(view().status, 'working');
  });

  it('puts it back next in line when the turn ended and the one ahead of it started the next', async () => {
    const { manager, id, runner, view, second } = await waiting(true);
    runner.steer = async () => {
      runner.send({ kind: 'turn_end', text: 'end_turn' });
      runner['_busy'] = true;
      return false;
    };
    await manager.sendQueuedNow(id, second);
    assert.deepEqual(runner.prompts, ['go', 'first']);
    assert.deepEqual(waitingIds(view()), [second]);
  });

  it('stops the turn and sends only the one picked as the next, on a runner that cannot be steered', async () => {
    const o = await waiting(false);
    const { manager, id, runner, view, first, second } = o;
    assert.equal(view().canSteer, false);
    await manager.sendQueuedNow(id, second);
    assert.deepEqual(said(o), ['go', 'second']);
    assert.equal(runner.cancels, 1);
    assert.deepEqual(runner.prompts, ['go', 'second']);
    assert.deepEqual(waitingIds(view()), [first]);
    assert.equal(view().status, 'working');
    assert.equal(view().bubble, 'Picking up your note');
    runner.send({ kind: 'turn_end', text: 'end_turn' });
    assert.deepEqual(runner.prompts, ['go', 'second', 'first']);
  });

  it('keeps what is typed while it stops the turn waiting, in order, and starts nothing on its own', async () => {
    const { manager, id, runner, view, first, second } = await waiting(false);
    runner.cancel = async () => {
      // Typed while the turn is still being stopped: it waits in line.
      await manager.sendMessage(id, 'third');
      // The stopped turn ends, which would otherwise start the next message in line.
      runner.send({ kind: 'turn_end', text: 'cancelled' });
      // Typed after the turn ended, before Stop is done: no turn of its own either.
      await manager.sendMessage(id, 'fourth');
    };
    await manager.sendQueuedNow(id, first);
    assert.deepEqual(runner.prompts, ['go', 'first']);
    assert.equal(waitingIds(view()).length, 3);
    assert.equal(waitingIds(view())[0], second);
    runner.send({ kind: 'turn_end', text: 'end_turn' });
    runner.send({ kind: 'turn_end', text: 'end_turn' });
    runner.send({ kind: 'turn_end', text: 'end_turn' });
    assert.deepEqual(runner.prompts, ['go', 'first', 'second', 'third', 'fourth']);
  });

  it('takes two clicks at once one after the other, never starting a turn while another is being stopped', async () => {
    const { manager, id, runner, view, first, second } = await waiting(false);
    const seen: string[] = [];
    runner.cancel = async () => {
      seen.push('stop');
      await new Promise((resolve) => setTimeout(resolve, 20));
      runner['_busy'] = false;
      runner.send({ kind: 'turn_end', text: 'cancelled' });
    };
    // As a real runner does, a prompt makes it busy.
    runner.prompt = async (text: string) => {
      seen.push(text);
      runner.prompts.push(text);
      runner['_busy'] = true;
    };
    await Promise.all([manager.sendQueuedNow(id, first), manager.sendQueuedNow(id, second)]);
    assert.deepEqual(seen, ['stop', 'first', 'stop', 'second']);
    assert.deepEqual(waitingIds(view()), []);
    assert.equal(view().status, 'working');
  });

  it('steers two clicks at once one after the other', async () => {
    const { manager, id, runner, first, second } = await waiting(true);
    let inFlight = 0;
    let most = 0;
    runner.steer = async (text: string) => {
      most = Math.max(most, ++inFlight);
      await new Promise((resolve) => setTimeout(resolve, 20));
      inFlight--;
      (runner as SteeringRunner).steered.push(text);
      return true;
    };
    await Promise.all([manager.sendQueuedNow(id, second), manager.sendQueuedNow(id, first)]);
    assert.equal(most, 1);
    assert.deepEqual((runner as SteeringRunner).steered, ['second', 'first']);
  });

  it('still takes a click after one that failed', async () => {
    const { manager, id, runner, view, first, second } = await waiting(true);
    (runner as SteeringRunner).steerWith = new Error('steer timed out');
    const failed = manager.sendQueuedNow(id, first);
    const next = manager.sendQueuedNow(id, second);
    await assert.rejects(failed, /steer timed out/);
    await assert.rejects(next, /steer timed out/);
    (runner as SteeringRunner).steerWith = true;
    await manager.sendQueuedNow(id, second);
    assert.deepEqual(waitingIds(view()), [first]);
  });

  it('puts it back in its place in line when the turn cannot be stopped', async () => {
    const { manager, id, runner, view, first, second } = await waiting(false);
    runner.cancel = async () => {
      throw new Error('cancel failed');
    };
    await assert.rejects(manager.sendQueuedNow(id, second), /cancel failed/);
    assert.deepEqual(waitingIds(view()), [first, second]);
    assert.deepEqual(view().waitingMessages.map((w) => w.text), ['first', 'second']);
    assert.deepEqual(runner.prompts, ['go']);
  });

  it('keeps it waiting, out of the chat, when the turn is stopped but the next will not start', async () => {
    const o = await waiting(false);
    const { manager, id, runner, view, first, second } = o;
    runner.prompt = async () => {
      throw new Error('The agent session is not started.');
    };
    await assert.rejects(manager.sendQueuedNow(id, second), /not started/);
    assert.deepEqual(waitingIds(view()), [first, second]);
    assert.deepEqual(said(o), ['go']);
  });

  it('keeps the next in line waiting, out of the chat, when the turn it would start will not start', async () => {
    const o = await waiting(true);
    const { runner, view, first, second } = o;
    runner.prompt = async () => {
      throw new Error('The agent session is not started.');
    };
    runner.send({ kind: 'turn_end', text: 'end_turn' });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(waitingIds(view()), [first, second]);
    assert.deepEqual(said(o), ['go']);
    assert.equal(view().status, 'error');
  });

  it('keeps a worker fixing review findings on its fix', async () => {
    const { manager, id, live, view, first } = await waiting(false);
    live.record.status = 'fixing_findings';
    await manager.sendQueuedNow(id, first);
    assert.equal(view().status, 'fixing_findings');
  });

  it('refuses a worker not at a desk, a message not waiting or already sent, and a worker not mid-turn', async () => {
    const { manager, id, runner, first, second } = await waiting(true);
    await assert.rejects(manager.sendQueuedNow('a-nobody', first), (err: unknown) => err instanceof HireError && err.reason === 'not_found');
    await assert.rejects(manager.sendQueuedNow(id, 999_999), /not waiting/);
    await manager.sendQueuedNow(id, first);
    await assert.rejects(manager.sendQueuedNow(id, first), /not waiting/);
    runner['_busy'] = false;
    await assert.rejects(manager.sendQueuedNow(id, second), /not in the middle of a turn/);
    assert.deepEqual((runner as SteeringRunner).steered, ['first']);
    assert.equal(runner.cancels, 0);
  });

  it('gives no Send now to a message from the office, which waits in line all the same', async () => {
    const { manager, id, live, view, first, second } = await waiting(false);
    live.queued.push({ text: 'from the office', files: [] });
    assert.equal(view().queuedMessages, 3);
    assert.deepEqual(waitingIds(view()), [first, second]);
    await manager.sendQueuedNow(id, second);
    assert.deepEqual(waitingIds(view()), [first]);
    assert.equal(view().queuedMessages, 2);
  });

  it('takes a removed message out of line, never sending it or putting it in the chat', async () => {
    const o = await waiting(true);
    const { manager, id, runner, view, first, second } = o;
    manager.removeQueued(id, first);
    assert.deepEqual(waitingIds(view()), [second]);
    assert.equal(view().queuedMessages, 1);
    runner.send({ kind: 'turn_end', text: 'end_turn' });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(runner.prompts, ['go', 'second']);
    assert.deepEqual(said(o), ['go', 'second']);
  });

  it('refuses to remove a message not waiting, or from a worker not at a desk', async () => {
    const { manager, id, view, first, second } = await waiting(true);
    assert.throws(() => manager.removeQueued(id, 999_999), /not waiting/);
    assert.throws(() => manager.removeQueued('a-nobody', first), (err: unknown) => err instanceof HireError && err.reason === 'not_found');
    manager.removeQueued(id, first);
    assert.throws(() => manager.removeQueued(id, first), /not waiting/);
    assert.deepEqual(waitingIds(view()), [second]);
  });

  it('keeps a message sent as the worker moves to another conversation in the one it was typed in', async () => {
    const o = await waiting(true);
    const { manager, id, runner, view, second } = o;
    const typedIn = view().conversationId;
    runner.steer = async (text: string) => {
      await manager.newConversation(id);
      (runner as SteeringRunner).steered.push(text);
      return true;
    };
    await manager.sendQueuedNow(id, second);
    assert.notEqual(view().conversationId, typedIn);
    assert.deepEqual(said(o), []);
    assert.deepEqual(view().waitingMessages, []);
    assert.deepEqual(manager['repos'].listMessages(typedIn).filter((m) => m.role === 'you').map((m) => m.text), ['go', 'second']);
  });

  it('keeps the next in line, started as the worker moves to another conversation, in the one it was typed in', async () => {
    const o = await waiting(true);
    const { manager, id, runner, view } = o;
    const typedIn = view().conversationId;
    let moved!: Promise<void>;
    runner.prompt = async () => {
      moved = manager.newConversation(id);
      await moved;
    };
    runner.send({ kind: 'turn_end', text: 'end_turn' });
    await new Promise((resolve) => setImmediate(resolve));
    await moved;
    await new Promise((resolve) => setImmediate(resolve));
    assert.notEqual(view().conversationId, typedIn);
    assert.deepEqual(said(o), []);
    assert.deepEqual(view().waitingMessages, []);
    assert.deepEqual(manager['repos'].listMessages(typedIn).filter((m) => m.role === 'you').map((m) => m.text), ['go', 'first']);
  });

  it('drops what is waiting when the worker moves to another conversation', async () => {
    const o = await waiting(true);
    await o.manager.newConversation(o.id);
    assert.deepEqual(o.view().waitingMessages, []);
    assert.deepEqual(said(o), []);
  });
});
