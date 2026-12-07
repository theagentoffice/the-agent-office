import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { Agent, RunnerMode } from '../protocol.js';
import type { RunnerEvent } from './events.js';
import type { PromptFile, RunnerOptions } from './runner.js';

// A hire writes notes into the state folder, which is read once on import, so
// these tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-repo-switch-'));
process.env.AGENT_OFFICE_HOME = home;
delete process.env.AGENT_OFFICE_CONFIG;
const { EventBus } = await import('../bus.js');
const { DEFAULT_CONFIG } = await import('../config.js');
const { openDb, Repositories } = await import('../db/index.js');
const { AgentManager, HireError } = await import('./manager.js');
const { BaseRunner } = await import('./runner.js');
const { planWorktree } = await import('../git/worktree.js');
const { nextStep } = await import('../sources/work-source.js');

after(() => rmSync(home, { recursive: true, force: true }));

class FakeRunner extends BaseRunner {
  readonly mode: RunnerMode = 'acp';
  readonly prompts: string[] = [];
  constructor(opts: RunnerOptions) {
    super(opts);
    // Started already, so a message never swaps it for a real CLI runner.
    this._started = true;
  }
  /** Sends an event, as a real runner does. */
  send(event: RunnerEvent): void {
    this._busy = event.kind !== 'turn_end';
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

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8' }).trim();
const gitRepo = (name: string): string => {
  const path = join(home, 'repos', name);
  execFileSync('git', ['init', '-q', '-b', 'main', path]);
  git(path, 'commit', '-q', '--allow-empty', '-m', 'init');
  return path;
};
const web = gitRepo('web');
const api = gitRepo('api');
const jobs = gitRepo('jobs');
git(jobs, 'branch', '-m', 'main', 'trunk');

interface Built { chatId: string | null; runner: FakeRunner }

function office() {
  const repos = new Repositories(openDb(':memory:'));
  const cfg = structuredClone(DEFAULT_CONFIG);
  // Known already, so a hire neither scans folders nor adds them to the list.
  cfg.repos.roots = [];
  cfg.repos.known = [web, api, jobs].map((path) => ({ path, baseBranch: path === jobs ? 'trunk' : 'main' }));
  cfg.worktrees.root = mkdtempSync(join(home, 'worktrees-'));
  const manager = new AgentManager(cfg, repos, { all: () => [] } as never, new EventBus(), { onHire() {} } as never);
  const built: Built[] = [];
  manager['makeRunner'] = (record: Agent, chatId: string | null) => {
    const runner = new FakeRunner({ worktreePath: record.worktreePath, chatId });
    built.push({ chatId, runner });
    return runner;
  };
  manager['userMcp'].release = async () => {};
  const toasts: string[] = [];
  manager['bus'].subscribe((e) => {
    if (e.type === 'toast') toasts.push(e.toast.text);
  });
  return { manager, repos, built, toasts };
}

// Each hire's own task, so no two share a branch name in a repo.
let hires = 0;

/** Hired in web with `extra` beside it, and its first turn over. */
async function hired(o: ReturnType<typeof office>, extra: string[]) {
  const agent = await o.manager.hire({ task: `Fix the totals ${++hires}`, kind: 'ask', repo: web, extraRepos: extra });
  const l = o.manager['live'].get(agent.id)!;
  const runner = () => o.built.at(-1)!.runner;
  const finish = (text: string) => {
    runner().send({ kind: 'text_delta', text });
    runner().send({ kind: 'turn_end', text: 'end_turn' });
  };
  const view = () => o.manager.listAgents().find((a) => a.id === agent.id)!;
  return { id: agent.id, l, runner, finish, view };
}

/** Hired in web with api beside it, its plan approved, and its first turn on it over. */
async function working(o: ReturnType<typeof office>) {
  const w = await hired(o, [api]);
  w.finish('START_WORK: fix the totals');
  await o.manager.startWork(w.id);
  w.runner().send({ kind: 'turn_end', text: 'end_turn' });
  w.l.record.chatId = 'chat-1';
  const ask = (args: Record<string, unknown>) => o.manager.officeTools(w.id)!.callTool('request_repo_switch', args);
  return { ...w, ask };
}

/** Puts a plain folder where the worker's worktree in `repo` would go, so making it fails. */
async function blockWorktree(o: ReturnType<typeof office>, record: Agent, repo: string): Promise<string> {
  const path = planWorktree(o.manager['cfg'], { repoPath: repo, ...(await o.manager['worktreeName'](record)), baseBranch: 'main' }).worktreePath;
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, 'in-the-way.txt'), 'x');
  return path;
}

const text = (result: { content: Array<{ type: string; text?: string }> }) => result.content.map((c) => c.text ?? '').join('');
const refused = (pattern: RegExp) => (err: Error) => err instanceof HireError && pattern.test(err.message);
const branches = (repo: string) => git(repo, 'branch', '--format=%(refname:short)').split('\n');

describe("a plan's REPO: line", () => {
  const o0 = office();

  it('is explained in the brief of a worker that reads other repos, and only then', async () => {
    const o = office();
    const { runner } = await hired(o, [api]);
    assert.match(runner().prompts[0]!, /add\s+`REPO: <path or folder name>` to your plan/);
    const alone = await o.manager.hire({ task: `Fix the totals ${++hires}`, kind: 'ask', repo: web });
    assert.ok(alone);
    assert.doesNotMatch(o.built.at(-1)!.runner.prompts[0]!, /REPO:/);
  });

  it('makes the worktree in the repo it names, off that repo\'s base branch, and the old repo becomes an extra', async () => {
    const o = office();
    const { id, l, runner, finish, view } = await hired(o, [api, jobs]);
    finish('START_WORK: fix the totals\nREPO: jobs');
    assert.equal(view().workPlan, 'fix the totals');
    assert.equal(view().workSetup?.repo, jobs);

    await o.manager.startWork(id);
    assert.equal(l.record.repoPath, jobs);
    assert.equal(l.record.baseBranch, 'trunk');
    assert.deepEqual(l.record.extraRepos, [web, api]);
    assert.ok(existsSync(l.record.worktreePath));
    assert.ok(branches(jobs).includes(l.record.branch!));
    assert.ok(!branches(web).includes(l.record.branch!));
    const saved = o.repos.getAgent(id)!;
    assert.equal(saved.repoPath, jobs);
    assert.deepEqual(saved.extraRepos, [web, api]);
    assert.match(runner().prompts[0]!, /request_repo_switch/, 'told how to move again');
  });

  it('naming a repo the worker does not read changes nothing, and the user and the worker are told', async () => {
    const o = office();
    const { id, l, runner, finish, view } = await hired(o, [api]);
    finish('START_WORK: fix the totals\nREPO: billing');
    assert.equal(view().workPlan, 'fix the totals');
    assert.equal(view().workSetup?.repo, undefined);
    assert.ok(o.toasts.some((t) => /plan named a repo it does not read: billing is not one of web and api, so the work stays in web/.test(t)));

    await o.manager.startWork(id);
    assert.equal(l.record.repoPath, web);
    assert.ok(branches(web).includes(l.record.branch!));
    assert.match(runner().prompts[0]!, /^The REPO: line in your plan named billing is not one of web and api/);
  });

  it('keeps the plan and its repo pick when the worktree there cannot be made', async () => {
    const o = office();
    const { id, l, finish, view } = await hired(o, [api]);
    finish('START_WORK: fix the totals\nREPO: api');
    await blockWorktree(o, l.record, api);

    await o.manager.startWork(id);
    assert.equal(view().status, 'error');
    assert.equal(view().workPlan, 'fix the totals');
    assert.equal(view().workSetup?.repo, api);
    assert.equal(l.record.repoPath, web);
    assert.deepEqual(l.record.extraRepos, [api]);
    assert.equal(l.record.branch, null);
  });

  it('is not offered to an agent from a repo, which stays in it', () => {
    const ctx = { branch: null, baseBranch: 'main', worktreePath: '/notes', repoPath: web, extraRepos: [api] };
    assert.match(nextStep(o0.manager['cfg'], ctx), /REPO: <path or folder name>/);
    assert.doesNotMatch(nextStep(o0.manager['cfg'], { ...ctx, fixedRepo: true }), /REPO:/);
  });

  it('without one, the worktree is made in the worker\'s own repo as before', async () => {
    const o = office();
    const { id, l, finish, view } = await hired(o, [api]);
    finish('START_WORK: fix the totals');
    assert.equal(view().workSetup ?? null, null);
    await o.manager.startWork(id);
    assert.equal(l.record.repoPath, web);
    assert.deepEqual(l.record.extraRepos, [api]);
    assert.ok(branches(web).includes(l.record.branch!));
  });
});

describe('moving to another repo once the worktree exists', () => {
  it('goes through on approve: the old worktree and branch go, a new one is made, and the chat carries on', async () => {
    const o = office();
    const { id, l, view, ask } = await working(o);
    const old = { worktree: l.record.worktreePath, branch: l.record.branch! };

    const asked = await ask({ repo: 'api', reason: 'The totals are computed in the API' });
    assert.equal(asked.isError, undefined, text(asked));
    assert.deepEqual(view().repoSwitch, { repo: api, reason: 'The totals are computed in the API' });
    o.built.at(-1)!.runner.send({ kind: 'turn_end', text: 'end_turn' });
    assert.equal(view().status, 'needs_you');

    const moved = await o.manager.answerRepoSwitch(id, true, api);
    assert.equal(moved.repoSwitch, null);
    assert.equal(l.record.repoPath, api);
    assert.deepEqual(l.record.extraRepos, [web]);
    assert.ok(!existsSync(old.worktree));
    assert.ok(!branches(web).includes(old.branch), 'its branch is deleted');
    assert.ok(existsSync(l.record.worktreePath));
    assert.ok(branches(api).includes(l.record.branch!));
    assert.equal(o.built.at(-1)!.chatId, 'chat-1', 'the same chat');
    assert.equal(o.repos.getAgent(id)!.repoPath, api);
    const told = o.built.at(-1)!.runner.prompts.at(-1)!;
    assert.match(told, /^The user approved your move to/);
    assert.ok(told.includes(`- Worktree: ${l.record.worktreePath}`));
  });

  it('is refused when the worktree has changes, and the worker and the user hear why', async () => {
    const o = office();
    const { id, l, view, ask } = await working(o);
    writeFileSync(join(l.record.worktreePath, 'totals.ts'), 'export const total = 1;\n');
    await ask({ repo: api, reason: 'It is the API' });
    o.built.at(-1)!.runner.send({ kind: 'turn_end', text: 'end_turn' });

    await assert.rejects(() => o.manager.answerRepoSwitch(id, true), refused(/cannot move to api: the worktree has uncommitted changes to totals\.ts/));
    assert.equal(view().repoSwitch, null);
    assert.equal(l.record.repoPath, web);
    assert.ok(existsSync(l.record.worktreePath));
    assert.match(o.built.at(-1)!.runner.prompts.at(-1)!, /^Your move to .*api was refused: the worktree has uncommitted changes/);
  });

  it('is refused when the office cannot tell whether the worktree has changes', async () => {
    const o = office();
    const { id, l, ask } = await working(o);
    const worktree = l.record.worktreePath;
    writeFileSync(join(worktree, 'totals.ts'), 'export const total = 1;\n');
    // git status fails in it from here on.
    writeFileSync(join(worktree, '.git'), 'gitdir: /nowhere\n');
    await ask({ repo: api, reason: 'It is the API' });
    o.built.at(-1)!.runner.send({ kind: 'turn_end', text: 'end_turn' });

    await assert.rejects(() => o.manager.answerRepoSwitch(id, true), refused(/could not tell whether .* has uncommitted changes/));
    assert.ok(existsSync(join(worktree, 'totals.ts')), 'the work is still there');
    assert.equal(l.record.repoPath, web);
  });

  it('tells the worker when the new worktree cannot be made, and leaves the old one', async () => {
    const o = office();
    const { id, l, view, ask } = await working(o);
    const old = { worktree: l.record.worktreePath, branch: l.record.branch! };
    await ask({ repo: api, reason: 'It is the API' });
    o.built.at(-1)!.runner.send({ kind: 'turn_end', text: 'end_turn' });
    await blockWorktree(o, l.record, api);

    await assert.rejects(() => o.manager.answerRepoSwitch(id, true), refused(/cannot move to api: the office could not make a worktree in api/));
    assert.equal(view().repoSwitch, null);
    assert.equal(l.record.repoPath, web);
    assert.equal(l.record.worktreePath, old.worktree);
    assert.ok(existsSync(old.worktree));
    assert.ok(branches(web).includes(old.branch));
    assert.match(o.built.at(-1)!.runner.prompts.at(-1)!, /^Your move to .*api failed: the office could not make a worktree in api/);
  });

  it('is refused when the branch has commits of its own', async () => {
    const o = office();
    const { id, l, ask } = await working(o);
    git(l.record.worktreePath, 'commit', '-q', '--allow-empty', '-m', 'work');
    await ask({ repo: api, reason: 'It is the API' });
    o.built.at(-1)!.runner.send({ kind: 'turn_end', text: 'end_turn' });

    await assert.rejects(() => o.manager.answerRepoSwitch(id, true), refused(/has a commit that main does not/));
    assert.equal(l.record.repoPath, web);
    assert.ok(branches(web).includes(l.record.branch!));
  });

  it('refuses a repo the worker does not read, a stale card, and an answer with nothing asked', async () => {
    const o = office();
    const { id, ask } = await working(o);
    const wrong = await ask({ repo: 'billing', reason: 'Billing' });
    assert.equal(wrong.isError, true);
    assert.match(text(wrong), /billing is not one of the other repos you read/);
    await assert.rejects(() => o.manager.answerRepoSwitch(id, true), refused(/has not asked to move repos/));

    await ask({ repo: api, reason: 'It is the API' });
    await assert.rejects(() => o.manager.answerRepoSwitch(id, true, jobs), refused(/asked to move to .*api, not .*jobs/));
  });

  it('on decline stays put, and the worker is told', async () => {
    const o = office();
    const { id, l, view, ask } = await working(o);
    await ask({ repo: api, reason: 'It is the API' });
    o.built.at(-1)!.runner.send({ kind: 'turn_end', text: 'end_turn' });
    await o.manager.answerRepoSwitch(id, false, api);
    assert.equal(view().repoSwitch, null);
    assert.equal(l.record.repoPath, web);
    assert.match(o.built.at(-1)!.runner.prompts.at(-1)!, /^The user declined your move/);
  });

  it('is offered only to a worker with a worktree and other repos', async () => {
    const o = office();
    const before = await hired(o, [api]);
    const names = async (id: string) => (await o.manager.officeTools(id)!.listTools()).map((t) => t.name);
    assert.ok(!(await names(before.id)).includes('request_repo_switch'), 'no worktree yet: the plan names the repo');
    const { id } = await working(o);
    assert.ok((await names(id)).includes('request_repo_switch'));
  });
});
