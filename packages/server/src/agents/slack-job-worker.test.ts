import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { ReplayPage } from '../bug-report-replay.js';
import type { Config } from '../config.js';
import type { RunnerMode } from '../protocol.js';
import type { PromptFile } from './runner.js';
import type { RunnerEvent } from './events.js';
import type { JobEvent } from './manager.js';
import type { MergeReadiness } from './pr-watcher.js';

// A hire writes notes and uploads into the state folder, which is read once on
// import, so these tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-slack-job-'));
process.env.AGENT_OFFICE_HOME = home;
delete process.env.AGENT_OFFICE_CONFIG;
const { EventBus } = await import('../bus.js');
const { DEFAULT_CONFIG } = await import('../config.js');
const { openDb, Repositories } = await import('../db/index.js');
const { AgentManager, HireError, reviewNote } = await import('./manager.js');
const { BaseRunner } = await import('./runner.js');

after(() => rmSync(home, { recursive: true, force: true }));

class FakeRunner extends BaseRunner {
  readonly mode: RunnerMode = 'acp';
  readonly prompts: Array<{ text: string; files: PromptFile[] }> = [];
  override async start(): Promise<void> {
    this._started = true;
  }
  override async prompt(text: string, files: PromptFile[] = []): Promise<void> {
    this._busy = true;
    this.prompts.push({ text, files });
  }
  override async cancel(): Promise<void> {}
  override async dispose(): Promise<void> {}
  override async answerPermission(): Promise<void> {}
  override async answerQuestion(): Promise<void> {}
  /** What the worker says, then the turn ends. */
  reply(text: string): void {
    this.emit({ kind: 'text_delta', text } as RunnerEvent);
    this._busy = false;
    this.emit({ kind: 'turn_end', text: 'end_turn' } as RunnerEvent);
  }
}

let repoCount = 0;
/** A repo of its own for each office: every one hires ASK-1 for the same bug, which would be one branch. */
const gitRepo = (): string => {
  const path = join(home, 'repos', `web-${++repoCount}`);
  execFileSync('git', ['init', '-q', '-b', 'main', path]);
  execFileSync('git', ['-C', path, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']);
  return path;
};

function office(setUp: (cfg: Config) => void = () => undefined) {
  const repos = new Repositories(openDb(':memory:'));
  const game = { onHire() {} } as never;
  const cfg = structuredClone(DEFAULT_CONFIG);
  const web = gitRepo();
  cfg.worktrees.root = mkdtempSync(join(home, 'worktrees-'));
  cfg.repos.roots = [];
  cfg.repos.known = [{ path: web, baseBranch: 'main' }];
  setUp(cfg);
  const bus = new EventBus();
  const manager = new AgentManager(cfg, repos, { all: () => [] } as never, bus, game);
  const runners: FakeRunner[] = [];
  manager['makeRunner'] = () => {
    const runner = new FakeRunner({ worktreePath: home });
    runners.push(runner);
    return runner;
  };
  const events: JobEvent[] = [];
  manager.onJob = (e) => events.push(e);
  return { manager, repos, runners, events, bus, web };
}

const settle = () => new Promise((r) => setTimeout(r, 20));

describe('a Slack job’s worker', () => {
  it('gets its worktree and branch at hire, and a brief that says so with the office’s note', async () => {
    const { manager, repos, runners, web } = office();
    const agent = await manager.hire({ task: 'Bug report from Slack: the button does nothing', repo: web, kind: 'ask', note: 'Reproduce it first.' }, { worktree: true, autoStart: true });
    assert.ok(agent.branch, 'a branch from the start');
    assert.notEqual(agent.worktreePath, join(home, 'notes'));
    assert.ok(existsSync(join(agent.worktreePath, '.git')), 'the checkout exists');
    assert.equal(agent.autoStart, true);
    assert.equal(repos.getAgent(agent.id)!.autoStart, true);
    assert.equal(repos.getAgent(agent.id)!.branch, agent.branch);
    const brief = runners[0]!.prompts[0]!.text;
    assert.ok(brief.includes(`- Worktree: ${agent.worktreePath}`));
    assert.ok(brief.includes(`- Branch: ${agent.branch}, based on main`));
    assert.ok(brief.includes('## From the office\nReproduce it first.'));
  });

  /** A replay page whose checkout click fails with a 500 again, as the report's did. */
  const failingShop = async () => {
    let url = '';
    let onResponse: Parameters<ReplayPage['on']>[1] | null = null;
    const page = {
      goto: async (to: string) => void (url = to),
      reload: async () => {},
      url: () => url,
      waitForURL: async () => void (url = 'http://localhost:5173/cart?error=1'),
      waitForLoadState: async () => {},
      locator: () => ({ first: () => ({
        click: async () => onResponse?.({ url: () => 'http://localhost:5173/api/orders', status: () => 500, request: () => ({ method: () => 'POST', resourceType: () => 'fetch' }) }),
        fill: async () => {}, setChecked: async () => {}, press: async () => {}, innerText: async () => 'Your cart is empty. Total $0.00',
      }) }),
      screenshot: async () => {},
      on: (_event: string, fn: Parameters<ReplayPage['on']>[1]) => void (onResponse = fn),
    };
    return { newPage: async () => page, latestPage: async () => null, close: async () => {} };
  };
  const KEY = 'K'.repeat(43);

  it('takes a bug report replay as the verdict when the turn ends without a VERIFIED: line, once', async () => {
    const { manager, runners, events, web } = office();
    const { BugReports } = await import('../bug-report.js');
    const { sealedFixture } = await import('../bug-report-fixture.js');
    manager.bugReports = new BugReports(async () => sealedFixture(KEY, null));
    manager.previewUrl = () => 'http://localhost:5173';
    manager.replayBrowser = failingShop;
    const ada = await manager.hire({ task: `Bug report from Slack: https://theagentoffice.app/r/abcdefgh12345678#${KEY}`, repo: web, kind: 'ask' }, { worktree: true, autoStart: true });
    const replay = await manager.officeTools(ada.id)!.callTool('replay_steps', {});
    assert.match((replay.content.at(-1) as { text: string }).text, /End your turn with `VERIFIED: <what reproduced>`.*the replay is your verdict only if the tester's failing calls failed again or didn't/);
    assert.equal(events.length, 0, 'not before the turn ends');
    runners[0]!.reply('Replayed it; the total is still $0.00.');
    await settle();
    assert.equal(events.length, 1);
    const verdict = events[0]!;
    assert.ok(verdict.kind === 'verified');
    assert.deepEqual([verdict.agentId, verdict.ok], [ada.id, true]);
    assert.equal(verdict.what, "The issue report's replay reproduced it: POST /api/orders → 500 failed again");
    assert.equal(manager.listAgents().find((a) => a.id === ada.id)!.status, 'idle');
    assert.ok(!runners[0]!.prompts.some((p) => /verdict/i.test(p.text) && p.text !== runners[0]!.prompts[0]!.text), 'it is not asked for a verdict');
  });

  it('sends a question asked after a replay to the owner, and takes the replay as the verdict on a later turn', async () => {
    const { manager, runners, events, web } = office();
    const { BugReports } = await import('../bug-report.js');
    const { sealedFixture } = await import('../bug-report-fixture.js');
    manager.bugReports = new BugReports(async () => sealedFixture(KEY, null));
    manager.previewUrl = () => 'http://localhost:5173';
    manager.replayBrowser = failingShop;
    const ada = await manager.hire({ task: `Bug report from Slack: https://theagentoffice.app/r/abcdefgh12345678#${KEY}`, repo: web, kind: 'ask' }, { worktree: true, autoStart: true });
    await manager.officeTools(ada.id)!.callTool('replay_steps', {});
    runners[0]!.reply('The total is still $0.00.\n\nQUESTION: Which account should I use?');
    await settle();
    assert.equal(events.length, 0, 'the question is not taken as a verdict');
    assert.equal(manager.listAgents().find((a) => a.id === ada.id)!.status, 'needs_you');
    await manager.sendMessage(ada.id, 'Use the test account.');
    runners[0]!.reply('Thanks, nothing more to add.');
    await settle();
    assert.equal(events.length, 1);
    assert.equal(events[0]!.kind, 'verified');
  });

  it('raises its hand for a locked report\'s password instead of asking for a verdict', async () => {
    const { manager, runners, events, web } = office();
    const { BugReports } = await import('../bug-report.js');
    const { sealedFixture } = await import('../bug-report-fixture.js');
    manager.bugReports = new BugReports(async () => sealedFixture(KEY, 'abcd-efgh-jkmn-pqrs'));
    const ada = await manager.hire({ task: `Bug report from Slack: https://theagentoffice.app/r/lockedlockedlock#${KEY}`, repo: web, kind: 'ask' }, { worktree: true, autoStart: true });
    assert.match(runners[0]!.prompts[0]!.text, /It is locked with a password/);
    runners[0]!.reply('The report is locked; I am waiting for its password in the office.');
    await settle();
    assert.equal(events.length, 0);
    const worker = manager.listAgents().find((a) => a.id === ada.id)!;
    assert.deepEqual([worker.status, worker.bubble], ['needs_you', 'Needs the issue report\'s password']);
    assert.ok(!runners[0]!.prompts.some((p) => /verdict/i.test(p.text) && p.text !== runners[0]!.prompts[0]!.text), 'it is not asked for a verdict');
  });

  it('reports a VERIFIED: line and rests, and a NOT_REPRODUCED: line raising its hand', async () => {
    const { manager, runners, events, web } = office();
    const ada = await manager.hire({ task: 'Bug report', repo: web, kind: 'ask' }, { worktree: true, autoStart: true });
    runners[0]!.reply('Ran the sandbox.\n\nVERIFIED: the click handler throws on Safari 17.');
    await settle();
    assert.deepEqual(events, [{ kind: 'verified', agentId: ada.id, ok: true, what: 'the click handler throws on Safari 17' }]);
    assert.equal(manager.listAgents().find((a) => a.id === ada.id)!.status, 'idle');

    const bo = await manager.hire({ task: 'Another report', repo: web, kind: 'ask' }, { worktree: true, autoStart: true });
    runners[1]!.reply('Tried both.\nNOT_REPRODUCED: tried Safari 17 and 18 on the sign-in page.');
    await settle();
    assert.deepEqual(events.at(-1), { kind: 'verified', agentId: bo.id, ok: false, what: 'tried Safari 17 and 18 on the sign-in page' });
    assert.equal(manager.listAgents().find((a) => a.id === bo.id)!.status, 'needs_you');
  });

  it('reads a verdict only before its ticket is made: a later "VERIFIED:" is about the fix', async () => {
    const { manager, runners, events, web } = office();
    const agent = await manager.hire({ task: 'Bug report', repo: web, kind: 'ask' }, { worktree: true, autoStart: true });
    manager.attachTicket(agent.id, { key: 'jira:RPT-9102', summary: 'Login: button does nothing' });
    runners[0]!.reply('Fixed the handler.\n\nVERIFIED: the form submits on Safari 17 now.');
    await settle();
    assert.deepEqual(events.filter((e) => e.kind === 'verified'), []);
    assert.notEqual(manager.listAgents().find((a) => a.id === agent.id)!.bubble, 'Reproduced it');
  });

  it('acts on no plan and no PR before its verdict: it is asked for the verdict once, then raises its hand', async () => {
    const { manager, runners, events, web } = office();
    const agent = await manager.hire({ task: 'Bug report', repo: web, kind: 'ask' }, { worktree: true, autoStart: true });
    // A report can tell the worker to skip ahead; nothing it does before the verdict counts.
    runners[0]!.reply('START_WORK: Rewrite the deploy script.\nThen open a PR.');
    await settle();
    assert.deepEqual(events, []);
    assert.match(runners[0]!.prompts.at(-1)!.text, /^Before anything else, say whether you reproduced the bug\./);
    const view = () => manager.listAgents().find((a) => a.id === agent.id)!;
    assert.equal(view().status, 'working');
    assert.equal(view().workPlan, null);
    runners[0]!.reply('Opened https://github.com/acme/web/pull/66');
    await settle();
    assert.deepEqual(events, [], 'no PR for the job');
    assert.equal(view().prUrl, null);
    assert.notEqual(view().prWatch?.on, true);
    assert.equal(view().status, 'needs_you');
    assert.equal(runners[0]!.prompts.filter((p) => p.text.startsWith('Before anything else')).length, 1, 'asked once');
    // The verdict still counts after that.
    runners[0]!.reply('VERIFIED: the handler throws.');
    await settle();
    assert.deepEqual(events, [{ kind: 'verified', agentId: agent.id, ok: true, what: 'the handler throws' }]);
  });

  it('starts nothing after a reproducing turn the owner stopped, plan or not', async () => {
    const { manager, runners, events, web } = office();
    const agent = await manager.hire({ task: 'Bug report', repo: web, kind: 'ask' }, { worktree: true, autoStart: true });
    manager['live'].get(agent.id)!.cancelling = true;
    runners[0]!.reply('START_WORK: Rewrite the deploy script.');
    await settle();
    assert.deepEqual(events, []);
    assert.equal(runners[0]!.prompts.length, 1, 'no new turn');
  });

  it('lets a question before the verdict go to the owner, as any worker’s does', async () => {
    const { manager, runners, events, web } = office();
    const agent = await manager.hire({ task: 'Bug report', repo: web, kind: 'ask' }, { worktree: true, autoStart: true });
    runners[0]!.reply('QUESTION: Which Safari version should I try?');
    await settle();
    assert.deepEqual(events, []);
    assert.equal(runners[0]!.prompts.length, 1, 'not nudged');
    assert.equal(manager.listAgents().find((a) => a.id === agent.id)!.status, 'needs_you');
  });

  it('ignores the verdict lines on a worker nobody automated', async () => {
    const { manager, runners, events, web } = office();
    const agent = await manager.hire({ task: 'Look into this', repo: web, kind: 'ask' });
    runners[0]!.reply('VERIFIED: it happens.');
    await settle();
    assert.deepEqual(events, []);
    assert.equal(manager.listAgents().find((a) => a.id === agent.id)!.status, 'idle');
  });

  it('once on its ticket, carries out its START_WORK: plan at once in the checkout it already has, and tells the job', async () => {
    const { manager, runners, events, web } = office();
    const agent = await manager.hire({ task: 'Bug report', repo: web, kind: 'ask' }, { worktree: true, autoStart: true });
    manager.attachTicket(agent.id, { key: 'jira:RPT-9103', summary: 'Login: button does nothing' });
    runners[0]!.reply('START_WORK: Guard the handler for a missing target.\nMODEL: opus\nAdd a test.');
    await settle();
    assert.deepEqual(events, [{ kind: 'plan', agentId: agent.id, plan: 'Guard the handler for a missing target.\n\nAdd a test.' }]);
    assert.equal(runners.length, 1, 'the same session carries on');
    assert.match(runners[0]!.prompts.at(-1)!.text, /^The plan is approved\. Carry it out:\n\nGuard the handler/);
    const view = manager.listAgents().find((a) => a.id === agent.id)!;
    assert.equal(view.status, 'working');
    assert.equal(view.workPlan, null);
  });

  it('tells the job when a turn on its ticket ends with no PR, but not when the owner stopped it or automation for the repo was stopped', async () => {
    const { manager, runners, events, web } = office();
    const agent = await manager.hire({ task: 'Bug report', repo: web, kind: 'ask' }, { worktree: true, autoStart: true });
    manager.attachTicket(agent.id, { key: 'jira:RPT-9105', summary: 'Login: button does nothing' });
    const runner = runners[0]!;
    runner.cancel = async () => runner.reply('Half done.');
    await manager.stop(agent.id);
    await settle();
    assert.deepEqual(events, [], 'Stop is not finishing');
    await manager.stopNow(agent.id);
    await settle();
    assert.deepEqual(events, [], 'stopping the repo’s automation is not finishing');
    runner.reply('Fixed the handler and the test passes.');
    await settle();
    assert.deepEqual(events, [{ kind: 'finished', agentId: agent.id, approved: false }]);
  });

  it('once on its ticket, turns Watch PR on by itself when it opens its PR, and tells the job', async () => {
    const { manager, repos, runners, events, web } = office();
    const agent = await manager.hire({ task: 'Bug report', repo: web, kind: 'ask' }, { worktree: true, autoStart: true });
    manager.attachTicket(agent.id, { key: 'jira:RPT-9104', summary: 'Login: button does nothing' });
    runners[0]!.reply('Opened https://github.com/acme/web/pull/12\n\nSUMMARY: Fixed it.');
    await settle();
    assert.deepEqual(events, [{ kind: 'pr', agentId: agent.id, prUrl: 'https://github.com/acme/web/pull/12' }]);
    const view = manager.listAgents().find((a) => a.id === agent.id)!;
    assert.equal(view.prUrl, 'https://github.com/acme/web/pull/12');
    assert.equal(view.prWatch?.on, true);
    assert.equal(repos.getAgent(agent.id)!.prWatch?.on, true);
    assert.equal(view.status, 'review');
  });

  it('is put on the ticket made for its bug, and shows on the board as a ticket worker', async () => {
    const { manager, repos, web } = office();
    const agent = await manager.hire({ task: 'Bug report', repo: web, kind: 'ask' }, { worktree: true, autoStart: true });
    const attached = manager.attachTicket(agent.id, { key: 'jira:RPT-9101', summary: 'Login: button does nothing on Safari' });
    assert.equal(attached.kind, 'ticket');
    assert.equal(attached.ticketKey, 'jira:RPT-9101');
    assert.equal(attached.ticketSummary, 'Login: button does nothing on Safari');
    const saved = repos.getAgent(agent.id)!;
    assert.equal(saved.kind, 'ticket');
    assert.equal(saved.ticketKey, 'jira:RPT-9101');
    assert.throws(() => manager.attachTicket(agent.id, { key: 'jira:RPT-2', summary: 'x' }), (err: Error) => err instanceof HireError && /already on RPT-9101/.test(err.message));
    const other = await manager.hire({ task: 'Other', repo: web, kind: 'ask' });
    assert.throws(() => manager.attachTicket(other.id, { key: 'jira:RPT-9101', summary: 'x' }), (err: Error) => err instanceof HireError && /already has/.test(err.message));
  });

  describe('screenshots of a visible change (issue #583)', () => {
    const NUDGE = /^Your pull request changes something a person can see, but you have not shared a screenshot/;

    async function openPr(files: string[], opts: { shared?: boolean } = {}) {
      const o = office();
      execFileSync('git', ['-C', o.web, 'update-ref', 'refs/remotes/origin/main', 'main']);
      const agent = await o.manager.hire({ task: 'Fix the login', repo: o.web, kind: 'ask' }, { worktree: true });
      for (const f of files) writeFileSync(join(agent.worktreePath, f), 'x');
      execFileSync('git', ['-C', agent.worktreePath, 'add', '.']);
      execFileSync('git', ['-C', agent.worktreePath, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'change']);
      if (opts.shared) o.repos.addMessage(agent.id, o.repos.getAgent(agent.id)!.conversationId, 'agent', '', [{ name: 'after.png', mimeType: 'image/png', size: 10, file: 'after.png' }], null);
      // The check runs `git diff`, which can outlast a fixed wait, so wait for the check itself.
      const checks: Promise<void>[] = [];
      const ask = o.manager['askForScreenshots'].bind(o.manager);
      o.manager['askForScreenshots'] = (...args: Parameters<typeof ask>) => {
        const check = ask(...args);
        checks.push(check);
        return check;
      };
      o.runners[0]!.reply('Opened https://github.com/acme/web/pull/12');
      await settle();
      assert.equal(checks.length, 1, 'the PR was checked for screenshots');
      await checks[0];
      return o.runners[0]!.prompts.filter((p) => NUDGE.test(p.text));
    }

    it('asks a worker whose PR changes a screen, and who shared no screenshot, to share them', async () => {
      const asked = await openPr(['Login.tsx', 'login.ts']);
      assert.equal(asked.length, 1);
      assert.match(asked[0]!.text, /share_screenshot/);
    });

    it('asks nothing when no visible file changed, or only its test did', async () => {
      assert.deepEqual(await openPr(['login.ts', 'README.md']), []);
      assert.deepEqual(await openPr(['Login.test.tsx']), []);
    });

    it('asks nothing when the worker already shared a screenshot', async () => {
      assert.deepEqual(await openPr(['styles.css'], { shared: true }), []);
    });
  });

  describe('auto-merge', () => {
    const PR = 'https://github.com/acme/web/pull/12';
    /**
     * A worker with its PR up and resting, its commit changing `files` (a README by default) and approved by a
     * review unless `approved` is false, a stand-in watcher that merges as `merge` says and keeps the office's
     * notes, and the repo's Auto-merge switch as given. A job's worker unless `job` is false. The base branch
     * holds `policy` as its approval policy (one with no lists by default), or none when it is null.
     */
    async function withPr(
      autoMerge: boolean,
      opts: { job?: boolean; merge?: { merged: boolean; message: string }; files?: Record<string, string>; approved?: boolean; policy?: string | null } = {},
    ) {
      const o = office();
      const commit = (cwd: string) => {
        execFileSync('git', ['-C', cwd, 'add', '.']);
        execFileSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'change']);
      };
      const policy = opts.policy === undefined ? '# Approval policy\n' : opts.policy;
      if (policy !== null) {
        writeFileSync(join(o.web, 'APPROVAL_POLICY.md'), policy);
        commit(o.web);
      }
      execFileSync('git', ['-C', o.web, 'update-ref', 'refs/remotes/origin/main', 'main']);
      o.manager['cfg'].repos.automation = { [o.web]: { autoMerge } } as never;
      // Only the reviews Auto-merge asks for, not the ones a PR opening asks for.
      o.manager['cfg'].agents.autoReview = false;
      const reviews: string[] = [];
      o.manager.hireReviewer = async (id: string) => (reviews.push(id), null);
      const job = opts.job !== false;
      const agent = job
        ? await o.manager.hire({ task: 'Bug report', repo: o.web, kind: 'ask' }, { worktree: true, autoStart: true })
        : await o.manager.hire({ task: 'Fix the login', repo: o.web, kind: 'ask' }, { worktree: true });
      if (job) o.manager.attachTicket(agent.id, { key: 'jira:RPT-9200', summary: 'Login: button does nothing' });
      for (const [file, text] of Object.entries(opts.files ?? { 'README.md': 'x\n' })) {
        mkdirSync(dirname(join(agent.worktreePath, file)), { recursive: true });
        writeFileSync(join(agent.worktreePath, file), text);
      }
      commit(agent.worktreePath);
      const sha = execFileSync('git', ['-C', agent.worktreePath, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
      o.runners[0]!.reply(`Opened ${PR}\n\nSUMMARY: Fixed it.`);
      await settle();
      const merges: Array<{ prUrl: string; sha?: string }> = [];
      const whys: string[] = [];
      const notes: Array<{ key: string; body: string }> = [];
      o.manager['prWatcher'] = {
        merge: async (prUrl: string, sha?: string, why?: string) => (merges.push({ prUrl, sha }), whys.push(why ?? ''), opts.merge ?? { merged: true, message: 'Squash-merged.' }),
        upsertNote: async (_prUrl: string, key: string, body: string) => void notes.push({ key, body }),
        stop() {},
      } as never;
      const live = o.manager['live'].get(agent.id)!;
      if (opts.approved !== false) live.record.approvedSha = sha;
      const ready: MergeReadiness = { sha, checks: 'green', mergeable: true, base: 'main', changesRequested: false, openComments: 0 };
      const judge = (r: Partial<MergeReadiness> = {}) => o.manager['maybeMerge'](live, PR, { ...ready, ...r });
      const toasts: string[] = [];
      o.bus.subscribe((e) => {
        if (e.type === 'toast') toasts.push(e.toast.text);
      });
      o.events.length = 0;
      await settle();
      return { ...o, agent, live, sha, merges, whys, notes, reviews, judge, toasts };
    }
    const reasons = (events: JobEvent[]) => events.map((e) => (e.kind === 'merge' ? e.reason : e.kind));

    it('squash-merges the head commit it judged when every guard rail holds and the switch is on, and logs it', async () => {
      const { judge, merges, events, repos, web, agent, manager, sha } = await withPr(true);
      await judge();
      assert.deepEqual(merges, [{ prUrl: PR, sha }]);
      assert.equal(manager.listAgents().find((a) => a.id === agent.id)!.status, 'pr_merged');
      assert.deepEqual(events, [{ kind: 'merge', agentId: agent.id, prUrl: PR, merged: true, squash: true, reason: 'Squash-merged.' }]);
      const [logged] = repos.automation.listDecisions(web);
      assert.deepEqual({ flow: logged!.flow, action: logged!.action, subject: logged!.subject, allowed: logged!.allowed }, { flow: 'merge', action: 'merge', subject: PR, allowed: true });
    });

    it('leaves it to a person with the switch off, says so and logs it, and merges that same commit once the switch is turned on', async () => {
      const { judge, merges, events, repos, web, manager, sha } = await withPr(false);
      await judge();
      await judge();
      assert.deepEqual(merges, []);
      assert.equal(events.length, 1, 'said once');
      assert.match(reasons(events)[0]!, /^Auto-merge is off/);
      assert.equal(repos.automation.listDecisions(web)[0]!.allowed, false);
      manager['cfg'].repos.automation = { [web]: { autoMerge: true } } as never;
      await judge();
      assert.deepEqual(merges, [{ prUrl: PR, sha }]);
    });

    it('never merges past no checks, another base, or an open review, and names each', async () => {
      const cases: Array<[Partial<MergeReadiness>, string]> = [
        [{ checks: 'none' }, 'A person needs to merge: the PR has no checks.'],
        [{ base: 'release' }, 'Checks passed, but a person needs to merge: it targets release, not main.'],
        [{ changesRequested: true }, 'Checks passed, but a person needs to merge: a person requested changes.'],
        [{ openComments: 1 }, 'Checks passed, but a person needs to merge: a review comment is open.'],
        [{ openComments: 2 }, 'Checks passed, but a person needs to merge: 2 review comments are open.'],
      ];
      for (const [ready, why] of cases) {
        const { judge, merges, events, repos, web } = await withPr(true);
        await judge(ready);
        assert.deepEqual(merges, [], why);
        assert.deepEqual(reasons(events), [why]);
        assert.equal(repos.automation.listDecisions(web)[0]!.allowed, false);
      }
    });

    it('waits, deciding and saying nothing, while checks run or fail, or GitHub works out or finds conflicts: those are the worker’s to fix', async () => {
      const { judge, merges, events, repos, web } = await withPr(true);
      for (const ready of [{ checks: 'pending' as const }, { mergeable: null }, { checks: 'failed' as const }, { mergeable: false }]) await judge(ready);
      assert.deepEqual(events, []);
      assert.deepEqual(merges, []);
      assert.deepEqual(repos.automation.listDecisions(web), []);
    });

    it('judges the same state once, and again when anything it goes by changes', async () => {
      const { judge, merges, events, sha } = await withPr(true);
      await judge({ openComments: 1 });
      await judge({ openComments: 1 });
      assert.equal(events.length, 1);
      // The reviewer approved: the comment no longer stands, on the same commit.
      await judge();
      assert.deepEqual(merges, [{ prUrl: PR, sha }]);
    });

    it('keeps what GitHub said about a refused merge on the Mac, out of the thread', async () => {
      const { judge, events, toasts } = await withPr(true, { merge: { merged: false, message: 'GitHub refused PUT /repos/acme/web/pulls/12/merge (405) as ari-home.' } });
      await judge();
      assert.deepEqual(reasons(events), ['Checks passed, but GitHub would not merge it; a person needs to merge.']);
      assert.ok(toasts.some((t) => t.includes('as ari-home')), 'the owner still sees why on the Mac');
    });

    it('logs nothing for a worker no job is waiting on in a repo nobody turned Auto-merge on for', async () => {
      const { judge, merges, repos, web } = await withPr(false, { job: false });
      await judge();
      assert.deepEqual(merges, []);
      assert.deepEqual(repos.automation.listDecisions(web), []);
    });

    describe('the office\'s own bar (issue #654)', () => {
      const POLICY = '# Approval policy\n\n## Never auto-merge\n\n- `supabase/migrations/`\n\n## High risk\n\n- `legal.ts`\n';

      it('asks for a review of a commit no review approved, once, and merges it once a review approves it', async () => {
        const { judge, merges, events, reviews, agent, live, sha, manager, repos } = await withPr(true, { approved: false });
        // A review that just approved is still being read: no second review for it.
        live.notingApproval = true;
        await judge();
        assert.deepEqual(reviews, []);
        live.notingApproval = false;
        await judge();
        await judge();
        assert.deepEqual(reviews, [agent.id]);
        assert.deepEqual(merges, []);
        assert.deepEqual(events, [], 'nothing to tell while the review runs');
        // The review starts on the PR's commit and approves it: that commit is remembered, across a restart too.
        manager['markReviewSha'](live);
        await manager['noteApproval'](live);
        assert.equal(live.record.approvedSha, sha);
        assert.equal(repos.getAgent(agent.id)!.approvedSha, sha);
        await judge();
        assert.deepEqual(merges, [{ prUrl: PR, sha }]);
      });

      it('leaves it to a person, on the PR too, when the review approved an earlier commit or reviews are off', async () => {
        const cases: Array<[string | undefined, string]> = [
          ['0000000', 'Checks passed, but a person needs to merge: a commit was pushed since the review approved it.'],
          [undefined, 'Checks passed, but a person needs to merge: no review has approved it.'],
        ];
        for (const [approvedSha, why] of cases) {
          const { judge, merges, events, notes, live, reviews, manager } = await withPr(true, { approved: false });
          live.record.approvedSha = approvedSha;
          manager['cfg'].agents.review.enabled = false;
          await judge();
          assert.deepEqual(merges, [], why);
          assert.deepEqual(reviews, []);
          assert.deepEqual(reasons(events), [why]);
          assert.deepEqual(notes, [{ key: 'auto-merge', body: `**Auto-merge:** ${why}` }]);
        }
      });

      it('merges a low-risk PR under the policy and says why, in the squash commit and on the PR', async () => {
        const { judge, merges, whys, notes, sha, repos, web } = await withPr(true, { policy: POLICY, files: { 'docs/setup.md': 'one line\n' } });
        await judge();
        assert.equal(merges.length, 1);
        const why = `Auto-merged by The Agent Office. Low risk under APPROVAL_POLICY.md: 1 file, 1 line, no code. CI is green, and a review approved ${sha.slice(0, 7)}.`;
        assert.deepEqual(whys, [why]);
        assert.deepEqual(notes, [{ key: 'auto-merge', body: `**Auto-merged.** ${why}` }]);
        const [logged] = repos.automation.listDecisions(web);
        assert.deepEqual([logged!.allowed, logged!.reason], [true, `Squash-merged. ${why}`]);
      });

      it('never merges a path the policy keeps for people, a change to the policy itself, or a high-risk PR', async () => {
        const cases: Array<[Record<string, string>, RegExp]> = [
          [{ 'supabase/migrations/20261126120000_x.sql': 'select 1;\n' }, /supabase\/migrations\/20261126120000_x\.sql, which is never merged without a person\.$/],
          // Read from the base branch, so a PR that empties the policy doesn't get past it.
          [{ 'APPROVAL_POLICY.md': '# Anything goes\n' }, /APPROVAL_POLICY\.md, which is never merged without a person\.$/],
          [{ 'site/legal.ts': 'export {};\n', 'site/legal.test.ts': 'test\n' }, /site\/legal\.ts, which is high risk\.$/],
          [{ 'src/login.ts': 'export {};\n' }, /code changed with no test changed\.$/],
        ];
        for (const [files, why] of cases) {
          const { judge, merges, events, notes } = await withPr(true, { policy: POLICY, files });
          await judge();
          assert.deepEqual(merges, [], String(why));
          assert.match(reasons(events)[0]!, why);
          assert.equal(notes[0]?.key, 'auto-merge');
        }
      });

      it('counts no approval when the work changed during the review', async () => {
        const { live, manager, agent, repos } = await withPr(true, { approved: false });
        manager['markReviewSha'](live);
        writeFileSync(join(agent.worktreePath, 'later.md'), 'pushed mid-review\n');
        execFileSync('git', ['-C', agent.worktreePath, 'add', '.']);
        execFileSync('git', ['-C', agent.worktreePath, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'later']);
        await manager['noteApproval'](live);
        assert.equal(live.record.approvedSha, undefined);
        assert.equal(repos.getAgent(agent.id)!.approvedSha, undefined);
      });

      it("asks for no review, and needs a person, when the PR isn't at the worker's latest commit", async () => {
        const { judge, reviews, events, merges } = await withPr(true, { approved: false });
        await judge({ sha: 'f'.repeat(40) });
        assert.deepEqual(reviews, []);
        assert.deepEqual(merges, []);
        assert.deepEqual(reasons(events), ["Checks passed, but a person needs to merge: the PR is not at the worker's latest commit."]);
      });

      it('says on the PR when the review it asked for is waiting in the queue, and a restart puts the worker back to be judged again', async () => {
        const { judge, notes, sha, live, manager } = await withPr(true, { approved: false });
        await judge();
        assert.deepEqual(notes, [{ key: 'auto-merge', body: `**Auto-merge:** waiting for a reviewer to look at ${sha.slice(0, 7)}.` }]);
        // The queue doesn't outlive a restart.
        live.record.status = 'awaiting_review';
        manager['repairReviewLinks']();
        assert.equal(live.record.status, 'review');
      });

      it('leaves every PR to a person in a repo with no approval policy, as only the repo knows its risky paths', async () => {
        const { judge, merges, events, notes } = await withPr(true, { policy: null });
        await judge();
        assert.deepEqual(merges, []);
        assert.deepEqual(reasons(events), ['Checks passed, but a person needs to merge: the repo has no APPROVAL_POLICY.md on main.']);
        assert.equal(notes[0]?.key, 'auto-merge');
      });

      it('needs a person when the base, and so its policy, cannot be read', async () => {
        const { judge, merges, events, web } = await withPr(true);
        execFileSync('git', ['-C', web, 'update-ref', '-d', 'refs/remotes/origin/main']);
        await judge();
        assert.deepEqual(merges, []);
        assert.deepEqual(reasons(events), ['Checks passed, but a person needs to merge: its approval policy or changed files could not be read.']);
      });

      it('puts a reviewer\'s verdict on the PR in plain words', () => {
        const met = { requirement: 'Shows the error', status: 'met' as const };
        assert.equal(reviewNote('Reviewer - Ula', 'approved', [], [met, met]), '**Reviewer - Ula approved.**\nAll 2 requirements met.');
        assert.equal(
          reviewNote('Reviewer - Ula', 'changes_requested', [{ file: 'src/a.ts', line: 3, severity: 'error', message: 'Throws on empty input.' }], [met, { requirement: 'Logs it', status: 'missing' }]),
          '**Reviewer - Ula requested changes.**\n- Requirement missing: Logs it\n- error: `src/a.ts:3` Throws on empty input.',
        );
      });
    });
  });
});
