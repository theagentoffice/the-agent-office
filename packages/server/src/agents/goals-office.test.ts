import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { after, describe, it, mock } from 'node:test';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { Config } from '../config.js';
import type { RunnerMode } from '../protocol.js';
import type { RunnerEvent } from './events.js';
import type { MergeReadiness } from './pr-watcher.js';

// Hires write notes and uploads into the state folder, which is read once on import, so these tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-goals-'));
process.env.AGENT_OFFICE_HOME = home;
delete process.env.AGENT_OFFICE_CONFIG;
const { EventBus } = await import('../bus.js');
const { DEFAULT_CONFIG } = await import('../config.js');
const { openDb, Repositories } = await import('../db/index.js');
const { AgentManager, ASKS_FOR_GOAL, PAM_BRIEF, PAM_ID, pamGoalsBrief } = await import('./manager.js');
const { BaseRunner } = await import('./runner.js');
const { forgetRepoCache } = await import('../git/repos.js');

after(() => rmSync(home, { recursive: true, force: true }));

class FakeRunner extends BaseRunner {
  readonly mode: RunnerMode = 'acp';
  readonly prompts: string[] = [];
  starts = 0;
  disposed = false;
  override async start(): Promise<void> {
    this.starts++;
    this._started = true;
  }
  override async prompt(text: string): Promise<void> {
    this._busy = true;
    this.prompts.push(text);
  }
  override async cancel(): Promise<void> {}
  override async dispose(): Promise<void> {
    this.disposed = true;
    this._started = false;
  }
  override async answerPermission(): Promise<void> {}
  override async answerQuestion(): Promise<void> {}
  /** What the agent says, then the turn ends. */
  reply(text: string): void {
    this.emit({ kind: 'text_delta', text } as RunnerEvent);
    this._busy = false;
    this.emit({ kind: 'turn_end', text: 'end_turn' } as RunnerEvent);
  }
}

let repoCount = 0;
/** A repo of its own for each office, so two offices' hires never share a branch name. */
const gitRepo = (name: string, origin: string | null = null): string => {
  const path = join(home, 'repos', `${name}-${++repoCount}`);
  execFileSync('git', ['init', '-q', '-b', 'main', path]);
  writeFileSync(join(path, 'APPROVAL_POLICY.md'), '# Approval policy\n');
  execFileSync('git', ['-C', path, 'add', '.']);
  execFileSync('git', ['-C', path, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'init']);
  execFileSync('git', ['-C', path, 'update-ref', 'refs/remotes/origin/main', 'main']);
  if (origin) execFileSync('git', ['-C', path, 'remote', 'add', 'origin', origin]);
  return path;
};

/** What GitHub and the clone leave on this Mac for a repo a mission makes: a README on main, its origin on GitHub. */
const madeRepo = (path: string, github: string): void => {
  execFileSync('git', ['init', '-q', '-b', 'main', path]);
  writeFileSync(join(path, 'README.md'), `# ${basename(path)}\n`);
  execFileSync('git', ['-C', path, 'add', '.']);
  execFileSync('git', ['-C', path, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'Initial commit']);
  execFileSync('git', ['-C', path, 'update-ref', 'refs/remotes/origin/main', 'main']);
  execFileSync('git', ['-C', path, 'remote', 'add', 'origin', `https://github.com/${github}.git`]);
};

const text = (r: CallToolResult) => (r.content as Array<{ text: string }>)[0]!.text;
const settle = () => new Promise((r) => setTimeout(r, 20));
/** Waits for a hire, which makes a worktree, to land: up to a minute, as a busy machine's git can be slow. */
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 3000 && !done(); i++) await settle();
  assert.ok(done(), 'timed out');
}

function office(setUp: (cfg: Config) => void = () => undefined) {
  const repos = new Repositories(openDb(':memory:'));
  const cfg = structuredClone(DEFAULT_CONFIG);
  const web = gitRepo('web', 'https://github.com/acme/web.git');
  const api = gitRepo('api', 'https://github.com/acme/api.git');
  cfg.worktrees.root = mkdtempSync(join(home, 'worktrees-'));
  cfg.repos.roots = [];
  cfg.repos.known = [web, api].map((path) => ({ path, baseBranch: 'main' }));
  setUp(cfg);
  forgetRepoCache();
  const bus = new EventBus();
  const manager = new AgentManager(cfg, repos, { all: () => [] } as never, bus, { onHire() {}, onDone() {}, publish() {} } as never);
  const runners: FakeRunner[] = [];
  manager['makeRunner'] = () => {
    const runner = new FakeRunner({ worktreePath: home });
    runners.push(runner);
    return runner;
  };
  manager.restoreFromDb();
  manager.retitle = async () => 'title';
  const pam = () => manager.officeTools(PAM_ID)!;
  const pamSaid = () => repos.listMessages(manager['live'].get(PAM_ID)!.record.conversationId);
  return { manager, repos, cfg, bus, runners, web, api, pam, pamSaid };
}

/** Pam's goal tools: the ones an office with no goal never sees. */
const GOAL_TOOLS = ['propose_plan', 'update_plan', 'goal_status', 'start_ready_tasks', 'retry_task', 'pause_goal', 'resume_goal', 'cancel_goal'];

describe('Pam as office manager (issue #72)', () => {
  it('keeps her brief and tool list as they were for an office that never asks about a goal', async () => {
    const { manager, pam, runners, pamSaid } = office();
    try {
      const names = (await pam().listTools()).map((t) => t.name);
      assert.deepEqual(names, ['hire_worker', 'list_repos', 'find_capability', 'open_screen', 'what_is_new', 'list_spaces', 'create_space', 'rename_space', 'delete_space', 'switch_space', 'get_setting', 'set_setting', 'draft_ticket_from_report', 'submit_feedback', 'message_worker', 'list_workers', 'remember', 'recall']);
      await manager.sendMessage(PAM_ID, 'Hire someone to fix the login', undefined, undefined, [], true);
      const brief = pamSaid().find((m) => m.role === 'brief')!.text;
      assert.equal(brief, manager['briefFor'](manager['live'].get(PAM_ID)!.record, PAM_BRIEF));
      assert.doesNotMatch(runners.map((r) => r.prompts.join('\n')).join('\n'), /you run missions|propose_plan/);
      assert.equal(manager.goals.list().length, 0);
    } finally {
      await manager.shutdown();
    }
  });

  it('makes her the office manager once the user asks about a goal: her brief and tools gain the goal part', async () => {
    const { manager, pam, pamSaid, cfg } = office();
    try {
      await manager.sendMessage(PAM_ID, 'I have a goal bigger than one ticket', undefined, undefined, [], true);
      const brief = pamSaid().find((m) => m.role === 'brief')!.text;
      assert.ok(brief.startsWith(`${PAM_BRIEF}\n\n${pamGoalsBrief(cfg.goals.maxTasks)}`), brief.slice(0, 200));
      const names = (await pam().listTools()).map((t) => t.name);
      for (const tool of GOAL_TOOLS) assert.ok(names.includes(tool), tool);
    } finally {
      await manager.shutdown();
    }
  });

  it('hears a goal in other words too: work bigger than one ticket, in parts, across the stack, or split up', () => {
    for (const ask of [
      'Plan this multi-task project',
      'Can you split this up into tasks?',
      'This needs several PRs',
      'Our goal is dark mode',
      'Plan backend and frontend work for dark mode',
      'Add the API and UI for exports',
      'This is bigger than one ticket',
      'Break the work down for search',
      'Work through the billing epic',
      'Make the change across repos',
      // What the Missions tab's New mission button types in her chat box.
      'Plan a mission: dark mode',
    ]) assert.match(ask, ASKS_FOR_GOAL, ask);
    for (const ask of ['Hire someone to fix the login', 'Go ahead', 'Which tasks are open?', 'Add end-to-end tests for login', 'Plan the fix for the footer']) assert.doesNotMatch(ask, ASKS_FOR_GOAL, ask);
  });

  it('starts her idle session again when the goal tools arrive after it listed its tools, and tells a chat under way once', async () => {
    const { manager, pam, runners } = office();
    try {
      await manager.sendMessage(PAM_ID, 'Hello', undefined, undefined, [], true);
      const first = runners.at(-1)!;
      await pam().listTools();
      manager['live'].get(PAM_ID)!.record.chatId = 'chat-1';
      first.reply('Hi!');
      await settle();
      first.reply('Hi!');
      await settle();
      await manager.sendMessage(PAM_ID, 'Plan a goal: dark mode', undefined, undefined, [], true);
      assert.ok(first.disposed, 'the session that listed no goal tools ended');
      const fresh = runners.at(-1)!;
      assert.notEqual(fresh, first);
      assert.match(fresh.prompts.join('\n'), /your instructions gained this:\nAs office manager, you run missions/);
      assert.match(fresh.prompts.join('\n'), /Plan a goal: dark mode/);
      // Told once: the next message in the same chat goes without it.
      await pam().listTools();
      fresh.reply('Sure.');
      await settle();
      await manager.sendMessage(PAM_ID, 'Thanks', undefined, undefined, [], true);
      assert.equal(runners.at(-1), fresh, 'no restart once the session has the tools');
      assert.equal(fresh.prompts.at(-1), 'Thanks');
    } finally {
      await manager.shutdown();
    }
  });

  it('refuses a loop, a 7th task and a repo the office does not have, and shows a good plan as a card in her chat', async () => {
    const { manager, pam, pamSaid, repos, web, api } = office();
    repos.setMeta('pam_goals', '1');
    try {
      const propose = async (args: Record<string, unknown>) => pam().callTool('propose_plan', args);
      // A repo by its name, as list_repos gives it, or by its path.
      const t = (title: string, after: number[] = [], repo = basename(web)) => ({ title, repo, brief: `Do ${title}`, after, size: 'S' });

      const loop = await propose({ title: 'Loop', tasks: [t('A', [2]), t('B', [1])] });
      assert.equal(loop.isError, true);
      assert.match(text(loop), /Tasks #1 and #2 wait on each other in a loop/);
      // #1 waits on #2, which runs after it in web: named once by its name and once by its path, it is one repo.
      const back = await propose({ title: 'Back', tasks: [t('A', [2]), t('B', [], web)] });
      assert.equal(back.isError, true);
      assert.match(text(back), /Tasks #1 and #2 wait on each other in a loop, so none of them could start\. Tasks in one repo run in number order/);
      const big = await propose({ title: 'Big', tasks: [1, 2, 3, 4, 5, 6, 7].map((n) => t(`T${n}`)) });
      assert.equal(big.isError, true);
      assert.match(text(big), /at most 6 tasks, and this plan has 7/);
      const unknown = await propose({ title: 'Elsewhere', tasks: [t('A', [], 'mobile')] });
      assert.equal(unknown.isError, true);
      assert.match(text(unknown), /Task #1's repo mobile is not one of the office's repos/);
      assert.equal(manager.goals.list().length, 0, 'nothing refused was saved');

      const good = await propose({ title: 'Dark mode', tasks: [t('Tokens', [], api), { ...t('Toggle', [1]), size: 'M' }] });
      assert.equal(good.isError, undefined, text(good));
      const [goal] = manager.goals.list();
      assert.equal(goal!.state, 'proposed');
      assert.match(text(good), new RegExp(`Mission ${goal!.id} is proposed`));
      const card = pamSaid().find((m) => m.goalId === goal!.id);
      assert.equal(card?.text, 'Plan for "Dark mode": 2 tasks.');
      assert.deepEqual(goal!.tasks.map((task) => [task.repo, task.after, task.size]), [[api, [], 'S'], [web, [1], 'M']]);
      // No worker starts until the user approves it.
      assert.equal(manager.listAgents().filter((a) => !a.builtInPam).length, 0);
      assert.match(text(await pam().callTool('goal_status', {})), /Dark mode \(Waiting for approval, 0 of 2 finished\)/);
    } finally {
      await manager.shutdown();
    }
  });

  it("makes a plan's new repo as the user approves it, private on GitHub and on this Mac, and its task starts there", async () => {
    const into = join(home, 'made-1');
    const o = office((cfg) => {
      cfg.repos.cloneInto = into;
    });
    o.repos.setMeta('pam_goals', '1');
    // GitHub as gh would be, signed in as acme with no sitekit-api yet. A folder already there is what cloneRepo keeps, so making it here stands in for the clone too.
    const made: string[] = [];
    o.manager.repoMaker = {
      login: async () => 'acme',
      exists: async () => false,
      create: async (github) => {
        made.push(github);
        madeRepo(join(into, 'sitekit-api'), github);
      },
    };
    try {
      const hire = o.manager.hire.bind(o.manager);
      o.manager.hire = (req, hireOpts = {}) => hire(req, { ...hireOpts, worktree: true });
      const proposed = await o.pam().callTool('propose_plan', { title: 'API', tasks: [{ title: 'Start the API', repo: 'sitekit-api', brief: 'Set it up', size: 'S' }], new_repos: [{ name: 'sitekit-api' }] });
      assert.equal(proposed.isError, undefined, text(proposed));
      assert.match(text(proposed), /Approving it makes acme\/sitekit-api, private on GitHub\./);
      const [goal] = o.manager.goals.list();
      const path = join(into, 'sitekit-api');
      assert.deepEqual(goal!.newRepos, [{ github: 'acme/sitekit-api', path }]);
      assert.equal(goal!.tasks[0]!.repo, path);
      assert.ok(goal!.warnings.includes('sitekit-api is new, with no CI checks yet, so its PR needs a person to merge it.'));
      assert.deepEqual(made, [], 'nothing is made before the user approves');

      assert.equal((await o.manager.goalMessage({ type: 'goal.approve', goalId: goal!.id })).state, 'running');
      assert.deepEqual(made, ['acme/sitekit-api']);
      assert.ok(o.cfg.repos.known.some((r) => basename(r.path) === 'sitekit-api'), "it is among the office's repos");
      await until(() => o.manager.listAgents().some((a) => a.goalId === goal!.id));
      const worker = o.manager.listAgents().find((a) => a.goalId === goal!.id)!;
      assert.equal(basename(worker.repoPath!), 'sitekit-api');
      const runner = o.runners.find((r) => r === o.manager['live'].get(worker.id)!.runner)!;
      assert.match(runner.prompts.join('\n'), /sitekit-api is new, made for this mission: it has only a README so far\./);
    } finally {
      await o.manager.shutdown();
    }
  });

  it('refuses a new repo the office or GitHub has already, or while gh is signed out, and starts nothing when GitHub refuses or the plan changes meanwhile', async () => {
    const into = join(home, 'made-2');
    const o = office((cfg) => {
      cfg.repos.cloneInto = into;
    });
    o.repos.setMeta('pam_goals', '1');
    let login: string | null = null;
    let onGitHub = false;
    const maker = {
      login: async () => login,
      exists: async () => onGitHub,
      create: async (_github: string): Promise<void> => {
        throw new Error('GitHub refused: the account gh is signed in as can\'t make repos in acme.');
      },
    };
    o.manager.repoMaker = maker;
    try {
      const plan = (newRepo: Record<string, unknown>, repo = 'fresh', title = 'New') => ({ title, tasks: [{ title: 'A', repo, brief: 'Do A', size: 'S' }], new_repos: [newRepo] });
      const propose = async (args: Record<string, unknown>) => text(await o.pam().callTool('propose_plan', args));
      assert.match(await propose(plan({ name: 'fresh' })), /Making fresh needs GitHub, and the office's gh is not signed in\./);
      login = 'acme';
      assert.match(await propose(plan({ name: basename(o.web) }, basename(o.web))), /The office already has a repo called web-\d+\. Name it as its tasks' repo, and leave it out of new_repos\./);
      onGitHub = true;
      assert.match(await propose(plan({ name: 'fresh', owner: 'acme-labs' })), /acme-labs\/fresh is already on GitHub\./);
      onGitHub = false;
      assert.equal(o.manager.goals.list().length, 0, 'nothing refused was saved');

      // GitHub refuses as the user approves: nothing starts, and the plan waits as it was.
      await propose(plan({ name: 'fresh' }));
      const [goal] = o.manager.goals.list();
      const approve = () => o.manager.goalMessage({ type: 'goal.approve', goalId: goal!.id });
      await assert.rejects(approve(), /^GoalError: acme\/fresh couldn't be made on GitHub: GitHub refused/);
      assert.equal(o.repos.getGoal(goal!.id)!.state, 'proposed');

      // Pam changes the plan while the repo is made: it isn't the plan the user approved, so it waits for them.
      maker.create = async (github) => {
        const changed = await o.pam().callTool('update_plan', { goal_id: goal!.id, ...plan({ name: 'fresh' }, 'fresh', 'New, changed') });
        assert.equal(changed.isError, undefined, text(changed));
        madeRepo(join(into, 'fresh'), github);
      };
      await assert.rejects(approve(), /^GoalError: Mission \d+'s plan changed as you approved it\. Look over its card, and approve it again\./);
      assert.equal(o.repos.getGoal(goal!.id)!.state, 'proposed');
      assert.ok(!o.manager.listAgents().some((a) => a.goalId === goal!.id), 'nobody was hired');
      // Approved again, the repo made the first time is used as it is.
      maker.create = async () => assert.fail('made twice');
      assert.equal((await approve()).state, 'running');
    } finally {
      await o.manager.shutdown();
    }
  });

  it('builds each task in a repo on the branch of the one before, with no PR until the last, which opens the one PR there', async () => {
    const o = office((cfg) => {
      cfg.agents.review.enabled = false;
    });
    o.repos.setMeta('pam_goals', '1');
    try {
      // A goal's hire takes its checkout at once here, as the plan would at Start work.
      const hire = o.manager.hire.bind(o.manager);
      o.manager.hire = (req, hireOpts = {}) => hire(req, { ...hireOpts, worktree: true });
      await o.pam().callTool('propose_plan', { title: 'Chain', tasks: [{ title: 'Tokens', repo: o.web, brief: 'Add the tokens', size: 'S' }, { title: 'Toggle', repo: o.web, brief: 'Add the toggle', size: 'S' }] });
      const [goal] = o.manager.goals.list();
      o.manager.goalAction(goal!.id, 'approve');
      await until(() => o.manager.listAgents().some((a) => a.goalId === goal!.id));
      const first = o.manager.listAgents().find((a) => a.goalId === goal!.id)!;
      const runnerOf = (id: string) => o.runners.find((r) => r === o.manager['live'].get(id)!.runner)!;
      assert.match(runnerOf(first.id).prompts.join('\n'), /Your task has no PR of its own/);
      assert.equal(o.repos.getGoal(goal!.id)!.tasks[1]!.state, 'waiting', 'the next task in web waits for it');

      // Its work, committed, and the line that says it is done.
      writeFileSync(join(first.worktreePath, 'tokens.css'), ':root {}\n');
      execFileSync('git', ['-C', first.worktreePath, 'add', '.']);
      execFileSync('git', ['-C', first.worktreePath, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'tokens']);
      const sha = execFileSync('git', ['-C', first.worktreePath, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
      runnerOf(first.id).reply(`The tokens are in.\nREADY_FOR_REVIEW: ${sha}`);
      await until(() => o.repos.getGoal(goal!.id)!.tasks[1]!.state === 'working');
      assert.equal(o.repos.getGoal(goal!.id)!.tasks[0]!.state, 'done');
      assert.ok(!o.manager.listAgents().some((a) => a.id === first.id), 'its worker was marked done');
      assert.equal(first.prUrl, null);

      // The next starts on top of it, and, last in web, opens the one PR against the base.
      const second = o.manager.listAgents().find((a) => a.goalId === goal!.id)!;
      assert.equal(execFileSync('git', ['-C', second.worktreePath, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), sha);
      assert.ok(existsSync(join(second.worktreePath, 'tokens.css')));
      assert.equal(second.baseBranch, 'main');
      assert.match(runnerOf(second.id).prompts.join('\n'), /You are the last task in [\w-]+, so your branch holds the whole mission's work there\. When your part is done, open one PR for the mission/);
    } finally {
      await o.manager.shutdown();
    }
  });

  it('with PR watching off, warns to merge by hand, still runs the goal, and sees a goal PR merged by hand, starting what waits on it', async () => {
    const o = office((cfg) => {
      cfg.prWatch.enabled = false;
      cfg.agents.review.enabled = false;
    });
    o.repos.setMeta('pam_goals', '1');
    const PR = 'https://github.com/acme/web/pull/12';
    try {
      // A goal's hire takes its checkout at once here, as the plan would at Start work.
      const hire = o.manager.hire.bind(o.manager);
      o.manager.hire = (req, hireOpts = {}) => hire(req, { ...hireOpts, worktree: true });
      await o.pam().callTool('propose_plan', { title: 'By hand', tasks: [{ title: 'A', repo: o.web, brief: 'Do A', size: 'S' }, { title: 'B', repo: o.api, brief: 'Do B', after: [1], size: 'S' }] });
      const [goal] = o.manager.goals.list();
      assert.ok(goal!.warnings.includes('PR watching is turned off for this office, so it never merges a PR itself. Merge each one by hand: the office still sees it merge, and the mission carries on.'), goal!.warnings.join('\n'));
      o.manager.goalAction(goal!.id, 'approve');
      await until(() => o.manager.listAgents().some((a) => a.goalId === goal!.id));
      const worker = o.manager.listAgents().find((a) => a.goalId === goal!.id)!;

      // GitHub, as the office reads it: the PR stays open until the user merges it by hand.
      let merged = false;
      const asked: string[] = [];
      o.manager.initPrWatcher({
        fetch: async <T>(path: string): Promise<T | null> => {
          asked.push(path);
          if (path !== '/repos/acme/web/pulls/12') return null;
          return { state: merged ? 'closed' : 'open', merged, mergeable: true, head: { ref: worker.branch, sha: 'abc1234' }, base: { ref: 'main' } } as T;
        },
        patch: async () => {
          throw new Error('nothing is written to GitHub');
        },
      } as never);
      assert.equal(o.manager['prWatcher'], null, 'PR watching itself stays off');

      writeFileSync(join(worker.worktreePath, 'a.md'), 'a\n');
      execFileSync('git', ['-C', worker.worktreePath, 'add', '.']);
      execFileSync('git', ['-C', worker.worktreePath, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'a']);
      o.runners.find((r) => r === o.manager['live'].get(worker.id)!.runner)!.reply(`Opened ${PR}`);
      await until(() => asked.includes('/repos/acme/web/pulls/12'));
      assert.equal(o.repos.getGoal(goal!.id)!.tasks[0]!.state, 'pr_open');

      merged = true;
      o.manager['goalMergeWatcher']!.checkNow(PR);
      await until(() => o.repos.getGoal(goal!.id)!.tasks[1]!.state === 'working');
      assert.deepEqual(o.repos.getGoal(goal!.id)!.tasks.map((t) => t.state), ['merged', 'working']);
      // The PR itself, and nothing else: no checks, comments or reviews.
      assert.ok(asked.length >= 2 && asked.every((path) => path === '/repos/acme/web/pulls/12'), asked.join('\n'));
    } finally {
      await o.manager.shutdown();
    }
  });

  it('finishes a goal hire under way in its own account before switching accounts, and starts nothing after', async () => {
    const o = office();
    o.repos.setMeta('pam_goals', '1');
    try {
      await o.pam().callTool('propose_plan', { title: 'Switch', tasks: [{ title: 'A', repo: o.web, brief: 'Do A', size: 'M' }, { title: 'B', repo: o.api, brief: 'Do B', size: 'M' }] });
      const [goal] = o.manager.goals.list();
      // #1's hire is being set up when the user signs in to another account.
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      let reached = false;
      const brief = o.manager['buildMemoryBriefing'].bind(o.manager);
      o.manager['buildMemoryBriefing'] = (async (...args: Parameters<typeof brief>) => {
        reached = true;
        await held;
        return brief(...args);
      }) as never;
      o.manager.goalAction(goal!.id, 'approve');
      await until(() => reached);
      let closed = false;
      const closing = o.manager.shutdown().then(() => (closed = true));
      await settle();
      assert.equal(closed, false, 'the office waits for the hire under way');
      release();
      await closing;
      const [a, b] = o.repos.getGoal(goal!.id)!.tasks;
      // Its worker landed in this account, on its task; nothing else started, and nothing failed for the closing.
      assert.equal(a!.state, 'working');
      assert.ok(a!.agentId && o.repos.getAgent(a!.agentId), 'the worker is in this account');
      assert.deepEqual([b!.state, b!.agentId], ['waiting', null]);
      // The next account's database is the one open from here, and nothing of this account's is written into it.
      o.repos.switchDatabase(openDb(':memory:'));
      await settle();
      assert.equal(o.repos.getGoal(goal!.id), null);
      assert.equal(o.repos.getAgent(a!.agentId!), null);
    } finally {
      await o.manager.shutdown();
    }
  });

  it('marks a goal worker the restart stopped when the office does not pick workers back up, and Retry starts it again', async () => {
    const o = office((cfg) => {
      cfg.agents.resumeOnStart = false;
    });
    o.repos.setMeta('pam_goals', '1');
    try {
      await o.pam().callTool('propose_plan', { title: 'Restart', tasks: [{ title: 'A', repo: o.web, brief: 'Do A', size: 'M' }] });
      const [goal] = o.manager.goals.list();
      o.manager.goalAction(goal!.id, 'approve');
      await until(() => o.repos.getGoal(goal!.id)!.tasks[0]!.state === 'working');
      await o.manager.shutdown();
      // The office opens again on the same database, as after a restart.
      const again = new AgentManager(o.cfg, o.repos, { all: () => [] } as never, new EventBus(), { onHire() {}, publish() {} } as never);
      again['makeRunner'] = () => new FakeRunner({ worktreePath: home });
      again.restoreFromDb();
      try {
        await again.resumeCrashed();
        await again.startGoals();
        const [task] = o.repos.getGoal(goal!.id)!.tasks;
        assert.equal(task!.state, 'failed');
        assert.match(task!.reason!, /^\w+ stopped when the office closed\. Retry to start them again\.$/);
        await again.goalMessage({ type: 'goal.task.action', goalId: goal!.id, n: 1, action: 'retry' });
        assert.equal(o.repos.getGoal(goal!.id)!.tasks[0]!.state, 'working');
        assert.equal(again.listAgents().find((a) => a.id === task!.agentId)?.sessionLive, true, 'its session started again');
      } finally {
        await again.shutdown();
      }
    } finally {
      await o.manager.shutdown();
    }
  });

  it('acts on the goal messages the app sends by name, and refuses one with no goal, no task or a type it does not know', async () => {
    const { manager, pam, repos, web } = office();
    repos.setMeta('pam_goals', '1');
    try {
      const propose = async (title: string) => {
        await pam().callTool('propose_plan', { title, tasks: [{ title: 'A', repo: web, brief: 'Do A', size: 'M' }] });
        return manager.goals.list()[0]!;
      };
      const unwanted = await propose('Unwanted');
      await assert.rejects(manager.goalMessage({ type: 'goal.start', goalId: unwanted.id }), /^GoalError: type must be goal\.approve, goal\.discard, goal\.pause, goal\.resume, goal\.cancel, goal\.remove or goal\.task\.action\.$/);
      await assert.rejects(manager.goalMessage(null), /type must be/);
      await assert.rejects(manager.goalMessage({ type: 'goal.approve' }), /goalId must be a goal number/);
      await assert.rejects(manager.goalMessage({ type: 'goal.approve', goalId: '1' }), /goalId must be a goal number/);
      await assert.rejects(manager.goalMessage({ type: 'goal.approve', goalId: 999 }), (e: Error & { notFound?: boolean }) => e.notFound === true);
      assert.equal((await manager.goalMessage({ type: 'goal.discard', goalId: unwanted.id })).state, 'discarded');

      const goal = await propose('Wanted');
      assert.equal((await manager.goalMessage({ type: 'goal.approve', goalId: goal.id })).state, 'running');
      await assert.rejects(manager.goalMessage({ type: 'goal.task.action', goalId: goal.id, action: 'skip' }), /n must be a task number/);
      await assert.rejects(manager.goalMessage({ type: 'goal.task.action', goalId: goal.id, n: 1, action: 'redo' }), /action must be retry, skip or review_passed/);
      assert.equal((await manager.goalMessage({ type: 'goal.task.action', goalId: goal.id, n: 1, action: 'skip' })).state, 'done');
    } finally {
      await manager.shutdown();
    }
  });

  it('warns on the plan about repos whose PRs can never merge themselves: no GitHub, no policy, no checks, a required review', async () => {
    const { manager, pam, repos, web, api, cfg } = office();
    repos.setMeta('pam_goals', '1');
    const local = gitRepo('local');
    execFileSync('git', ['-C', api, 'rm', '-q', 'APPROVAL_POLICY.md']);
    execFileSync('git', ['-C', api, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'no policy']);
    execFileSync('git', ['-C', api, 'update-ref', 'refs/remotes/origin/main', 'main']);
    cfg.repos.known.push({ path: local, baseBranch: 'main' });
    forgetRepoCache();
    const asked: string[] = [];
    manager.attachGitHub({
      api: {
        fetch: async <T>(path: string): Promise<T | null> => {
          asked.push(path);
          if (path.startsWith('/repos/acme/web/')) {
            if (path.includes('/protection')) return { required_pull_request_reviews: { required_approving_review_count: 1 } } as T;
            if (path.includes('/rules/')) return [] as T;
            return { total_count: 0 } as T;
          }
          if (path.includes('/protection')) return null;
          return (path.includes('/rules/') ? [] : { total_count: 3 }) as T;
        },
        patch: async () => { throw new Error('read only'); },
      },
      accounts: async () => [],
    });
    try {
      const t = (title: string, repo: string) => ({ title, repo, brief: `Do ${title}`, size: 'M' });
      const result = await pam().callTool('propose_plan', { title: 'Everywhere', tasks: [t('A', web), t('B', api), t('C', local)] });
      const [goal] = manager.goals.list();
      const name = (p: string) => p.split('/').at(-1);
      assert.deepEqual(goal!.warnings, [
        `${name(web)} has no CI checks, so its PR needs a person to merge it.`,
        `${name(web)}'s main branch needs a person's approving review before anything merges.`,
        `${name(api)} has no APPROVAL_POLICY.md on main, so its PR needs a person to merge it.`,
        `${name(local)} isn't on GitHub, so its PR needs a person to merge it.`,
      ]);
      assert.match(text(result), /Its card warns: /);
      assert.ok(asked.some((p) => p === '/repos/acme/web/branches/main/protection'));
    } finally {
      await manager.shutdown();
    }
  });
});

describe('auto-merge for a goal’s PRs (issue #72)', () => {
  const PR = 'https://github.com/acme/web/pull/12';
  const OTHER = 'https://github.com/acme/web/pull/13';

  /**
   * An office whose web repo has Auto-merge off, an approved goal with one task
   * there, and its worker with a PR up on a commit a review approved; plus,
   * with `outsider`, a worker on no goal with a PR in the same repo. The PR
   * watcher is a stand-in that merges as `merge` says.
   */
  async function goalWithPr(opts: { merge?: { merged: boolean; message: string } } = {}) {
    const o = office((cfg) => {
      cfg.agents.review.enabled = false;
    });
    o.cfg.repos.automation = { [o.web]: { autoMerge: false, review: false } } as never;
    o.repos.setMeta('pam_goals', '1');
    // A goal's hire takes its checkout at once here, as the plan would at Start work.
    const hire = o.manager.hire.bind(o.manager);
    o.manager.hire = (req, hireOpts = {}) => hire(req, { ...hireOpts, worktree: true });
    await o.pam().callTool('propose_plan', { title: 'Login', tasks: [{ title: 'Fix login', repo: o.web, brief: 'Fix the login button', size: 'S' }, { title: 'Docs', repo: o.api, brief: 'Document it', after: [1], size: 'S' }] });
    const [proposed] = o.manager.goals.list();
    o.manager.goalAction(proposed!.id, 'approve');
    await until(() => o.manager.listAgents().some((a) => a.goalId === proposed!.id));
    const worker = o.manager.listAgents().find((a) => a.goalId === proposed!.id)!;
    const outsider = await hire({ task: 'Fix the footer', repo: o.web, kind: 'ask' }, { worktree: true });
    const merges: string[] = [];
    const ready = new Map<string, MergeReadiness>();
    for (const [agent, pr] of [[worker, PR], [outsider, OTHER]] as const) {
      writeFileSync(join(agent.worktreePath, `${agent.id}.md`), 'x\n');
      execFileSync('git', ['-C', agent.worktreePath, 'add', '.']);
      execFileSync('git', ['-C', agent.worktreePath, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'change']);
      const sha = execFileSync('git', ['-C', agent.worktreePath, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
      const runner = o.runners.find((r) => r === o.manager['live'].get(agent.id)!.runner)!;
      runner.reply(`Opened ${pr}`);
      o.manager['live'].get(agent.id)!.record.approvedSha = sha;
      ready.set(agent.id, { sha, checks: 'green', mergeable: true, base: 'main', changesRequested: false, openComments: 0 });
    }
    await settle();
    o.manager['prWatcher'] = {
      merge: async (prUrl: string) => (merges.push(prUrl), opts.merge ?? { merged: true, message: 'Squash-merged.' }),
      upsertNote: async () => {},
      checkNow: () => {},
      unwatch: () => {},
      stop() {},
    } as never;
    const judge = (agentId: string, pr: string, r: Partial<MergeReadiness> = {}) => o.manager['maybeMerge'](o.manager['live'].get(agentId)!, pr, { ...ready.get(agentId)!, ...r });
    return { ...o, goal: proposed!, worker, outsider, merges, judge };
  }

  it('merges a goal PR that passes every guard rail with the repo switch off, starts the next task, and leaves a PR outside the goal alone', async () => {
    const { manager, goal, worker, outsider, merges, judge, repos } = await goalWithPr();
    try {
      assert.equal(repos.getGoal(goal.id)!.tasks[0]!.state, 'pr_open');
      await judge(outsider.id, OTHER);
      assert.deepEqual(merges, [], 'not part of the goal');
      await judge(worker.id, PR);
      assert.deepEqual(merges, [PR]);
      await until(() => repos.getGoal(goal.id)!.tasks[1]!.state === 'working');
      const now = repos.getGoal(goal.id)!;
      assert.deepEqual(now.tasks.map((t) => t.state), ['merged', 'working']);
      assert.ok(manager.listAgents().some((a) => a.goalId === goal.id && a.id !== worker.id), '#2 has a worker');
      assert.equal(repos.automation.listDecisions(worker.repoPath!).find((d) => d.subject === PR && !d.allowed), undefined);
    } finally {
      await manager.shutdown();
    }
  });

  it('keeps a goal PR that fails a guard rail open, puts its task at Needs you with the reason, and tells Pam once', async () => {
    const { manager, goal, worker, merges, judge, repos, pamSaid } = await goalWithPr();
    try {
      await judge(worker.id, PR, { changesRequested: true });
      await judge(worker.id, PR, { changesRequested: true, openComments: 1 });
      manager.goals.flush();
      assert.deepEqual(merges, []);
      const [task] = repos.getGoal(goal.id)!.tasks;
      assert.equal(task!.state, 'needs_you');
      assert.equal(task!.reason, "Its PR didn't merge itself. Checks passed, but a person needs to merge: a person requested changes.");
      const told = pamSaid().filter((m) => m.role === 'agent' && m.text.startsWith('**Mission: Login**'));
      assert.equal(told.length, 1);
      assert.match(told[0]!.text, /#1 Fix login: Its PR didn't merge itself\./);
      // A paused goal's PR waits for a person like any other.
      manager.goalAction(goal.id, 'pause');
      await judge(worker.id, PR, { openComments: 0 });
      assert.deepEqual(merges, []);
    } finally {
      await manager.shutdown();
    }
  });

  it('does not merge a goal PR whose goal was paused while its risk was being judged', async () => {
    const { manager, goal, worker, merges, judge, repos } = await goalWithPr();
    try {
      const prRisk = manager['prRisk'].bind(manager);
      let paused = false;
      manager['prRisk'] = async (record: never, sha: string) => {
        if (!paused) {
          paused = true;
          manager.goalAction(goal.id, 'pause');
        }
        return prRisk(record, sha);
      };
      await judge(worker.id, PR);
      assert.deepEqual(merges, []);
      assert.equal(repos.getGoal(goal.id)!.tasks[0]!.state, 'pr_open', 'held by the pause, not refused');
      // Resumed, the same PR is judged afresh and merges.
      manager.goalAction(goal.id, 'resume');
      await judge(worker.id, PR);
      assert.deepEqual(merges, [PR]);
    } finally {
      await manager.shutdown();
    }
  });

  it('holds a goal PR whose check failed, or that conflicts, at Needs you with why, and tells Pam once for each', async () => {
    const { manager, goal, worker, merges, judge, repos, pamSaid } = await goalWithPr();
    try {
      const told = () => pamSaid().filter((m) => m.role === 'agent' && m.text.startsWith('**Mission: Login**'));
      await judge(worker.id, PR, { checks: 'failed' });
      await judge(worker.id, PR, { checks: 'failed' });
      manager.goals.flush();
      assert.deepEqual(merges, []);
      let [task] = repos.getGoal(goal.id)!.tasks;
      assert.deepEqual([task!.state, task!.reason], ['needs_you', "Its PR didn't merge itself. A check failed, so it waits for a fix."]);
      assert.equal(told().length, 1);
      await judge(worker.id, PR, { mergeable: false });
      manager.goals.flush();
      [task] = repos.getGoal(goal.id)!.tasks;
      assert.equal(task!.reason, "Its PR didn't merge itself. It conflicts with main, so it waits for a fix.");
      assert.equal(told().length, 2);
      assert.deepEqual(merges, []);
    } finally {
      await manager.shutdown();
    }
  });

  it('counts a PR the user merged by hand as merged, and the goal carries on', async () => {
    const { manager, goal, worker, repos } = await goalWithPr();
    try {
      await manager['handlePrEvent']({ agentId: worker.id, prUrl: PR, merged: true } as never);
      await until(() => repos.getGoal(goal.id)!.tasks[1]!.state === 'working');
      assert.deepEqual(repos.getGoal(goal.id)!.tasks.map((t) => t.state), ['merged', 'working']);
    } finally {
      await manager.shutdown();
    }
  });

  it('puts a goal task in the normal queue when every desk is taken', async () => {
    const o = office((cfg) => {
      cfg.agents.maxConcurrent = 1;
    });
    o.repos.setMeta('pam_goals', '1');
    try {
      await o.pam().callTool('propose_plan', { title: 'Two at once', tasks: [{ title: 'A', repo: o.web, brief: 'Do A', size: 'M' }, { title: 'B', repo: o.api, brief: 'Do B', size: 'M' }] });
      const [goal] = o.manager.goals.list();
      o.manager.goalAction(goal!.id, 'approve');
      await until(() => o.repos.getGoal(goal!.id)!.tasks[1]!.state !== 'waiting');
      assert.deepEqual(o.repos.getGoal(goal!.id)!.tasks.map((t) => t.state), ['working', 'queued']);
      assert.equal(o.manager.queueView().length, 1);
      assert.match(text(await o.pam().callTool('start_ready_tasks', { goal_id: goal!.id })), /No task is ready to start/);

      // Paused, its hire leaves the door, and a desk that frees seats nobody for it.
      o.manager.goalAction(goal!.id, 'pause');
      assert.equal(o.manager.queueView().length, 0);
      const first = o.manager.listAgents().find((a) => a.goalId === goal!.id)!;
      await o.manager.fire(first.id, { removeWorktree: false });
      await settle();
      assert.deepEqual(o.repos.getGoal(goal!.id)!.tasks.map((t) => t.state), ['failed', 'waiting']);
      assert.equal(o.manager.listAgents().filter((a) => a.goalId === goal!.id).length, 0);
      // Resumed, it is hired at the free desk.
      o.manager.goalAction(goal!.id, 'resume');
      await until(() => o.repos.getGoal(goal!.id)!.tasks[1]!.state === 'working');
      assert.equal(o.manager.listAgents().filter((a) => a.goalId === goal!.id).length, 1);
    } finally {
      await o.manager.shutdown();
    }
  });

  it('starts and briefs nobody for a task whose goal is paused as it is hired: before the worker is made, as it is set up, or as its agent starts', async () => {
    for (const when of ['before', 'setup', 'start'] as const) {
      const o = office();
      o.repos.setMeta('pam_goals', '1');
      try {
        await o.pam().callTool('propose_plan', { title: 'Held', tasks: [{ title: 'A', repo: o.web, brief: 'Do A', size: 'M' }, { title: 'B', repo: o.api, brief: 'Do B', size: 'M' }] });
        const [goal] = o.manager.goals.list();
        let paused = false;
        const pause = () => {
          if (!paused) o.manager.goalAction(goal!.id, 'pause');
          paused = true;
        };
        if (when === 'before') {
          const hire = o.manager.hire.bind(o.manager);
          o.manager.hire = async (req, hireOpts = {}) => (pause(), hire(req, hireOpts));
        }
        if (when === 'setup') {
          const brief = o.manager['buildMemoryBriefing'].bind(o.manager);
          o.manager['buildMemoryBriefing'] = (async (...args: Parameters<typeof brief>) => (pause(), brief(...args))) as never;
        }
        if (when === 'start') {
          const make = o.manager['makeRunner'];
          o.manager['makeRunner'] = ((...args: Parameters<typeof make>) => {
            const runner = make(...args) as InstanceType<typeof FakeRunner>;
            const start = runner.start.bind(runner);
            runner.start = async () => (pause(), start());
            return runner;
          }) as never;
        }
        const made = o.runners.length;
        o.manager.goalAction(goal!.id, 'approve');
        await until(() => paused && o.manager.listAgents().filter((a) => !a.builtInPam).length === 0);
        await settle();
        const fresh = o.runners.slice(made);
        assert.deepEqual(fresh.map((r) => r.prompts), when === 'before' ? [] : [[]], `${when}: no worker was briefed`);
        if (when !== 'before') assert.equal(fresh[0]!.starts, when === 'start' ? 1 : 0, `${when}: its agent started only if the pause came after`);
        assert.ok(fresh.every((r) => r.disposed), `${when}: its runner was stopped`);
        assert.deepEqual(o.repos.getGoal(goal!.id)!.tasks.map((t) => [t.state, t.agentId]), [['waiting', null], ['waiting', null]], when);
        assert.equal(o.manager.goals.get(goal!.id).state, 'paused');
      } finally {
        await o.manager.shutdown();
      }
    }
  });

  it('starts and briefs nobody from the queue for a goal paused as its task is seated, and marks nothing failed', async () => {
    const o = office((cfg) => {
      cfg.agents.maxConcurrent = 1;
    });
    o.repos.setMeta('pam_goals', '1');
    try {
      await o.pam().callTool('propose_plan', { title: 'Door', tasks: [{ title: 'A', repo: o.web, brief: 'Do A', size: 'M' }, { title: 'B', repo: o.api, brief: 'Do B', size: 'M' }] });
      const [goal] = o.manager.goals.list();
      o.manager.goalAction(goal!.id, 'approve');
      await until(() => o.repos.getGoal(goal!.id)!.tasks[1]!.state === 'queued');
      // B is seated once A's desk frees, and the user pauses as it is set up.
      const brief = o.manager['buildMemoryBriefing'].bind(o.manager);
      o.manager['buildMemoryBriefing'] = (async (...args: Parameters<typeof brief>) => (o.manager.goalAction(goal!.id, 'pause'), brief(...args))) as never;
      const made = o.runners.length;
      await o.manager.fire(o.manager.listAgents().find((a) => a.goalId === goal!.id)!.id, { removeWorktree: false });
      await until(() => o.repos.getGoal(goal!.id)!.tasks[1]!.state === 'waiting');
      await settle();
      assert.deepEqual(o.runners.slice(made).map((r) => r.prompts), [[]], 'B was never briefed');
      assert.equal(o.manager.listAgents().filter((a) => a.goalId === goal!.id).length, 0);
      assert.deepEqual(o.repos.getGoal(goal!.id)!.tasks.map((t) => [t.state, t.reason === null]), [['failed', false], ['waiting', true]], 'B is not failed');
    } finally {
      await o.manager.shutdown();
    }
  });

  it('queues the same task for two goals planned alike, rather than taking one for the other', async () => {
    const o = office((cfg) => {
      cfg.agents.maxConcurrent = 1;
    });
    o.repos.setMeta('pam_goals', '1');
    try {
      await o.manager.hire({ task: 'Fix the footer', repo: o.web, kind: 'ask' });
      for (let i = 0; i < 2; i++) await o.pam().callTool('propose_plan', { title: 'Same', tasks: [{ title: 'A', repo: o.web, brief: 'Do A', size: 'M' }] });
      const goals = o.manager.goals.list();
      for (const goal of goals) o.manager.goalAction(goal.id, 'approve');
      await until(() => goals.every((g) => o.repos.getGoal(g.id)!.tasks[0]!.state === 'queued'));
      assert.equal(o.manager.queueView().length, 2);
    } finally {
      await o.manager.shutdown();
    }
  });
});

describe('a goal task whose review stalled or ended (issue #92)', () => {
  /**
   * An approved goal with `tasks` in web, review on, and its first worker
   * reviewed: it committed and said it is ready, so a reviewer was hired.
   */
  async function reviewing(tasks = ['Tokens', 'Toggle']) {
    const o = office();
    o.repos.setMeta('pam_goals', '1');
    const hire = o.manager.hire.bind(o.manager);
    o.manager.hire = (req, hireOpts = {}) => hire(req, { ...hireOpts, worktree: true });
    await o.pam().callTool('propose_plan', { title: 'Chain', tasks: tasks.map((title) => ({ title, repo: o.web, brief: `Add the ${title.toLowerCase()}`, size: 'S' })) });
    const [goal] = o.manager.goals.list();
    o.manager.goalAction(goal!.id, 'approve');
    await until(() => o.manager.listAgents().some((a) => a.goalId === goal!.id));
    const worker = o.manager.listAgents().find((a) => a.goalId === goal!.id)!;
    const runnerOf = (id: string) => o.runners.find((r) => r === o.manager['live'].get(id)!.runner)!;
    writeFileSync(join(worker.worktreePath, 'tokens.css'), ':root {}\n');
    execFileSync('git', ['-C', worker.worktreePath, 'add', '.']);
    execFileSync('git', ['-C', worker.worktreePath, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'tokens']);
    const sha = execFileSync('git', ['-C', worker.worktreePath, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    runnerOf(worker.id).reply(`The tokens are in.\nREADY_FOR_REVIEW: ${sha}`);
    const reviewerOf = () => o.manager['live'].get(worker.id)?.record.reviewerId ?? null;
    await until(() => !!reviewerOf());
    const task = (n: number) => o.repos.getGoal(goal!.id)!.tasks[n - 1]!;
    const act = (action: string) => o.manager.goalMessage({ type: 'goal.task.action', goalId: goal!.id, n: 1, action });
    return { ...o, goal: goal!, worker, sha, runnerOf, reviewerOf, task, act };
  }

  const NEXT = 'Retry for a new review, or Count it as reviewed to go on without one.';

  it('puts the task at Needs you, not Working, when the user ends the review in chat', async () => {
    const o = await reviewing();
    try {
      assert.equal(o.task(1).state, 'working');
      await o.manager.dismissReviewer(o.reviewerOf()!, 'dismissed');
      await settle();
      assert.equal(o.manager['live'].get(o.worker.id)!.record.status, 'idle');
      assert.equal(o.task(1).state, 'needs_you');
      assert.equal(o.task(1).reviewStuck, true);
      assert.equal(o.task(1).reason, `${o.worker.name}'s review was ended before it passed. ${NEXT}`);
      assert.equal(o.task(2).state, 'waiting');
    } finally {
      await o.manager.shutdown();
    }
  });

  it('puts the task at Needs you when its review stalls, and Retry sends the reviewer home and starts a new review', async () => {
    const o = await reviewing();
    try {
      const first = o.reviewerOf()!;
      mock.timers.enable({ apis: ['setTimeout'] });
      try {
        o.runnerOf(first).reply('Still reading the diff.');
        for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
        mock.timers.tick(10 * 60_000);
      } finally {
        mock.timers.reset();
      }
      assert.equal(o.manager['live'].get(o.worker.id)!.record.bubble, 'Review stalled');
      assert.equal(o.task(1).state, 'needs_you');
      assert.equal(o.task(1).reviewStuck, true);
      assert.match(o.task(1).reason!, /review stalled: .+ have both been idle for 10 minutes\. Retry for a new review/);

      await o.act('retry');
      assert.ok(!o.manager.listAgents().some((a) => a.id === first), 'the stuck reviewer went home');
      assert.ok(o.reviewerOf() && o.reviewerOf() !== first, 'a new reviewer took it');
      assert.equal(o.task(1).state, 'working');
      assert.equal(o.task(1).reviewStuck, undefined);
    } finally {
      await o.manager.shutdown();
    }
  });

  it('counts a task with no PR of its own as reviewed: its latest commit is approved, it is done, and the next task starts', async () => {
    const o = await reviewing();
    try {
      await assert.rejects(o.act('review_passed'), /^GoalError: Task #1's review hasn't stalled or stopped, so there is nothing to count as reviewed\.$/);
      const first = o.reviewerOf()!;
      await o.manager.dismissReviewer(first, 'dismissed');
      await o.act('review_passed');
      await until(() => o.task(2).state === 'working');
      assert.equal(o.task(1).state, 'done');
      assert.equal(o.repos.getAgent(o.worker.id)!.approvedSha, o.sha);
      assert.ok(!o.manager.listAgents().some((a) => a.id === o.worker.id), 'its worker was marked done');
    } finally {
      await o.manager.shutdown();
    }
  });

  it('counts the last task in its repo as reviewed by telling its worker to open the PR, and sends a stalled reviewer home', async () => {
    const o = await reviewing(['Tokens']);
    try {
      const first = o.reviewerOf()!;
      // A stalled review, as the office marks it, with its reviewer idle but still at the desk.
      o.manager['live'].get(first)!.record.status = 'idle';
      const live = o.manager['live'].get(o.worker.id)!;
      o.manager.goals.reviewStuck(live.record, `${o.worker.name}'s review stalled.`);
      live.stallShown = true;
      o.manager['setStatus'](live, 'needs_you', 'Review stalled');
      assert.equal(o.task(1).state, 'needs_you');

      await o.act('review_passed');
      assert.ok(!o.manager.listAgents().some((a) => a.id === first), 'the stalled reviewer went home');
      assert.equal(o.reviewerOf(), null);
      assert.equal(o.repos.getAgent(o.worker.id)!.approvedSha, o.sha);
      await until(() => o.runnerOf(o.worker.id).prompts.some((p) => p.includes(`The review passed for ${o.sha.slice(0, 7)}.`)));
      assert.equal(o.task(1).state, 'working');
      assert.equal(o.task(1).reviewStuck, undefined);
    } finally {
      await o.manager.shutdown();
    }
  });

  it("refuses to count work as reviewed while it has changes that aren't committed", async () => {
    const o = await reviewing();
    try {
      await o.manager.dismissReviewer(o.reviewerOf()!, 'dismissed');
      writeFileSync(join(o.worker.worktreePath, 'draft.css'), 'body {}\n');
      await assert.rejects(o.act('review_passed'), new RegExp(`^GoalError: ${o.worker.name} has changes that aren't committed yet\\. Ask them to commit, then try again\\.$`));
      assert.equal(o.task(1).state, 'needs_you');
      assert.equal(o.task(1).reviewStuck, true);
      assert.equal(o.repos.getAgent(o.worker.id)!.approvedSha ?? null, null);
    } finally {
      await o.manager.shutdown();
    }
  });

  it('lets Pam retry a stuck review once, then has her ask the user', async () => {
    const o = await reviewing();
    try {
      await o.manager.dismissReviewer(o.reviewerOf()!, 'dismissed');
      const retried = await o.pam().callTool('retry_task', { goal_id: o.goal.id, task: 1 });
      assert.equal(text(retried), 'Retried task #1 Tokens. It is now working.');
      assert.ok(o.reviewerOf(), 'a new reviewer took it');

      await o.manager.dismissReviewer(o.reviewerOf()!, 'dismissed');
      const again = await o.pam().callTool('retry_task', { goal_id: o.goal.id, task: 1 });
      assert.equal(again.isError, true);
      assert.equal(text(again), 'You already retried task #1 once, so ask the user what to do next. The Missions tab has its buttons.');
      assert.equal(o.task(1).state, 'needs_you');
      // The user still can.
      await o.act('retry');
      assert.equal(o.task(1).state, 'working');
    } finally {
      await o.manager.shutdown();
    }
  });
});
