import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_CONFIG, type Config, type RepoAutomation } from '../config.js';
import { openDb, Repositories } from '../db/index.js';
import { AutoIntake, issueKind, type IntakeOffice, type IntakeTracker, type ReadyIssue } from './intake.js';

const READY = 'ready for development';
const FEATURE = '## Acceptance criteria\n- [ ] A user can export a CSV';

function cfgFor(repos: Record<string, Partial<RepoAutomation>>): Config {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.repos.automation = repos;
  return cfg;
}

class Tracker implements IntakeTracker {
  issues = new Map<string, ReadyIssue & { open: boolean }>();
  prs = new Map<string, string[]>();
  /** When each issue was last reopened. */
  reopened = new Map<string, string>();
  add(key: string, extra: Partial<ReadyIssue> = {}) {
    this.issues.set(key, { key, title: 'Export', body: FEATURE, labels: [READY], assignees: [], open: true, ...extra });
  }
  async listLabeled(repo: string, label: string) {
    return [...this.issues.values()].filter((i) => i.key.startsWith(`${repo}#`) && i.open && i.labels.includes(label)).map((i) => ({ ...i }));
  }
  async issueNow(key: string) {
    const i = this.issues.get(key);
    if (!i) throw new Error('gone');
    return { ...i };
  }
  async linkedOpenPrs(key: string) {
    return this.prs.get(key) ?? [];
  }
  async reopenedAfter(key: string, at: string) {
    const when = this.reopened.get(key);
    return !!when && when > at;
  }
}

class Office implements IntakeOffice {
  hires: Array<{ ticketKey: string; repo: string; note: string }> = [];
  desks = 10;
  owned = new Set<string>();
  hasCapacity() {
    return this.hires.length < this.desks;
  }
  /** Workers and worktrees alike: `ignoreWorktree` sees none, as a test with no live worker. */
  async isOwned(key: string, _repo?: string, opts?: { ignoreWorktree?: boolean }) {
    return !opts?.ignoreWorktree && this.owned.has(key);
  }
  async hire(req: { ticketKey: string; repo: string; note: string }) {
    await new Promise((r) => setTimeout(r, 5));
    this.hires.push(req);
    return { id: `a-${this.hires.length}` };
  }
}

function setup(repos: Record<string, Partial<RepoAutomation>> = { '/code/app': { autoDev: true } }) {
  const cfg = cfgFor(repos);
  const store = new Repositories(openDb(':memory:')).automation;
  const tracker = new Tracker();
  const office = new Office();
  const make = () => new AutoIntake(cfg, () => store, tracker, office, '/tmp/repros');
  return { cfg, store, tracker, office, intake: make(), make };
}

const APP = [{ path: '/code/app', github: 'acme/app' }];

describe('Auto-development intake', () => {
  it('takes any issue carrying Ready, with no QA finding needed, once', async () => {
    const { tracker, office, intake, store } = setup();
    tracker.add('acme/app#4');
    await intake.tick(APP);
    await intake.tick(APP);
    assert.deepEqual(office.hires.map((h) => h.ticketKey), ['github:acme/app#4']);
    assert.match(office.hires[0]?.note ?? '', /CANDIDATE_READY/);
    assert.equal(store.getClaim('acme/app#4')?.agentId, 'a-1');
    assert.equal(store.getClaim('acme/app#4')?.kind, 'feature');
  });

  it('hires once when polls land together, and again not after a restart', async () => {
    const { tracker, office, intake, make } = setup();
    tracker.add('acme/app#4');
    await Promise.all([intake.tick(APP), intake.tick(APP), make().tick(APP)]);
    await make().tick(APP);
    assert.equal(office.hires.length, 1);
  });

  it('does nothing with Auto-development off, paused or stopped', async () => {
    for (const a of [{ autoDev: false, qa: true }, { autoDev: true, paused: true }, { autoDev: true, stopped: true }]) {
      const { tracker, office, intake } = setup({ '/code/app': a });
      tracker.add('acme/app#4');
      await intake.tick(APP);
      assert.equal(office.hires.length, 0, JSON.stringify(a));
    }
  });

  it('skips work someone already owns: an assignee, a worker or worktree, an open PR', async () => {
    const { tracker, office, intake } = setup();
    tracker.add('acme/app#1', { assignees: ['ari'] });
    tracker.add('acme/app#2');
    office.owned.add('github:acme/app#2');
    tracker.add('acme/app#3');
    tracker.prs.set('acme/app#3', ['https://github.com/acme/app/pull/9']);
    const events = await intake.tick(APP);
    assert.equal(office.hires.length, 0);
    assert.deepEqual(events.map((e) => e.outcome), ['skipped', 'skipped', 'released']);
  });

  it('gives an error issue reopened after its PR another attempt, past the first attempt\'s worktree, and only then (issue #654)', async () => {
    const { tracker, office, intake, store } = setup();
    tracker.add('acme/app#4', { body: `${FEATURE}\n\n<!-- agent-office-error:abcd1234 -->` });
    await intake.tick(APP);
    store.advanceClaim('acme/app#4', ['working'], { stage: 'pr', prUrl: 'https://github.com/acme/app/pull/9' });
    // The first attempt's worktree is still on disk.
    office.owned.add('github:acme/app#4');
    // Still labelled Ready, but not reopened since the PR: nothing.
    await intake.tick(APP);
    assert.equal(office.hires.length, 1);
    tracker.reopened.set('acme/app#4', new Date(Date.now() + 1000).toISOString());
    await intake.tick(APP);
    assert.equal(office.hires.length, 2);
    assert.equal(store.getClaim('acme/app#4')?.attempt, 2);
    assert.equal(store.getClaim('acme/app#4')?.stage, 'working');
  });

  it('gives any other issue reopened after its PR no second worker', async () => {
    const { tracker, office, intake, store } = setup();
    tracker.add('acme/app#4');
    await intake.tick(APP);
    store.advanceClaim('acme/app#4', ['working'], { stage: 'pr', prUrl: 'https://github.com/acme/app/pull/9' });
    tracker.reopened.set('acme/app#4', new Date(Date.now() + 1000).toISOString());
    await intake.tick(APP);
    assert.equal(office.hires.length, 1);
    assert.equal(store.getClaim('acme/app#4')?.stage, 'pr');
  });

  it('sends an unclear issue to Needs you rather than starting on it, once', async () => {
    const { tracker, office, intake, store } = setup();
    tracker.add('acme/app#5', { title: 'Make it better', body: 'pls' });
    await intake.tick(APP);
    await intake.tick(APP);
    assert.equal(office.hires.length, 0);
    assert.equal(store.getClaim('acme/app#5')?.stage, 'needs_you');
  });

  it('looks again at an unclear issue once it is given acceptance criteria', async () => {
    const { tracker, office, intake, store } = setup();
    tracker.add('acme/app#5', { title: 'Make it better', body: 'pls' });
    await intake.tick(APP);
    assert.equal(store.getClaim('acme/app#5')?.stage, 'needs_you');
    tracker.issues.get('acme/app#5')!.body = FEATURE;
    await intake.tick(APP);
    assert.deepEqual(office.hires.map((h) => h.ticketKey), ['github:acme/app#5']);
  });

  it('queues past the desk limit, and starts nobody when Ready is removed while queued', async () => {
    const { tracker, office, intake, store } = setup();
    office.desks = 0;
    tracker.add('acme/app#6');
    assert.equal((await intake.tick(APP))[0]?.outcome, 'queued');
    tracker.issues.get('acme/app#6')!.labels = [];
    office.desks = 5;
    const events = await intake.tick(APP);
    assert.deepEqual(events.map((e) => e.outcome), ['released']);
    assert.equal(office.hires.length, 0);
    assert.equal(store.getClaim('acme/app#6')?.stage, 'released');
  });

  it('checks Ready again right before the start, against the tracker as it is now', async () => {
    const { tracker, office, intake, store } = setup();
    tracker.add('acme/app#7');
    const listed = tracker.listLabeled.bind(tracker);
    tracker.listLabeled = async (repo, label) => {
      const out = await listed(repo, label);
      tracker.issues.get('acme/app#7')!.labels = []; // removed between the list and the start
      return out;
    };
    await intake.tick(APP);
    assert.equal(office.hires.length, 0);
    assert.equal(store.getClaim('acme/app#7')?.stage, 'released');
  });

  it('leaves active work alone when Ready is removed', async () => {
    const { tracker, office, intake, store } = setup();
    tracker.add('acme/app#8');
    await intake.tick(APP);
    tracker.issues.get('acme/app#8')!.labels = [];
    await intake.tick(APP);
    assert.equal(office.hires.length, 1);
    assert.equal(store.getClaim('acme/app#8')?.stage, 'working');
  });

  it('lets repos take turns, so one busy repo cannot starve another', async () => {
    const { tracker, office, intake } = setup({ '/code/a': { autoDev: true }, '/code/b': { autoDev: true } });
    for (const n of [1, 2, 3]) tracker.add(`acme/a#${n}`);
    tracker.add('acme/b#1');
    office.desks = 2;
    await intake.tick([{ path: '/code/a', github: 'acme/a' }, { path: '/code/b', github: 'acme/b' }]);
    assert.deepEqual(office.hires.map((h) => h.ticketKey), ['github:acme/a#1', 'github:acme/b#1']);
  });

  it('reads the kind of work from labels and text', () => {
    assert.equal(issueKind({ title: 'Crash', body: 'Steps to reproduce: click save. Expected: saved. Actual: crash.', labels: ['bug'] }, null), 'bug');
    assert.equal(issueKind({ title: 'Export', body: FEATURE, labels: [] }, null), 'feature');
    assert.equal(issueKind({ title: 'Idea', body: 'what if', labels: [] }, null), 'unclear');
  });
});
