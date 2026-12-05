import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { Agent, HireRequest } from '../protocol.js';

// Settings are saved to config.json in the state folder, read once on import, so these tests get their own.
const root = mkdtempSync(join(tmpdir(), 'ao-flow-test-'));
process.env.AGENT_OFFICE_HOME = join(root, 'office');
delete process.env.AGENT_OFFICE_CONFIG;
const { DEFAULT_CONFIG, repoAutomation } = await import('../config.js');
const { openDb, Repositories } = await import('../db/index.js');
const { Automation, qaClaimKey } = await import('./index.js');
const { run } = await import('../util.js');
after(() => rmSync(root, { recursive: true, force: true }));

/** The repo's runner: every test, or just the file it is given, which is how a repro runs. */
const RUNNER = 'if [ -n "$1" ]; then sh "$1"; exit $?; fi\nf=0; for t in tests/*.test.sh; do sh "$t" || f=1; done; exit $f\n';
const SUITE = 'sh run.sh';
const REPRO = 'grep -q good app.txt && echo "ok 1 - export works" || { echo "not ok 1 - export works"; exit 1; }\n';
const git = (cwd: string, ...args: string[]) => run('git', args, { cwd }).then((r) => r.stdout.trim());
let n = 0;

function write(dir: string, files: Record<string, string>) {
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), text);
  }
}

async function commit(dir: string, files: Record<string, string>, msg: string): Promise<string> {
  write(dir, files);
  await git(dir, 'add', '-A');
  await git(dir, 'commit', '--quiet', '-m', msg);
  return git(dir, 'rev-parse', 'HEAD');
}

/** GitHub, in memory: issues with labels and markers, PRs, and the base branch read from the local repo. */
class FakeGitHub {
  issues: Array<{ key: string; title: string; body: string; labels: string[]; assignees: string[]; open: boolean }> = [];
  prs: Array<{ head: string; base: string; title: string; body: string; sha: string }> = [];
  labels = new Set(['ready for development']);
  constructor(private readonly repoPath: string, private readonly origin: string) {}
  async createAutomationIssue(_repo: string, issue: { title: string; body: string; labels: string[] }) {
    const key = `acme/app#${this.issues.length + 1}`;
    const labels = issue.labels.filter((l) => this.labels.has(l));
    this.issues.push({ key, title: issue.title, body: issue.body, labels, assignees: [], open: true });
    return { key, url: `https://github.com/${key.replace('#', '/issues/')}`, missingLabels: issue.labels.filter((l) => !this.labels.has(l)) };
  }
  async findIssueByMarker(_repo: string, marker: string, _since: string) {
    const i = this.issues.find((x) => x.body.includes(marker));
    return i ? { key: i.key, url: '' } : null;
  }
  async openAutomationIssues() {
    return this.issues.filter((i) => i.open && i.body.includes('agent-office-finding-')).map((i) => ({ key: i.key, url: '', body: i.body }));
  }
  async listLabeled(_repo: string, label: string) {
    return this.issues.filter((i) => i.open && i.labels.includes(label)).map((i) => ({ ...i }));
  }
  async issueNow(key: string) {
    return { ...this.issues.find((i) => i.key === key)! };
  }
  async reopenedAfter() {
    return false;
  }
  async linkedOpenPrs() {
    return [];
  }
  async labelExists(_repo: string, label: string) {
    return this.labels.has(label);
  }
  async branchSha(_repo: string, branch: string) {
    return git(this.repoPath, 'rev-parse', branch);
  }
}

/** The repo's own GitHub connection, which is what opens PRs. */
class FakePulls {
  prs: Array<{ head: string; base: string; title: string; body: string; sha: string }> = [];
  closed = new Set<string>();
  constructor(private readonly repoPath: string, private readonly origin: string) {}
  async createPullRequest(_repo: string, pr: { head: string; base: string; title: string; body: string }) {
    const sha = (await git(this.repoPath, 'ls-remote', this.origin, `refs/heads/${pr.head}`)).split('\t')[0] ?? '';
    this.prs.push({ ...pr, sha });
    return `https://github.com/acme/app/pull/${this.prs.length}`;
  }
  async isOpen(url: string) {
    return !this.closed.has(url);
  }
}

/** The office, with workers that are worktrees the test commits in by hand. */
class FakeOffice {
  agents: Agent[] = [];
  messages: Array<{ id: string; text: string }> = [];
  stopped: string[] = [];
  linked: Array<{ id: string; pr: string }> = [];
  reviews: string[] = [];
  hires: HireRequest[] = [];
  flagged: string[] = [];
  constructor(private readonly repoPath: string) {}
  async hire(req: HireRequest): Promise<Agent> {
    this.hires.push(req);
    const id = `a-${this.agents.length + 1}`;
    const branch = `work-${++n}`;
    const worktreePath = join(root, `wt-${n}`);
    await git(this.repoPath, 'worktree', 'add', '--quiet', '-b', branch, worktreePath, 'main');
    const agent = { id, ticketKey: req.ticketKey ?? `ASK-${n}`, ticketSummary: 'Export works', repoPath: this.repoPath, worktreePath, branch, baseBranch: 'main' } as unknown as Agent;
    this.agents.push(agent);
    return agent;
  }
  deskFree() {
    return true;
  }
  viewedSpaceFull() {
    return false;
  }
  hasWorkerOn(key: string) {
    return this.agents.some((a) => a.ticketKey === key);
  }
  listAgents() {
    return this.agents;
  }
  async sendMessage(id: string, text: string) {
    this.messages.push({ id, text });
  }
  async stopNow(id: string) {
    this.stopped.push(id);
  }
  linkPr(id: string, pr: string) {
    this.linked.push({ id, pr });
  }
  async requestReview(id: string) {
    this.reviews.push(id);
  }
  jobNeedsYou(id: string) {
    this.flagged.push(id);
  }
}

async function setup(automation: { qa: boolean; autoDev: boolean; maxFixAttempts?: number; maxOpenPrs?: number }, opts: { githubName?: () => Promise<string | null>; reviewFirst?: boolean } = {}) {
  const dir = join(root, `repo-${++n}`);
  const origin = join(root, `origin-${n}.git`);
  mkdirSync(dir);
  await git(root, 'init', '--quiet', '--bare', origin);
  await git(dir, 'init', '--quiet', '-b', 'main');
  await git(dir, 'config', 'user.email', 'qa@example.com');
  await git(dir, 'config', 'user.name', 'QA');
  await git(dir, 'remote', 'add', 'origin', origin);
  // The planted bug: the app says "bad" where the requirement says "good".
  await commit(dir, { 'run.sh': RUNNER, 'app.txt': 'bad\n', 'tests/smoke.test.sh': 'echo "ok 1 - smoke"\n' }, 'base');
  await git(dir, 'push', '--quiet', 'origin', 'main');

  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.repos.automation = { [dir]: { ...automation, qaCommand: SUITE } };
  cfg.agents.review.beforePr = opts.reviewFirst ?? false;
  const repos = new Repositories(openDb(':memory:'));
  const github = new FakeGitHub(dir, origin);
  const office = new FakeOffice(dir);
  const pulls = new FakePulls(dir, origin);
  const toasts: string[] = [];
  const auto = new Automation(cfg, repos, {
    office,
    github: () => github,
    pulls: () => pulls,
    githubName: opts.githubName ?? (async () => 'acme/app'),
    baseBranch: async () => 'main',
    stateDir: () => join(root, 'state'),
    toast: (t) => toasts.push(t),
  });
  return { dir, origin, cfg, repos, github, pulls, office, auto, toasts };
}

type Setup = Awaited<ReturnType<typeof setup>>;

/** QA's worker writes a failing test for the planted bug and reports it. */
async function qaFindsTheBug(s: Setup): Promise<Agent> {
  const qa = (await s.auto.startQa(s.dir))!;
  await commit(qa.worktreePath, { 'tests/export.test.sh': REPRO }, 'repro');
  s.auto.onTurnEnd(qa, 'Found one.\nQA_REPRO: {"path":"tests/export.test.sh","title":"Export says bad","expected":"good","actual":"bad"}');
  await s.auto.settled();
  return qa;
}

describe('automation, end to end with a fake tracker and CLI', () => {
  it('discovered bug → evidence + immutable repro → one issue with Ready → one hire → commit → verification → PR of that exact SHA', async () => {
    const s = await setup({ qa: true, autoDev: true });
    await s.auto.tick(); // base SHA seen: the routine suite runs, without a model
    await s.auto.settled();
    assert.equal(s.repos.automation.listRuns(s.dir)[0]?.status, 'passed');
    assert.equal(s.office.hires.length, 0, 'a routine run hires nobody');

    await qaFindsTheBug(s);
    assert.equal(s.github.issues.length, 1);
    const [issue] = s.github.issues;
    assert.deepEqual(issue?.labels, ['ready for development']);
    assert.match(issue?.body ?? '', /<!-- agent-office-finding-[0-9a-f]{16} -->/);
    assert.match(issue?.body ?? '', /not ok 1 - export works/);
    const finding = s.repos.automation.listFindings(s.dir)[0];
    assert.equal(finding?.classification, 'bug');
    assert.equal(finding?.issueKey, 'acme/app#1');
    assert.equal(s.repos.automation.listCoverage(s.dir)[0]?.state, 'failing');

    await s.auto.tick(); // intake takes the Ready issue
    assert.equal(s.office.hires.length, 2);
    const dev = s.office.agents[1]!;
    assert.equal(dev.ticketKey, 'github:acme/app#1');
    const claim = s.repos.automation.getClaim('acme/app#1');
    assert.equal(claim?.repro?.path, 'tests/export.test.sh');
    assert.match(s.office.hires[1]?.note ?? '', /original repro is `tests\/export.test.sh`/);
    assert.ok(s.office.hires[1]?.note?.includes(REPRO.trim()), 'the worker is given the repro to carry into its fix');

    // The worker fixes the bug in its worktree and hands over its commit.
    const sha = await commit(dev.worktreePath, { 'app.txt': 'good\n', 'tests/export.test.sh': REPRO }, 'fix');
    assert.equal(s.auto.autoStarts(dev), true);
    s.auto.onTurnEnd(dev, `Done.\nCANDIDATE_READY: ${sha}`);
    await s.auto.settled();

    const after = s.repos.automation.getClaim('acme/app#1');
    assert.equal(after?.stage, 'pr', after?.detail);
    assert.equal(after?.candidateSha, sha);
    assert.equal(s.pulls.prs.length, 1);
    assert.equal(s.pulls.prs[0]?.sha, sha, 'the PR is of exactly the verified SHA');
    assert.match(s.pulls.prs[0]?.body ?? '', /Fixes acme\/app#1/);
    assert.deepEqual(s.office.linked, [{ id: dev.id, pr: 'https://github.com/acme/app/pull/1' }]);

    // The same finding again files nothing and hires nobody.
    await qaFindsTheBug(s).catch(() => undefined);
    s.auto.onTurnEnd(s.office.agents[0]!, 'QA_REPRO: {"path":"tests/export.test.sh","title":"Export says bad"}');
    await s.auto.settled();
    await s.auto.tick();
    assert.equal(s.github.issues.length, 1);
    assert.equal(s.office.hires.filter((h) => h.ticketKey).length, 1);
    assert.ok(s.repos.automation.listRuns(s.dir).every((r) => r.modelCalls === 0));
  });

  it('QA only: files the bug without Ready and hires no repair worker', async () => {
    const s = await setup({ qa: true, autoDev: false });
    await qaFindsTheBug(s);
    assert.equal(s.github.issues.length, 1);
    assert.deepEqual(s.github.issues[0]?.labels, []);
    await s.auto.tick();
    assert.equal(s.office.hires.filter((h) => h.ticketKey).length, 0);
  });

  it('development only: takes a human ready feature with no QA record', async () => {
    const s = await setup({ qa: false, autoDev: true });
    s.github.issues.push({ key: 'acme/app#7', title: 'Say good', body: '## Acceptance criteria\n- [ ] app.txt says good', labels: ['ready for development'], assignees: [], open: true });
    await s.auto.tick();
    assert.deepEqual(s.office.hires.map((h) => h.ticketKey), ['github:acme/app#7']);
    assert.equal(s.repos.automation.listRuns(s.dir).length, 0, 'no QA runs with QA off');
    await assert.rejects(s.auto.startQa(s.dir), /Automatic QA is off/);
  });

  it('sends a regression back to the worker, then to the user once the shared fix attempts are used', async () => {
    const s = await setup({ qa: false, autoDev: true, maxFixAttempts: 1 });
    s.github.issues.push({ key: 'acme/app#3', title: 'Feature', body: '## Acceptance criteria\n- [ ] x', labels: ['ready for development'], assignees: [], open: true });
    await s.auto.tick();
    const dev = s.office.agents[0]!;
    const broken = await commit(dev.worktreePath, { 'tests/smoke.test.sh': 'echo "not ok 1 - smoke"; exit 1\n', 'tests/new.test.sh': 'echo ok\n' }, 'oops');
    s.auto.onTurnEnd(dev, `CANDIDATE_READY: ${broken}`);
    await s.auto.settled();
    assert.match(s.office.messages.at(-1)?.text ?? '', /fix attempt 1 of 1[\s\S]*smoke/);
    s.auto.onTurnEnd(dev, `CANDIDATE_READY: ${broken}`);
    await s.auto.settled();
    assert.equal(s.repos.automation.getClaim('acme/app#3')?.stage, 'needs_you');
    assert.equal(s.pulls.prs.length, 0);
    // The PR watcher draws on the same budget rather than a second one.
    assert.deepEqual({ max: s.auto.fixBudget(dev.id)?.max, used: s.auto.fixBudget(dev.id)?.used }, { max: 1, used: 1 });
  });

  it('Stop now kills the owned worker and nothing it hands over afterwards is pushed or opened', async () => {
    const s = await setup({ qa: false, autoDev: true });
    s.github.issues.push({ key: 'acme/app#5', title: 'Feature', body: '## Acceptance criteria\n- [ ] x', labels: ['ready for development'], assignees: [], open: true });
    await s.auto.tick();
    const dev = s.office.agents[0]!;
    await s.auto.update(s.dir, { stopped: true });
    assert.deepEqual(s.office.stopped, [dev.id]);
    assert.equal(s.repos.automation.getClaim('acme/app#5')?.stage, 'stopped');
    const sha = await commit(dev.worktreePath, { 'app.txt': 'good\n', 'tests/new.test.sh': 'echo ok\n' }, 'late');
    s.auto.onTurnEnd(dev, `CANDIDATE_READY: ${sha}`);
    await s.auto.settled();
    assert.equal(s.pulls.prs.length, 0);
    assert.equal(await git(s.dir, 'ls-remote', 'origin', `refs/heads/${dev.branch}`), '');
    assert.equal(s.auto.mayResume(dev), false, 'a restart does not pick it back up');
    assert.equal(repoAutomation(s.cfg, s.dir).stopped, true);
  });

  it('Pause holds the issue in the outbox, and it is filed once the pause lifts', async () => {
    const s = await setup({ qa: true, autoDev: false });
    const qa = (await s.auto.startQa(s.dir))!;
    await s.auto.update(s.dir, { paused: true });
    await commit(qa.worktreePath, { 'tests/export.test.sh': REPRO }, 'repro');
    s.auto.onTurnEnd(qa, 'QA_REPRO: {"path":"tests/export.test.sh","title":"Export says bad"}');
    // The office's answer to its repro starts its next turn, so it is still at work when the office first checks in.
    qa.status = 'working';
    await s.auto.settled();
    assert.equal(s.github.issues.length, 0);
    assert.equal(s.repos.automation.unsettledOutbox().length, 1);
    await s.auto.update(s.dir, { paused: false });
    await s.auto.tick();
    assert.equal(s.github.issues.length, 1);
    assert.equal(s.repos.automation.getClaim(qaClaimKey(s.dir))?.stage, 'discovery');
  });

  it("publishes QA's own validated tests through a branch and PR, even with Auto-development off", async () => {
    const s = await setup({ qa: true, autoDev: false });
    const qa = (await s.auto.startQa(s.dir))!;
    const sha = await commit(qa.worktreePath, { 'tests/more.test.sh': 'echo "ok 1 - more"\n' }, 'tests');
    s.auto.onTurnEnd(qa, `QA_COVERAGE: {"feature":"Export","journey":"happy path","state":"covered","evidence":"tests/more.test.sh"}\nCANDIDATE_READY: ${sha}`);
    await s.auto.settled();
    assert.equal(s.pulls.prs.length, 1);
    const pr = s.pulls.prs[0]!.sha;
    assert.equal(await git(s.dir, 'rev-parse', `${pr}^`), sha, 'the coverage map sits on top of the commit QA announced');
    assert.deepEqual((await git(s.dir, 'diff', '--name-only', sha, pr)).split('\n'), ['.agent-office/coverage.json']);
    const file = JSON.parse(await git(s.dir, 'show', `${pr}:.agent-office/coverage.json`));
    assert.deepEqual(file.journeys.map((j: { journey: string; state: string }) => [j.journey, j.state]), [['happy path', 'covered']]);
    assert.equal(s.repos.automation.getClaim(qaClaimKey(s.dir))?.candidateSha, pr, 'the commit verified is the one published');
    assert.match(s.pulls.prs[0]?.title ?? '', /^QA: end-to-end tests/);
    assert.match(s.pulls.prs[0]?.body ?? '', /coverage map in `\.agent-office\/coverage\.json`/);
    assert.equal(s.repos.automation.listCoverage(s.dir)[0]?.state, 'covered');
    assert.equal(await git(qa.worktreePath, 'status', '--porcelain'), '', "the worker's worktree is left clean, on the same commit");
  });
});

describe('after signing in', () => {
  it('takes a Ready issue once the office has switched to the account database', async () => {
    const s = await setup({ qa: false, autoDev: true });
    s.repos.switchDatabase(openDb(':memory:'));
    s.github.issues.push({ key: 'acme/app#5', title: 'Feature', body: '## Acceptance criteria\n- [ ] x', labels: ['ready for development'], assignees: [], open: true });
    await s.auto.tick();
    assert.equal(s.office.hires.length, 1);
    assert.equal(s.repos.automation.getClaim('acme/app#5')?.stage, 'working');
  });
});

describe('the coverage file in the repo', () => {
  const file = (journeys: string[], mappedAt: string | null) => [
    '{', '  "version": 1,', `  "mappedAt": ${JSON.stringify(mappedAt)},`, '  "journeys": [',
    journeys.map((j) => `    {"feature":"Export","screen":"","role":"","journey":"${j}","state":"covered","evidence":"t","sha":null}`).join(',\n'),
    '  ]', '}', '',
  ].join('\n');

  it("becomes the map in an office that has never mapped the repo, with the file's mark", async () => {
    const s = await setup({ qa: true, autoDev: false });
    const mark = await git(s.dir, 'rev-parse', 'HEAD');
    await commit(s.dir, { '.agent-office/coverage.json': file(['export csv', 'export pdf'], mark) }, 'merge QA');
    await s.auto.tick();
    await s.auto.settled();
    assert.deepEqual(s.repos.automation.listCoverage(s.dir).map((c) => c.journey), ['export csv', 'export pdf']);
    assert.equal(s.repos.automation.lastCoverageRound(s.dir)?.sha, mark);
    assert.equal(s.office.hires.length, 0, 'a teammate does not run discovery again');
  });

  it('is read again only when the file changes, replacing the map with it', async () => {
    const s = await setup({ qa: true, autoDev: false });
    await commit(s.dir, { '.agent-office/coverage.json': file(['export csv'], null) }, 'map');
    await s.auto.tick();
    await s.auto.settled();
    s.repos.automation.saveCoverage(s.dir, { feature: 'Local', screen: '', role: '', journey: 'not merged yet', state: 'not_tested', sha: null, environment: '', evidence: '' });
    await commit(s.dir, { 'src/other.js': 'x\n' }, 'unrelated');
    await s.auto.tick();
    await s.auto.settled();
    assert.equal(s.repos.automation.listCoverage(s.dir).length, 2, 'the same file is not read twice');
    await commit(s.dir, { '.agent-office/coverage.json': file(['export csv', 'import csv'], null) }, 'map more');
    await s.auto.tick();
    await s.auto.settled();
    assert.deepEqual(s.repos.automation.listCoverage(s.dir).map((c) => c.journey).sort(), ['export csv', 'import csv']);
  });

  it('lets QA commit the coverage file, and nothing else outside its tests', async () => {
    const s = await setup({ qa: true, autoDev: false });
    const qa = (await s.auto.startQa(s.dir))!;
    const sha = await commit(qa.worktreePath, { '.agent-office/coverage.json': file(['x'], null), 'tests/more.test.sh': 'echo "ok 1 - more"\n' }, 'tests');
    s.auto.onTurnEnd(qa, `CANDIDATE_READY: ${sha}`);
    await s.auto.settled();
    assert.equal(s.pulls.prs.length, 1, s.repos.automation.getClaim(qaClaimKey(s.dir))?.detail);
  });
});

describe('firing a worker', () => {
  it('lets go of the work it held at once, so QA can be hired again without waiting for a poll', async () => {
    const s = await setup({ qa: true, autoDev: false });
    const qa = (await s.auto.startQa(s.dir))!;
    assert.equal(await s.auto.startQa(s.dir), null);
    s.auto.onWorkerLeft(qa.id, 'fired');
    const claim = s.repos.automation.getClaim(qaClaimKey(s.dir));
    assert.equal(claim?.stage, 'released');
    assert.equal(claim?.detail, 'The QA worker was fired.');
    assert.ok(await s.auto.startQa(s.dir));
  });
});

describe('the switches', () => {
  it("turning Automatic QA off stops its worker and lets its claim go, and leaves Auto-development's work alone", async () => {
    const s = await setup({ qa: true, autoDev: true });
    s.github.issues.push({ key: 'acme/app#3', title: 'Feature', body: '## Acceptance criteria\n- [ ] x', labels: ['ready for development'], assignees: [], open: true });
    await s.auto.tick();
    const dev = s.office.agents[0]!;
    assert.equal(s.repos.automation.getClaim('acme/app#3')?.agentId, dev.id);
    const qa = (await s.auto.startQa(s.dir))!;
    await s.auto.update(s.dir, { qa: false });
    assert.deepEqual(s.office.stopped, [qa.id]);
    const claim = s.repos.automation.getClaim(qaClaimKey(s.dir));
    assert.equal(claim?.stage, 'released');
    assert.equal(claim?.detail, 'Automatic QA was turned off.');
    assert.equal(s.repos.automation.getClaim('acme/app#3')?.stage, 'working');
    await assert.rejects(s.auto.startQa(s.dir), /Automatic QA is off/);
  });

  it('turning a switch on clears a pause or stop left from before', async () => {
    const s = await setup({ qa: true, autoDev: false });
    await s.auto.update(s.dir, { paused: true, stopped: true });
    await s.auto.update(s.dir, { qa: false });
    await s.auto.update(s.dir, { qa: true });
    const a = repoAutomation(s.cfg, s.dir);
    assert.equal(a.stopped, false);
    assert.equal(a.paused, false);
    assert.ok(await s.auto.startQa(s.dir));
  });
});

describe('filing what a routine run finds', () => {
  it('files a test the commit broke, though another test has never passed', async () => {
    const s = await setup({ qa: true, autoDev: false });
    await commit(s.dir, {
      'tests/old.test.sh': 'echo "not ok 1 - old broken"; exit 1\n',
      'tests/app.test.sh': 'grep -q bad app.txt && echo "ok 1 - app says bad" || { echo "not ok 1 - app says bad"; exit 1; }\n',
    }, 'tests');
    await s.auto.tick();
    await s.auto.settled();
    assert.equal(s.repos.automation.listRuns(s.dir)[0]?.status, 'failed');
    assert.equal(s.repos.automation.lastGreenSuite(s.dir), null, 'the suite has never been all green');
    assert.equal(s.github.issues.length, 0, 'a test that has never passed is not news');
    await commit(s.dir, { 'app.txt': 'good\n' }, 'change the app');
    await s.auto.tick();
    await s.auto.settled();
    assert.deepEqual(s.github.issues.map((i) => i.title), [`app says bad fails on ${(await git(s.dir, 'rev-parse', 'HEAD')).slice(0, 7)}`]);
  });

  it('files nothing and hires nobody when the failing block already has an open QA issue, filed by another office', async () => {
    const newYear = '[chromium] › e2e/panels.spec.ts:123:5 › Seasons (Settings → Perks) › on 2026-12-30 New Year is listed "On now" with the switch';
    const thanksgiving = '[chromium] › e2e/panels.spec.ts:143:3 › Seasons (Settings → Perks) › on Nov 7 Thanksgiving is not on yet and starts Nov 8';
    const s = await setup({ qa: true, autoDev: true });
    await s.auto.tick(); // green, so what fails next is news
    await s.auto.settled();
    s.github.issues.push({
      key: 'acme/app#486', title: `${newYear} fails on bdeaa28`, labels: [], assignees: [], open: true,
      body: `**Repro:** \`${newYear}\`, run with \`npm run test:e2e\` (sha256 \`f3e02a9a\`)\n\n<!-- agent-office-finding-6551e2b60c84aef3 -->`,
    });
    await commit(s.dir, { 'tests/seasons.test.sh': `echo '  ✘  1 ${newYear} (1.2s)'\necho '  ✘  2 ${thanksgiving} (1.1s)'\nexit 1\n` }, 'seasons');
    await s.auto.tick();
    await s.auto.settled();
    await s.auto.tick();
    assert.equal(s.repos.automation.listRuns(s.dir)[0]?.status, 'failed');
    assert.deepEqual(s.repos.automation.listFindings(s.dir).map((f) => [f.classification, f.issueKey]), [['bug', 'acme/app#486'], ['bug', 'acme/app#486']]);
    assert.equal(s.github.issues.length, 1);
    assert.equal(s.office.hires.length, 0);
    assert.ok(!s.toasts.some((t) => t.startsWith('QA filed')), s.toasts.join('\n'));
  });

  it('posts a waiting issue once when two flushes overlap', async () => {
    const s = await setup({ qa: true, autoDev: false });
    const marker = 'agent-office-finding-0123456789abcdef';
    s.repos.automation.enqueueIssue({ fingerprint: 'fp', repo: s.dir, marker, title: 'Export says bad', body: `**Repro:** \`tests/export.test.sh\`\n\n<!-- ${marker} -->`, labels: [] });
    await Promise.all([s.auto.flushOutbox(), s.auto.flushOutbox()]);
    assert.equal(s.github.issues.length, 1);
  });
});

describe('coverage rounds', () => {
  const mapped = async (s: Setup, cadence: 'commit' | 'day' | 'week' | 'month' | 'manual', ageMs: number) => {
    await s.auto.update(s.dir, { coverageCadence: cadence });
    s.repos.automation.saveCoverage(s.dir, { feature: 'Export', screen: '', role: '', journey: 'export csv', state: 'covered', sha: null, environment: '', evidence: '' });
    const base = await git(s.dir, 'rev-parse', 'HEAD');
    s.repos.automation.recordCoverageRound(s.dir, base, new Date(Date.now() - ageMs));
    return base;
  };
  const DAY = 24 * 60 * 60_000;

  it('once a day, hires one QA worker for what changed in the app since the last round, and marks the new tip', async () => {
    const s = await setup({ qa: true, autoDev: false });
    const base = await mapped(s, 'day', 2 * DAY);
    const head = await commit(s.dir, { 'src/import.js': 'export const importCsv = true;\n', 'README.md': 'docs\n' }, 'import');
    await s.auto.tick();
    await s.auto.settled();
    assert.equal(s.office.hires.length, 1);
    const task = s.office.hires[0]?.task ?? '';
    assert.match(task, new RegExp(`between \`${base}\` and \`${head}\``));
    assert.match(task, /## App files that changed\n- src\/import.js$/m);
    assert.doesNotMatch(task, /README.md/);
    assert.match(task, /"state":"removed"/);
    assert.equal(s.repos.automation.lastCoverageRound(s.dir)?.sha, head);
    assert.match(s.repos.automation.getClaim(qaClaimKey(s.dir))?.detail ?? '', new RegExp(`since ${base.slice(0, 7)}`));
    await commit(s.dir, { 'src/more.js': 'x\n' }, 'more');
    await s.auto.tick();
    assert.equal(s.office.hires.length, 1, 'one QA worker at a time; the next round folds this commit in');
  });

  it('hires nobody when only tests or docs changed, and moves the mark on', async () => {
    const s = await setup({ qa: true, autoDev: false });
    await mapped(s, 'commit', 0);
    const head = await commit(s.dir, { 'tests/more.test.sh': 'echo "ok 1 - more"\n', 'docs/guide.md': 'x\n' }, 'tests');
    await s.auto.tick();
    await s.auto.settled();
    assert.equal(s.office.hires.length, 0);
    assert.equal(s.repos.automation.lastCoverageRound(s.dir)?.sha, head);
  });

  it('waits for its cadence, runs on every app commit when asked to, and never on its own when on demand', async () => {
    for (const [cadence, ageMs, hires] of [['day', 60 * 60_000, 0], ['week', 3 * DAY, 0], ['commit', 0, 1], ['manual', 365 * DAY, 0]] as const) {
      const s = await setup({ qa: true, autoDev: false });
      await mapped(s, cadence, ageMs);
      await commit(s.dir, { 'src/app.js': 'x\n' }, 'app');
      await s.auto.tick();
      await s.auto.settled();
      assert.equal(s.office.hires.length, hires, cadence);
    }
  });

  it('updates on demand from Settings, and says so when there is nothing to cover', async () => {
    const s = await setup({ qa: true, autoDev: false });
    await mapped(s, 'manual', 0);
    await assert.rejects(s.auto.startQa(s.dir, 'changes'), /already up to date/);
    await commit(s.dir, { 'src/app.js': 'x\n' }, 'app');
    assert.ok(await s.auto.startQa(s.dir, 'changes'));
    assert.equal(s.office.hires.length, 1);
  });

  it('takes the map as current the first time, rather than hiring for history it never saw', async () => {
    const s = await setup({ qa: true, autoDev: false });
    await s.auto.update(s.dir, { coverageCadence: 'commit' });
    s.repos.automation.saveCoverage(s.dir, { feature: 'Export', screen: '', role: '', journey: 'export csv', state: 'covered', sha: null, environment: '', evidence: '' });
    await s.auto.tick();
    await s.auto.settled();
    assert.equal(s.office.hires.length, 0);
    assert.equal(s.repos.automation.lastCoverageRound(s.dir)?.sha, await git(s.dir, 'rev-parse', 'HEAD'));
  });

  it('drops a journey the worker reports as removed', async () => {
    const s = await setup({ qa: true, autoDev: false });
    await mapped(s, 'manual', 0);
    await commit(s.dir, { 'src/app.js': 'x\n' }, 'app');
    const qa = (await s.auto.startQa(s.dir, 'changes'))!;
    s.auto.onTurnEnd(qa, 'QA_COVERAGE: {"feature":"Export","journey":"export csv","state":"removed"}\nQA_COVERAGE: {"feature":"Import","journey":"import csv","state":"not_tested"}');
    await s.auto.settled();
    assert.deepEqual(s.repos.automation.listCoverage(s.dir).map((c) => c.journey), ['import csv']);
  });
});

describe('automation, after review', () => {
  it('holds a commit made before any QA command, and verifies and publishes it once one is confirmed', async () => {
    const s = await setup({ qa: true, autoDev: false });
    await s.auto.update(s.dir, { qaCommand: null });
    const qa = (await s.auto.startQa(s.dir))!;
    const sha = await commit(qa.worktreePath, { 'tests/more.test.sh': 'echo "ok 1 - more"\n' }, 'tests');
    s.auto.onTurnEnd(qa, `CANDIDATE_READY: ${sha}`);
    await s.auto.settled();
    const held = s.repos.automation.getClaim(qaClaimKey(s.dir));
    assert.equal(held?.stage, 'blocked');
    assert.match(held?.detail ?? '', /waiting for a QA command/);
    assert.equal(s.pulls.prs.length, 0);
    await s.auto.update(s.dir, { qaCommand: SUITE });
    await s.auto.settled();
    assert.equal(s.pulls.prs.length, 1);
    assert.equal(s.pulls.prs[0]?.sha, sha);
  });

  it("never runs a worker's own command line: a repro runs as the confirmed command with its path", async () => {
    const s = await setup({ qa: true, autoDev: false });
    const qa = (await s.auto.startQa(s.dir))!;
    const pwned = join(root, `pwned-${n}`);
    await commit(qa.worktreePath, { 'tests/export.test.sh': REPRO }, 'repro');
    s.auto.onTurnEnd(qa, `QA_REPRO: {"path":"tests/export.test.sh","command":"touch ${pwned}","title":"Export says bad"}`);
    await s.auto.settled();
    assert.equal(existsSync(pwned), false);
    assert.equal(s.repos.automation.listFindings(s.dir)[0]?.reproCommand, "sh run.sh 'tests/export.test.sh'");
    assert.equal(s.github.issues.length, 1);
  });

  it('files a confirmed bug once the GitHub name is known, though it was not when the bug was found', async () => {
    let name: string | null = null;
    const s = await setup({ qa: true, autoDev: false }, { githubName: async () => name });
    await qaFindsTheBug(s);
    assert.equal(s.github.issues.length, 0);
    assert.equal(s.repos.automation.unsettledOutbox().length, 1);
    name = 'acme/app';
    await s.auto.flushOutbox();
    assert.equal(s.github.issues.length, 1);
  });

  it('moves only the coverage of journeys a run exercised, and leaves a blocked one blocked', async () => {
    const s = await setup({ qa: true, autoDev: false });
    const row = { screen: '', role: '', sha: null, environment: '', evidence: '' };
    s.repos.automation.saveCoverage(s.dir, { ...row, feature: 'Smoke', journey: 'smoke', state: 'not_tested' });
    s.repos.automation.saveCoverage(s.dir, { ...row, feature: 'Desktop', journey: 'sign-in on the Mac app', state: 'blocked' });
    s.repos.automation.saveCoverage(s.dir, { ...row, feature: 'Export', journey: 'export csv', state: 'not_tested' });
    await s.auto.tick();
    await s.auto.settled();
    const state = Object.fromEntries(s.repos.automation.listCoverage(s.dir).map((c) => [c.journey, c.state]));
    assert.deepEqual(state, { smoke: 'covered', 'sign-in on the Mac app': 'blocked', 'export csv': 'not_tested' });
  });

  it('refuses to open a PR past the open-PR cap, and hands it to the user', async () => {
    const s = await setup({ qa: false, autoDev: true, maxOpenPrs: 1 });
    for (const n of [3, 4]) s.github.issues.push({ key: `acme/app#${n}`, title: 'Feature', body: '## Acceptance criteria\n- [ ] x', labels: ['ready for development'], assignees: [], open: true });
    await s.auto.tick();
    for (const [i, dev] of s.office.agents.entries()) {
      const sha = await commit(dev.worktreePath, { [`tests/new${i}.test.sh`]: 'echo "ok 1 - new"\n' }, 'feature');
      s.auto.onTurnEnd(dev, `CANDIDATE_READY: ${sha}`);
      await s.auto.settled();
    }
    assert.equal(s.pulls.prs.length, 1);
    const capped = s.repos.automation.getClaim('acme/app#4');
    assert.equal(capped?.stage, 'needs_you');
    assert.match(capped?.detail ?? '', /1 automated PRs are already open in this repo \(the cap is 1\)/);
  });

  describe('with review before the PR', () => {
    async function verified() {
      const s = await setup({ qa: false, autoDev: true }, { reviewFirst: true });
      s.github.issues.push({ key: 'acme/app#5', title: 'Feature', body: '## Acceptance criteria\n- [ ] x', labels: ['ready for development'], assignees: [], open: true });
      await s.auto.tick();
      const dev = s.office.agents[0]!;
      const sha = await commit(dev.worktreePath, { 'tests/new.test.sh': 'echo "ok 1 - new"\n' }, 'feature');
      s.auto.onTurnEnd(dev, `CANDIDATE_READY: ${sha}`);
      await s.auto.settled();
      return { ...s, dev, sha };
    }

    it('asks for a review of the verified commit and opens no PR yet', async () => {
      const s = await verified();
      assert.deepEqual(s.office.reviews, [s.dev.id]);
      assert.equal(s.pulls.prs.length, 0);
      const claim = s.repos.automation.getClaim('acme/app#5');
      assert.equal(claim?.stage, 'verification');
      assert.match(claim?.detail ?? '', /waiting for a review before the PR/);
    });

    it('publishes that exact commit once the review approves it', async () => {
      const s = await verified();
      assert.equal(s.auto.onReviewed({ ...s.dev, approvedSha: s.sha }, 'approved'), true);
      await s.auto.settled();
      assert.equal(s.pulls.prs.length, 1);
      assert.equal(s.pulls.prs[0]?.sha, s.sha);
      assert.equal(s.repos.automation.getClaim('acme/app#5')?.stage, 'pr');
    });

    it('hands the work to the user when the reviewer wants their call', async () => {
      const s = await verified();
      s.auto.onReviewed(s.dev, 'needs_user');
      await s.auto.settled();
      assert.equal(s.pulls.prs.length, 0);
      assert.equal(s.repos.automation.getClaim('acme/app#5')?.stage, 'needs_you');
    });

    it('has a later approved commit verified before it is published', async () => {
      const s = await verified();
      s.auto.onReviewed({ ...s.dev, approvedSha: 'f'.repeat(40) }, 'approved');
      await s.auto.settled();
      assert.equal(s.pulls.prs.length, 0);
      assert.match(s.office.messages.at(-1)?.text ?? '', /print CANDIDATE_READY: <sha> again/);
    });

    it('publishes a commit the review already approved without another review', async () => {
      const s = await setup({ qa: false, autoDev: true }, { reviewFirst: true });
      s.github.issues.push({ key: 'acme/app#6', title: 'Feature', body: '## Acceptance criteria\n- [ ] x', labels: ['ready for development'], assignees: [], open: true });
      await s.auto.tick();
      const dev = s.office.agents[0]!;
      const sha = await commit(dev.worktreePath, { 'tests/new.test.sh': 'echo "ok 1 - new"\n' }, 'feature');
      dev.approvedSha = sha;
      s.auto.onTurnEnd(dev, `CANDIDATE_READY: ${sha}`);
      await s.auto.settled();
      assert.deepEqual(s.office.reviews, []);
      assert.equal(s.pulls.prs[0]?.sha, sha);
    });

    it('reviews an Automatic QA commit before its PR too', async () => {
      const s = await setup({ qa: true, autoDev: false }, { reviewFirst: true });
      const qa = (await s.auto.startQa(s.dir))!;
      const sha = await commit(qa.worktreePath, { 'tests/more.test.sh': 'echo "ok 1 - more"\n' }, 'tests');
      s.auto.onTurnEnd(qa, `CANDIDATE_READY: ${sha}`);
      await s.auto.settled();
      assert.deepEqual(s.office.reviews, [qa.id]);
      assert.equal(s.pulls.prs.length, 0);
      const claim = s.repos.automation.getClaim(qaClaimKey(s.dir))!;
      s.auto.onReviewed({ ...qa, approvedSha: claim.candidateSha }, 'approved');
      await s.auto.settled();
      assert.equal(s.pulls.prs.length, 1);
      assert.equal(s.pulls.prs[0]?.sha, claim.candidateSha);
    });

    it('is not automation’s to publish when it holds no claim for the worker', async () => {
      const s = await setup({ qa: false, autoDev: true }, { reviewFirst: true });
      assert.equal(s.auto.onReviewed({ id: 'a-nobody' } as Agent, 'approved'), false);
    });
  });

  describe('Publish the PR, for a job that stopped short of it (ASK-300)', () => {
    async function working(opts: { reviewFirst?: boolean; maxOpenPrs?: number } = {}) {
      const s = await setup({ qa: false, autoDev: true, maxOpenPrs: opts.maxOpenPrs }, { reviewFirst: opts.reviewFirst ?? true });
      s.github.issues.push({ key: 'acme/app#5', title: 'Feature', body: '## Acceptance criteria\n- [ ] x', labels: ['ready for development'], assignees: [], open: true });
      await s.auto.tick();
      const dev = s.office.agents[0]!;
      const sha = await commit(dev.worktreePath, { 'tests/new.test.sh': 'echo "ok 1 - new"\n' }, 'feature');
      return { ...s, dev, sha };
    }

    it('holds a job whose worker finished with commits but no CANDIDATE_READY, then reviews and publishes it on request', async () => {
      const s = await working();
      s.auto.onTurnEnd(s.dev, 'ari-home, the fix is committed.');
      await s.auto.settled();
      const held = s.repos.automation.getClaim('acme/app#5');
      assert.equal(held?.stage, 'needs_you');
      assert.match(held?.detail ?? '', new RegExp(`Finished with a commit \\(latest ${s.sha.slice(0, 7)}\\) but never handed the work over`));
      assert.deepEqual(s.office.flagged, [s.dev.id], 'the worker shows Needs you too');
      assert.equal(s.auto.jobHold(s.dev.id), held?.detail);

      assert.deepEqual(await s.auto.publishNow(s.dev.id), { prUrl: null });
      assert.deepEqual(s.office.reviews, [s.dev.id], 'unapproved work is reviewed first');
      assert.equal(s.pulls.prs.length, 0);
      assert.equal(s.repos.automation.getClaim('acme/app#5')?.stage, 'verification');
      assert.equal(s.auto.jobHold(s.dev.id), null);

      s.auto.onReviewed({ ...s.dev, approvedSha: s.sha }, 'approved');
      await s.auto.settled();
      assert.equal(s.pulls.prs[0]?.sha, s.sha);
      assert.match(s.pulls.prs[0]?.body ?? '', /Published on request from the office, without its own verification[\s\S]*never handed the work over/);
      assert.doesNotMatch(s.pulls.prs[0]?.body ?? '', /Verified by the office/);
    });

    it('publishes approved work whose check was blocked at once, listing the tests already failing', async () => {
      const s = await working();
      s.auto.onTurnEnd(s.dev, `CANDIDATE_READY: ${s.sha}`);
      await s.auto.settled();
      const why = 'The suite already fails on the base, so the fix cannot be checked through it.';
      s.repos.automation.advanceClaim('acme/app#5', ['verification'], { stage: 'needs_you', detail: why, verification: JSON.stringify({ outcome: 'blocked', existing: ['old broken'] }) });
      s.dev.approvedSha = s.sha;
      const { prUrl } = await s.auto.publishNow(s.dev.id);
      assert.equal(prUrl, 'https://github.com/acme/app/pull/1');
      assert.equal(s.office.reviews.length, 1, 'no second review of the approved commit');
      assert.equal(s.pulls.prs[0]?.sha, s.sha);
      assert.match(s.pulls.prs[0]?.body ?? '', new RegExp(`Why it stopped: ${why}`));
      assert.match(s.pulls.prs[0]?.body ?? '', /Already failing on the base `[0-9a-f]{7}`, and not touched here: old broken/);
      assert.deepEqual(s.office.linked, [{ id: s.dev.id, pr: prUrl }]);
    });

    it('keeps the open-PR cap, and the job waits on the user again', async () => {
      const s = await working({ reviewFirst: false, maxOpenPrs: 1 });
      s.github.issues.push({ key: 'acme/app#6', title: 'Other', body: '## Acceptance criteria\n- [ ] y', labels: ['ready for development'], assignees: [], open: true });
      await s.auto.tick();
      const other = s.office.agents[1]!;
      const theirs = await commit(other.worktreePath, { 'tests/other.test.sh': 'echo "ok 1 - other"\n' }, 'other');
      s.auto.onTurnEnd(other, `CANDIDATE_READY: ${theirs}`);
      await s.auto.settled();
      assert.equal(s.pulls.prs.length, 1);

      s.auto.onTurnEnd(s.dev, 'Done.');
      await s.auto.settled();
      await assert.rejects(s.auto.publishNow(s.dev.id), /1 automated PRs are already open in this repo \(the cap is 1\)/);
      assert.equal(s.pulls.prs.length, 1);
      assert.equal(s.repos.automation.getClaim('acme/app#5')?.stage, 'needs_you');
    });

    it('refuses a worker it holds no job for, one with a PR, and one with nothing committed', async () => {
      const s = await working();
      await assert.rejects(s.auto.publishNow('a-nobody'), /not on automated work/);
      s.github.issues.push({ key: 'acme/app#6', title: 'Other', body: '## Acceptance criteria\n- [ ] y', labels: ['ready for development'], assignees: [], open: true });
      await s.auto.tick();
      await assert.rejects(s.auto.publishNow(s.office.agents[1]!.id), /has no commits to publish/);
      s.dev.prUrl = 'https://github.com/acme/app/pull/9';
      await assert.rejects(s.auto.publishNow(s.dev.id), /already has a PR/);
    });

    it('holds nothing for a turn with nothing committed, or one that hands over a repro', async () => {
      const s = await working();
      await git(s.dev.worktreePath, 'reset', '--quiet', '--hard', 'HEAD~1');
      s.auto.onTurnEnd(s.dev, 'Still reading the code.');
      await s.auto.settled();
      assert.equal(s.repos.automation.getClaim('acme/app#5')?.stage, 'working');
      await commit(s.dev.worktreePath, { 'tests/export.test.sh': REPRO }, 'repro');
      s.auto.onTurnEnd(s.dev, 'REPRO_READY: {"path":"tests/export.test.sh"}');
      await s.auto.settled();
      assert.equal(s.repos.automation.getClaim('acme/app#5')?.stage, 'working');
      assert.deepEqual(s.office.flagged, []);
    });

    it("publishes a QA worker's tests it never handed over, with the coverage map on top", async () => {
      const s = await setup({ qa: true, autoDev: false });
      const qa = (await s.auto.startQa(s.dir))!;
      const sha = await commit(qa.worktreePath, { 'tests/more.test.sh': 'echo "ok 1 - more"\n' }, 'tests');
      s.auto.onTurnEnd(qa, 'QA_COVERAGE: {"feature":"Export","journey":"happy path","state":"covered","evidence":"tests/more.test.sh"}');
      await s.auto.settled();
      assert.equal(s.repos.automation.getClaim(qaClaimKey(s.dir))?.stage, 'needs_you');
      const { prUrl } = await s.auto.publishNow(qa.id);
      assert.ok(prUrl);
      const pr = s.pulls.prs[0]!.sha;
      assert.equal(await git(s.dir, 'rev-parse', `${pr}^`), sha);
      assert.deepEqual((await git(s.dir, 'diff', '--name-only', sha, pr)).split('\n'), ['.agent-office/coverage.json']);
    });

    it('puts the worker back at Needs you when a review ends on a job still waiting on the user', async () => {
      const s = await working();
      s.auto.onTurnEnd(s.dev, 'Done.');
      await s.auto.settled();
      s.auto.onReviewed({ ...s.dev, approvedSha: s.sha }, 'approved');
      assert.deepEqual(s.office.flagged, [s.dev.id, s.dev.id]);
      assert.equal(s.pulls.prs.length, 0, 'an approval alone does not publish a held job');
    });

    it('on restart, holds the jobs of idle workers that stalled before this version, so Publish the PR shows without another turn', async () => {
      const s = await working(); // Bo: a claim still at working, with a commit past the base and no turn since
      const qaFlow = await setup({ qa: true, autoDev: false });
      const ivo = (await qaFlow.auto.startQa(qaFlow.dir))!; // Ivo: QA still at discovery, with its tests committed
      await commit(ivo.worktreePath, { 'tests/more.test.sh': 'echo "ok 1 - more"\n' }, 'tests');
      s.github.issues.push({ key: 'acme/app#6', title: 'Other', body: '## Acceptance criteria\n- [ ] y', labels: ['ready for development'], assignees: [], open: true });
      s.github.issues.push({ key: 'acme/app#7', title: 'Busy', body: '## Acceptance criteria\n- [ ] z', labels: ['ready for development'], assignees: [], open: true });
      await s.auto.tick();
      const busy = s.office.agents[2];
      await commit(busy!.worktreePath, { 'tests/busy.test.sh': 'echo "ok 1 - busy"\n' }, 'busy');
      busy!.status = 'working';

      for (const t of [s, qaFlow]) {
        const restarted = new Automation(t.cfg, t.repos, { office: t.office, github: () => t.github, pulls: () => t.pulls, githubName: async () => 'acme/app', baseBranch: async () => 'main', stateDir: () => join(root, 'state') });
        await restarted.tick();
        await restarted.settled();
      }

      const bo = s.repos.automation.getClaim('acme/app#5');
      assert.equal(bo?.stage, 'needs_you');
      assert.match(bo?.detail ?? '', /never handed the work over/);
      assert.equal(qaFlow.repos.automation.getClaim(qaClaimKey(qaFlow.dir))?.stage, 'needs_you');
      assert.deepEqual(s.office.flagged, [s.dev.id]);
      assert.deepEqual(qaFlow.office.flagged, [ivo.id]);
      assert.equal(s.repos.automation.getClaim('acme/app#6')?.stage, 'working', 'a worker with nothing committed is left alone');
      assert.equal(s.repos.automation.getClaim('acme/app#7')?.stage, 'working', 'a worker mid-turn is left to its turn');
    });

    it('keeps a held worker at Needs you after a reply that hands nothing over, and lets a later CANDIDATE_READY go on', async () => {
      const s = await working({ reviewFirst: false });
      s.auto.onTurnEnd(s.dev, 'Done.');
      await s.auto.settled();
      s.auto.onTurnEnd(s.dev, 'Sure, it is all committed.');
      await s.auto.settled();
      assert.deepEqual(s.office.flagged, [s.dev.id, s.dev.id]);
      s.auto.onTurnEnd(s.dev, `CANDIDATE_READY: ${s.sha}`);
      await s.auto.settled();
      assert.equal(s.repos.automation.getClaim('acme/app#5')?.stage, 'pr');
      assert.equal(s.pulls.prs[0]?.sha, s.sha);
    });
  });

  it('clearing Stop lets go of what it stopped, so QA can be hired again', async () => {
    const s = await setup({ qa: true, autoDev: false });
    await s.auto.startQa(s.dir);
    await s.auto.update(s.dir, { stopped: true });
    assert.equal(s.repos.automation.getClaim(qaClaimKey(s.dir))?.stage, 'stopped');
    assert.equal(await s.auto.startQa(s.dir).catch(() => null), null);
    await s.auto.update(s.dir, { stopped: false });
    assert.equal(s.repos.automation.getClaim(qaClaimKey(s.dir))?.stage, 'released');
    assert.ok(await s.auto.startQa(s.dir));
  });

  it('hires QA to close only the blocked and untested journeys, and refuses when there are none', async () => {
    const s = await setup({ qa: true, autoDev: false });
    await assert.rejects(s.auto.startQa(s.dir, 'gaps'), /no gap to close/);
    assert.equal(s.office.hires.length, 0);
    const row = { feature: 'Export', screen: '', role: '', sha: null, environment: '' };
    s.repos.automation.saveCoverage(s.dir, { ...row, journey: 'download csv', state: 'covered', evidence: '' });
    s.repos.automation.saveCoverage(s.dir, { ...row, journey: 'download pdf', state: 'blocked', evidence: 'no headless browser' });
    s.repos.automation.saveCoverage(s.dir, { ...row, journey: 'cancel export', state: 'not_tested', evidence: '' });
    assert.ok(await s.auto.startQa(s.dir, 'gaps'));
    assert.equal(s.repos.automation.getClaim(qaClaimKey(s.dir))?.stage, 'tests');
    const gaps = (s.office.hires[0]?.task ?? '').split('## Gaps to close')[1]?.split('\n\n')[0] ?? '';
    assert.match(gaps, /Export \/ download pdf: blocked \(no headless browser\)/);
    assert.match(gaps, /Export \/ cancel export: not yet tested/);
    assert.doesNotMatch(gaps, /download csv/);
    assert.equal(await s.auto.startQa(s.dir, 'gaps'), null, 'one QA worker at a time');
  });

  it("names the QA worker by its repo, not its claim key, when it needs you", async () => {
    const s = await setup({ qa: true, autoDev: false });
    const qa = (await s.auto.startQa(s.dir))!;
    const sha = await commit(qa.worktreePath, { 'package.json': '{}\n', 'tests/more.test.sh': 'echo "ok 1 - more"\n' }, 'tests');
    s.auto.onTurnEnd(qa, `CANDIDATE_READY: ${sha}`);
    await s.auto.settled();
    const toast = s.toasts.find((t) => t.includes('needs you')) ?? '';
    assert.match(toast, new RegExp(`^The QA worker on ${basename(s.dir)} needs you: package.json is not a test file`));
    assert.doesNotMatch(toast, /qa:/);
  });

  it('releases a claim from Settings', async () => {
    const s = await setup({ qa: true, autoDev: false });
    await s.auto.startQa(s.dir);
    assert.equal(s.auto.release(s.dir, qaClaimKey(s.dir)), true);
    assert.equal(s.auto.release(s.dir, qaClaimKey(s.dir)), false);
  });

  it('Stop now drops hand-offs already queued and aborts the run in flight', async () => {
    const s = await setup({ qa: true, autoDev: false });
    const qa = (await s.auto.startQa(s.dir))!;
    await commit(qa.worktreePath, { 'tests/export.test.sh': REPRO }, 'repro');
    s.auto.onTurnEnd(qa, 'QA_REPRO: {"path":"tests/export.test.sh","title":"Export says bad"}');
    s.auto.onTurnEnd(qa, 'QA_REPRO: {"path":"tests/export.test.sh","title":"Export says bad again"}');
    await s.auto.update(s.dir, { stopped: true });
    await s.auto.settled();
    assert.equal(s.github.issues.length, 0);
    assert.equal(s.repos.automation.listFindings(s.dir).length, 0);
  });
});
