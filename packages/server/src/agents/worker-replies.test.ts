import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { Agent, RunnerMode } from '../protocol.js';
import type { RunnerEvent } from './events.js';
import type { PromptFile, RunnerOptions } from './runner.js';

const home = mkdtempSync(join(tmpdir(), 'agent-office-worker-replies-'));
mkdirSync(join(home, 'home'));
process.env.AGENT_OFFICE_HOME = join(home, 'state');
process.env.HOME = join(home, 'home');
delete process.env.AGENT_OFFICE_CONFIG;
const { EventBus } = await import('../bus.js');
const { DEFAULT_CONFIG } = await import('../config.js');
const { openDb, Repositories } = await import('../db/index.js');
const { AgentManager, PAM_ID } = await import('./manager.js');
const { BaseRunner } = await import('./runner.js');
const { INTER_WORKER_LIMITS } = await import('../protocol.js');

after(() => rmSync(home, { recursive: true, force: true }));

class FakeRunner extends BaseRunner {
  readonly mode: RunnerMode = 'acp';
  readonly prompts: string[] = [];
  constructor(opts: RunnerOptions) {
    super(opts);
    this._started = true;
  }
  send(event: RunnerEvent): void {
    this._busy = event.kind !== 'turn_end' && event.kind !== 'error';
    this.emit(event);
  }
  override async start(): Promise<void> {
    this._started = true;
  }
  override async prompt(text: string, _files: PromptFile[] = []): Promise<void> {
    this.prompts.push(text);
  }
  override async cancel(): Promise<void> {}
  override async dispose(): Promise<void> {}
  override async answerPermission(): Promise<void> {}
  override async answerQuestion(): Promise<void> {}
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
    worktreePath: join(home, 'worktree'),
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

function office() {
  const repos = new Repositories(openDb(':memory:'));
  const manager = new AgentManager(structuredClone(DEFAULT_CONFIG), repos, {} as never, new EventBus(), { onAnswer() {} } as never);
  for (const [i, name] of ['Ivo', 'Dee'].entries()) repos.insertAgent(seated(name, i));
  manager.restoreFromDb();
  const worker = (id: string) => {
    const live = manager['live'].get(id)!;
    const runner = new FakeRunner({ worktreePath: live.record.worktreePath });
    live.runner = runner;
    manager['wire'](live);
    return { id, runner, live, view: () => manager.listAgents().find((a) => a.id === id)! };
  };
  const message = (from: string, to: string, text: string) => manager.officeTools(from)!.callTool('message_worker', { worker_id: to, message: text });
  const tellPam = (text: string) => manager.officeTools('a-ivo')!.callTool('tell_pam', { message: text });
  return { manager, pam: worker(PAM_ID), ivo: worker('a-ivo'), dee: worker('a-dee'), message, tellPam };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

function answer(runner: FakeRunner, text: string): void {
  runner.send({ kind: 'text_delta', text });
  runner.send({ kind: 'turn_end', text: 'end_turn' });
}

describe('a worker answering a message from another worker', () => {
  it('is told how to reply to the sender', async () => {
    const { dee, message } = office();
    await message('a-ivo', 'Dee', 'Which port?');
    assert.match(dee.runner.prompts[0]!, /To reply, use the office message_worker tool with worker_id a-ivo\./);
    await message(PAM_ID, 'Dee', 'Which port?');
    assert.match(dee.runner.prompts[1]!, /To reply, use the office tell_pam tool\./);
  });

  it('has an answer given only in its chat passed back to the sender, once', async () => {
    const { ivo, dee, message } = office();
    await message('a-ivo', 'Dee', 'Which port?');
    answer(dee.runner, 'Port 4318.');
    await settle();
    assert.equal(ivo.runner.prompts.length, 1);
    assert.match(ivo.runner.prompts[0]!, /From Dee \(their reply, passed on by the office\):\*\*\n\nPort 4318\./);
    assert.doesNotMatch(ivo.runner.prompts[0]!, /To reply/);

    answer(ivo.runner, 'Thanks.');
    await settle();
    assert.equal(dee.runner.prompts.length, 1);
  });

  it('is not passed back again when it replied with a tool', async () => {
    const { ivo, dee, message } = office();
    await message('a-ivo', 'Dee', 'Which port?');
    await message('a-dee', 'Ivo', 'Port 4318.');
    answer(dee.runner, 'Told Ivo.');
    await settle();
    assert.equal(ivo.runner.prompts.length, 1);
    assert.match(ivo.runner.prompts[0]!, /Port 4318\./);
  });

  it('does not ask for an answer back when it replied with a tool', async () => {
    const { ivo, dee, message } = office();
    await message('a-ivo', 'Dee', 'Which port?');
    await message('a-dee', 'Ivo', 'Port 4318.');
    assert.doesNotMatch(ivo.runner.prompts[0]!, /To reply/);
    answer(dee.runner, 'Told Ivo.');
    answer(ivo.runner, 'Thanks, Dee.');
    await settle();
    assert.equal(dee.runner.prompts.length, 1);
  });

  it('gets its answer back when it replied with a question of its own', async () => {
    const { ivo, dee, message } = office();
    await message('a-ivo', 'Dee', 'Which port is the API on?');
    await message('a-dee', 'Ivo', 'Do you mean the development or production API?');
    assert.match(ivo.runner.prompts[0]!, /To reply, use the office message_worker tool with worker_id a-dee\./);
    answer(dee.runner, 'Asked Ivo.');
    answer(ivo.runner, 'The development API.');
    await settle();
    assert.equal(dee.runner.prompts.length, 2);
    assert.match(dee.runner.prompts[1]!, /From Ivo \(their reply, passed on by the office\)[\s\S]*The development API\./);

    answer(dee.runner, 'Port 4318.');
    await settle();
    assert.equal(ivo.runner.prompts.length, 2);
    assert.match(ivo.runner.prompts[1]!, /From Dee \(their reply, passed on by the office\)[\s\S]*Port 4318\./);
    answer(ivo.runner, 'Thanks.');
    await settle();
    assert.equal(dee.runner.prompts.length, 2);
  });

  it('gets its answer back when its chat answer was a question', async () => {
    const { ivo, dee, message } = office();
    await message('a-ivo', 'Dee', 'Which port is the API on?');
    answer(dee.runner, 'Do you mean the development or production API?');
    await settle();
    assert.match(ivo.runner.prompts[0]!, /To reply/);
    answer(ivo.runner, 'The development API.');
    await settle();
    assert.equal(dee.runner.prompts.length, 2);
    assert.match(dee.runner.prompts[1]!, /The development API\./);

    answer(dee.runner, 'Port 4318.');
    await settle();
    assert.equal(ivo.runner.prompts.length, 2);
    assert.match(ivo.runner.prompts[1]!, /Port 4318\./);
    answer(ivo.runner, 'Thanks.');
    await settle();
    assert.equal(dee.runner.prompts.length, 2);
  });

  it('is passed back after the turn that read the message, when it was busy', async () => {
    const { ivo, dee, message } = office();
    dee.runner.send({ kind: 'text_delta', text: 'Working on the ticket.' });
    await message('a-ivo', 'Dee', 'Which port?');
    dee.runner.send({ kind: 'turn_end', text: 'end_turn' });
    await settle();
    assert.equal(ivo.runner.prompts.length, 0);
    assert.equal(dee.runner.prompts.length, 1);

    answer(dee.runner, 'Port 4318.');
    await settle();
    assert.equal(ivo.runner.prompts.length, 1);
    assert.match(ivo.runner.prompts[0]!, /Port 4318\./);
  });

  it('is passed back after the office carries on from a tool that did not return', async () => {
    const { ivo, dee, message } = office();
    await message('a-ivo', 'Dee', 'Which port?');
    dee.runner.send({ kind: 'error', message: 'Claude ended the turn without returning results for tool calls toolu_1' });
    await settle();
    assert.equal(dee.runner.prompts.length, 2);
    assert.match(dee.runner.prompts[1]!, /did not return/);

    answer(dee.runner, 'Port 4318.');
    await settle();
    assert.equal(ivo.runner.prompts.length, 1);
    assert.match(ivo.runner.prompts[0]!, /Port 4318\./);
  });

  it('is held back when the worker is at its message rate limit, and counts toward it', async () => {
    const { manager, ivo, dee, message } = office();
    await message('a-ivo', 'Dee', 'Which port?');
    dee.live.interWorkerMessages = Array.from({ length: INTER_WORKER_LIMITS.rateLimit }, () => Date.now());
    answer(dee.runner, 'Port 4318.');
    await settle();
    assert.equal(ivo.runner.prompts.length, 0);
    assert.ok(manager['repos'].listMessages(0).some((m) => m.text === 'Could not pass your reply on to Ivo: rate limit reached.'));

    dee.live.interWorkerMessages = [];
    await message('a-ivo', 'Dee', 'And the host?');
    answer(dee.runner, 'localhost.');
    await settle();
    assert.equal(ivo.runner.prompts.length, 1);
    assert.equal(dee.live.interWorkerMessages.length, 1);
  });

  it('is passed back after Retry following a connection error', async () => {
    const { manager, ivo, dee, message } = office();
    await message('a-ivo', 'Dee', 'Which port?');
    dee.runner.send({ kind: 'error', message: 'Connection error: socket hang up' });
    await settle();
    assert.equal(dee.view().status, 'error');
    const retried = new FakeRunner({ worktreePath: dee.live.record.worktreePath });
    manager['makeRunner'] = () => retried;
    await manager.resume('a-dee');
    assert.equal(retried.prompts.length, 1);

    answer(retried, 'Port 4318.');
    await settle();
    assert.equal(ivo.runner.prompts.length, 1);
    assert.match(ivo.runner.prompts[0]!, /Port 4318\./);
  });

  it('reaches the worker when Pam answers its message in her chat', async () => {
    const { pam, ivo, tellPam } = office();
    await tellPam('Which repo is the API in?');
    assert.match(pam.runner.prompts.at(-1)!, /To reply, use the office message_worker tool with worker_id a-ivo\./);
    answer(pam.runner, 'It is in acme/api.');
    await settle();
    assert.equal(ivo.runner.prompts.length, 1);
    assert.match(ivo.runner.prompts[0]!, /From Pam \(their reply, passed on by the office\)[\s\S]*acme\/api/);
  });

  it('is not passed on twice when Pam replies with message_worker', async () => {
    const { pam, ivo, message, tellPam } = office();
    await tellPam('Which repo is the API in?');
    await message(PAM_ID, 'Ivo', 'acme/api');
    answer(pam.runner, 'Told Ivo.');
    await settle();
    assert.equal(ivo.runner.prompts.length, 1);
  });

  it('is not passed on for a hire request, which Pam answers to the user', async () => {
    const { manager, pam, ivo } = office();
    await manager.officeTools('a-ivo')!.callTool('request_hire', { task: 'Fix the API' });
    assert.doesNotMatch(pam.runner.prompts.at(-1)!, /To reply/);
    answer(pam.runner, 'QUESTION:\nWhich repo?\n(A) api');
    await settle();
    assert.equal(ivo.runner.prompts.length, 0);
  });

  it('still passes the answer on when the worker asks for a hire first', async () => {
    const { manager, pam, ivo, message } = office();
    await message(PAM_ID, 'Ivo', 'How is it going?');
    await manager.officeTools('a-ivo')!.callTool('request_hire', { task: 'Fix the API' });
    const asked = pam.runner.prompts.length;
    answer(ivo.runner, 'Nearly done.');
    await settle();
    assert.equal(pam.runner.prompts.length, asked + 1);
    assert.match(pam.runner.prompts.at(-1)!, /From Ivo \(their reply, passed on by the office\)[\s\S]*Nearly done\./);
  });

  it('is held back past a lead and helper’s cap, and the lead raises a hand', async () => {
    const { ivo, dee, message } = office();
    dee.live.record.helpingId = 'a-ivo';
    dee.live.record.helperMode = 'consult';
    dee.live.helperAllowance = 1;
    assert.equal((await message('a-ivo', 'Dee', 'Which port?')).isError, undefined);
    answer(dee.runner, 'Port 4318.');
    await settle();
    assert.equal(ivo.runner.prompts.length, 0);
    assert.equal(dee.live.helperMessages, 1);
    assert.match(ivo.view().pendingPermission!.title, /Ivo and Dee have sent each other 1 messages/);
    assert.match(ivo.view().pendingPermission!.detail ?? '', /Port 4318\./);
  });
});
