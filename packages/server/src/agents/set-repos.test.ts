import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { Config } from '../config.js';
import type { Agent, RunnerMode } from '../protocol.js';
import type { PromptFile, RunnerOptions } from './runner.js';

// A hire writes notes into the state folder, which is read once on import, so
// these tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-repos-'));
process.env.AGENT_OFFICE_HOME = home;
delete process.env.AGENT_OFFICE_CONFIG;
const { EventBus } = await import('../bus.js');
const { DEFAULT_CONFIG } = await import('../config.js');
const { openDb, Repositories } = await import('../db/index.js');
const { AgentManager, HireError, PAM_ID } = await import('./manager.js');
const { BaseRunner } = await import('./runner.js');
const { whereYouAre } = await import('../sources/work-source.js');

after(() => rmSync(home, { recursive: true, force: true }));

class FakeRunner extends BaseRunner {
  readonly mode: RunnerMode = 'acp';
  readonly prompts: Array<{ text: string; files: PromptFile[] }> = [];
  disposed = false;
  constructor(opts: RunnerOptions) {
    super(opts);
    // Started already, so a message never swaps it for a real CLI runner.
    this._started = true;
  }
  override async start(): Promise<void> {
    this._started = true;
  }
  override async prompt(text: string, files: PromptFile[] = []): Promise<void> {
    this.prompts.push({ text, files });
  }
  override async cancel(): Promise<void> {}
  override async dispose(): Promise<void> {
    this.disposed = true;
  }
  override async answerPermission(): Promise<void> {}
  override async answerQuestion(): Promise<void> {}
}

const gitRepo = (name: string): string => {
  const path = join(home, 'repos', name);
  execFileSync('git', ['init', '-q', '-b', 'main', path]);
  execFileSync('git', ['-C', path, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']);
  return path;
};
const web = gitRepo('web');
const api = gitRepo('api');
const jobs = gitRepo('jobs');
execFileSync('git', ['-C', jobs, 'branch', '-m', 'main', 'trunk']);
mkdirSync(join(api, '.claude', 'skills'), { recursive: true });

interface Built { repoPath: string | null; extraRepos: string[]; chatId: string | null; runner: FakeRunner }

function office(setUp: (cfg: Config) => void = () => undefined) {
  const repos = new Repositories(openDb(':memory:'));
  const game = { onHire() {} } as never;
  const cfg = structuredClone(DEFAULT_CONFIG);
  // Known already, so a hire neither scans folders nor adds them to the list.
  cfg.repos.roots = [];
  cfg.repos.known = [web, api, jobs].map((path) => ({ path, baseBranch: path === jobs ? 'trunk' : 'main' }));
  setUp(cfg);
  const manager = new AgentManager(cfg, repos, { all: () => [] } as never, new EventBus(), game);
  const built: Built[] = [];
  manager['makeRunner'] = (record: Agent, chatId: string | null) => {
    // The real one's opts, so what the runner would open is what is checked.
    const real = AgentManager.prototype['makeRunner'].call(manager, record, chatId) as unknown as { opts: RunnerOptions };
    const runner = new FakeRunner({ ...real.opts, chatId });
    built.push({ repoPath: real.opts.readOnlyRepo ?? null, extraRepos: real.opts.extraRepos ?? [], chatId, runner });
    return runner;
  };
  const released: string[] = [];
  manager['userMcp'].release = async (id: string) => {
    released.push(id);
  };
  return { manager, repos, built, released };
}

/** Hired and between turns, on a chat the CLI has opened. */
async function idleAsk(o: ReturnType<typeof office>, req: { extraRepos?: string[]; kind?: 'ask' | 'research' } = {}) {
  const agent = await o.manager.hire({ task: 'How do the totals add up?', kind: req.kind ?? 'ask', repo: web, extraRepos: req.extraRepos ?? [] });
  const l = o.manager['live'].get(agent.id)!;
  l.record.status = 'idle';
  l.record.chatId = 'chat-1';
  return { agent, l };
}

const refused = (pattern: RegExp) => (err: Error) => err instanceof HireError && pattern.test(err.message);

describe('repos read beside a job of any kind', () => {
  it('an ask hire keeps them, opens them read only and names them in its brief', async () => {
    const o = office();
    const agent = await o.manager.hire({ task: 'Compare the two', kind: 'ask', repo: web, extraRepos: [api, web, api] });
    assert.deepEqual(agent.extraRepos, [api], 'its own repo and repeats are dropped');
    assert.equal(o.built[0]!.repoPath, web);
    assert.deepEqual(o.built[0]!.extraRepos, [api]);
    const brief = o.built[0]!.runner.prompts[0]!.text;
    assert.ok(brief.includes(`- Repo: ${web}, read only.`));
    assert.ok(brief.includes(`- Also: ${api}, read only`));
  });

  it('are checked the same for every kind: a repo of its own first, and real git repos', () => {
    const { manager } = office();
    const extraReposFor = (extraRepos: unknown, repoPath: string | null) => manager['extraReposFor']({ extraRepos } as never, repoPath);
    for (const kind of ['research', 'ask', 'ticket']) {
      assert.deepEqual(extraReposFor([api, jobs], web), [api, jobs], kind);
    }
    assert.throws(() => extraReposFor([api], null), refused(/repo of its own/), 'a researcher with no repo has no fence around them');
    assert.deepEqual(extraReposFor([], null), []);
    assert.throws(() => extraReposFor([join(home, 'nowhere')], web), refused(/not a git repo/));
    assert.throws(() => extraReposFor('api', web), refused(/list of paths/));
    assert.deepEqual(extraReposFor([api, api, web], web), [api]);
  });

  it('a ticket brief lists them until there is a branch', () => {
    const ctx = { branch: null, baseBranch: 'main', worktreePath: '/notes', repoPath: web, extraRepos: [api] };
    assert.ok(whereYouAre(ctx).includes(`- Also: ${api}, read only, another of the user's checkouts.`));
    assert.ok(!whereYouAre({ ...ctx, branch: 'ENG-1-x' }).some((line) => line.includes(api)));
  });
});

describe('changing repos mid-chat', () => {
  it('rebuilds the runner on the new folders and the same chat, and says so in the thread and to the agent', async () => {
    const o = office();
    const { agent, l } = await idleAsk(o);
    const old = o.built[0]!.runner;

    const changed = await o.manager.setRepos(agent.id, { extra: [api, jobs] });
    assert.ok(old.disposed);
    const rebuilt = o.built.at(-1)!;
    assert.equal(rebuilt.chatId, 'chat-1');
    assert.equal(rebuilt.repoPath, web);
    assert.deepEqual(rebuilt.extraRepos, [api, jobs]);
    assert.equal(l.runner, rebuilt.runner);
    assert.deepEqual(changed.extraRepos, [api, jobs]);
    assert.deepEqual(o.repos.getAgent(agent.id)?.extraRepos, [api, jobs]);
    assert.deepEqual(o.released, [], 'the primary did not change, so its servers keep running');

    const line = o.repos.listMessages(agent.conversationId).at(-1)!;
    assert.equal(line.role, 'tool');
    assert.equal(line.text, 'Now reading web (main), api and jobs, read only.');

    await o.manager.sendMessage(agent.id, 'Now compare all three');
    const told = rebuilt.runner.prompts.at(-1)!.text;
    assert.match(told, /^The user changed the repos you read\./);
    assert.ok(told.includes(`- Also: ${jobs}, read only`));
    assert.ok(told.endsWith('Now compare all three'));

    l.record.status = 'idle';
    await o.manager.sendMessage(agent.id, 'And again');
    assert.equal(rebuilt.runner.prompts.at(-1)!.text, 'And again', 'told once');
  });

  it('removes a repo, and leaves the runner alone when nothing changed', async () => {
    const o = office();
    const { agent } = await idleAsk(o, { extraRepos: [api, jobs] });
    await o.manager.setRepos(agent.id, { extra: [jobs] });
    assert.deepEqual(o.built.at(-1)!.extraRepos, [jobs]);
    const count = o.built.length;
    await o.manager.setRepos(agent.id, { primary: web, extra: [jobs] });
    assert.equal(o.built.length, count);
  });

  it('a new primary before any edit takes its base branch, its skills and its MCP servers', async () => {
    const o = office();
    const { agent, l } = await idleAsk(o);

    await o.manager.setRepos(agent.id, { primary: api, extra: [web] });
    assert.equal(l.record.repoPath, api);
    assert.equal(l.record.baseBranch, 'main');
    assert.deepEqual(o.released, [agent.id]);
    assert.equal(o.built.at(-1)!.repoPath, api);
    assert.equal(o.built.at(-1)!.chatId, 'chat-1');
    const skills = join(l.record.worktreePath, '.claude', 'skills');
    assert.equal(readlinkSync(skills), join(api, '.claude', 'skills'));

    await o.manager.setRepos(agent.id, { primary: jobs, extra: [] });
    assert.equal(l.record.baseBranch, 'trunk');
    assert.equal(o.repos.getAgent(agent.id)?.repoPath, jobs);
    assert.equal(o.repos.getAgent(agent.id)?.baseBranch, 'trunk');
    assert.throws(() => lstatSync(skills), 'the old repo\'s skills are unlinked');
    assert.equal(o.repos.listMessages(agent.conversationId).at(-1)!.text, 'Now reading jobs (trunk), read only.');
  });

  it('lets a researcher drop to no repo, as long as it reads nothing beside it', async () => {
    const o = office();
    const { agent, l } = await idleAsk(o, { kind: 'research', extraRepos: [api] });
    await assert.rejects(() => o.manager.setRepos(agent.id, { primary: null, extra: [api] }), refused(/repo of its own/));
    await o.manager.setRepos(agent.id, { primary: null, extra: [] });
    assert.equal(l.record.repoPath, null);
    assert.equal(l.record.baseBranch, null);
    assert.equal(o.built.at(-1)!.repoPath, null);
    assert.equal(o.repos.listMessages(agent.conversationId).at(-1)!.text, 'Now reading no repo, only the notes folder.');
  });

  it('is refused with a reason when the change would pull the rug out', async () => {
    const o = office();
    const { agent, l } = await idleAsk(o);
    const builds = o.built.length;
    const attempt = () => o.manager.setRepos(agent.id, { extra: [api] });

    l.record.branch = 'ASK-1-totals';
    await assert.rejects(attempt, refused(/has a branch in web\. Mark it done or fire it before changing repos/));
    l.record.branch = null;

    l.record.status = 'working';
    await assert.rejects(attempt, refused(/is busy/));
    l.record.status = 'starting';
    await assert.rejects(attempt, refused(/is busy/));
    l.record.status = 'needs_you';
    l.pending = [{ id: 'p-1' } as never];
    await assert.rejects(attempt, refused(/is busy/), 'a permission still waiting is mid-turn');
    l.pending = [];
    l.record.status = 'idle';

    l.record.workPlan = 'Change the totals';
    await assert.rejects(attempt, refused(/plan is waiting for you, and it was written for web/));
    l.record.workPlan = null;

    await assert.rejects(() => o.manager.setRepos(agent.id, { primary: null, extra: [] }), refused(/needs a repo/));
    await assert.rejects(() => o.manager.setRepos(agent.id, { primary: join(home, 'nowhere'), extra: [] }), (err: Error) => err instanceof HireError);

    l.record.personaRepo = 'web';
    await assert.rejects(() => o.manager.setRepos(agent.id, { primary: api, extra: [] }), refused(/agent from web/));
    l.record.personaRepo = null;

    assert.equal(o.built.length, builds, 'nothing was rebuilt');
    assert.deepEqual(l.record.extraRepos, []);

    const reception = office();
    reception.manager.restoreFromDb();
    await assert.rejects(() => reception.manager.setRepos(PAM_ID, { extra: [api] }), refused(/Pam works at reception/));
  });
});
