import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_CONFIG, type Config, type RepoAutomation } from '../config.js';
import { openDb, Repositories } from '../db/index.js';
import { canWrite, decide } from './authority.js';

const REPO = '/code/app';

function cfgWith(a: Partial<RepoAutomation> | null): Config {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.repos.automation = a ? { [REPO]: a } : {};
  return cfg;
}

const allActions = ['start', 'issue', 'commit', 'push', 'pr', 'merge'] as const;

describe('automation authority', () => {
  it('allows nothing for a repo with no settings, as after an upgrade', () => {
    for (const flow of ['qa', 'dev', 'merge'] as const) {
      for (const action of allActions) assert.equal(canWrite(cfgWith(null), REPO, flow, action, { ready: true }).ok, false);
    }
  });

  it('merges only with Auto-merge on, and not while paused or stopped, as a merge is an outside write', () => {
    assert.match(canWrite(cfgWith({ qa: true, autoDev: true }), REPO, 'merge', 'merge').reason, /Auto-merge is off for this repo/);
    assert.deepEqual(canWrite(cfgWith({ autoMerge: true }), REPO, 'merge', 'merge'), { ok: true, reason: 'Auto-merge is on.' });
    assert.match(canWrite(cfgWith({ autoMerge: true, paused: true }), REPO, 'merge', 'merge').reason, /paused/);
    assert.match(canWrite(cfgWith({ autoMerge: true, stopped: true }), REPO, 'merge', 'merge').reason, /Stopped/);
    // The merge switch is its own: it neither turns on with the others nor turns them on.
    assert.equal(canWrite(cfgWith({ autoMerge: true }), REPO, 'dev', 'push').ok, false);
  });

  it('merges a running goal’s PR with the switch off, still not while paused or stopped, and lends the goal to no other flow (issue #72)', () => {
    assert.deepEqual(canWrite(cfgWith({}), REPO, 'merge', 'merge', { goal: true }), { ok: true, reason: "Auto-merge is on for this mission's PRs." });
    assert.deepEqual(canWrite(cfgWith(null), REPO, 'merge', 'merge', { goal: true }).ok, true);
    assert.match(canWrite(cfgWith({ paused: true }), REPO, 'merge', 'merge', { goal: true }).reason, /paused/);
    assert.match(canWrite(cfgWith({ stopped: true }), REPO, 'merge', 'merge', { goal: true }).reason, /Stopped/);
    assert.equal(canWrite(cfgWith({}), REPO, 'dev', 'push', { goal: true }).ok, false);
  });

  it('keeps the two flows apart across all four combinations', () => {
    const combos: Array<[boolean, boolean]> = [[false, false], [true, false], [false, true], [true, true]];
    for (const [qa, autoDev] of combos) {
      const cfg = cfgWith({ qa, autoDev });
      assert.equal(canWrite(cfg, REPO, 'qa', 'issue').ok, qa, `qa=${qa} autoDev=${autoDev}: QA issue`);
      assert.equal(canWrite(cfg, REPO, 'qa', 'pr').ok, qa, `qa=${qa}: QA's test PR`);
      assert.equal(canWrite(cfg, REPO, 'dev', 'start', { ready: true }).ok, autoDev, `autoDev=${autoDev}: dev start`);
      assert.equal(canWrite(cfg, REPO, 'dev', 'push').ok, autoDev, `autoDev=${autoDev}: dev push`);
    }
  });

  it('starts development only on an issue that still has Ready', () => {
    const cfg = cfgWith({ autoDev: true });
    assert.equal(canWrite(cfg, REPO, 'dev', 'start', { ready: true }).ok, true);
    assert.match(canWrite(cfg, REPO, 'dev', 'start', { ready: false }).reason, /no longer has the "ready for development" label/);
    // Ready taken off later doesn't stop the work it already authorised.
    assert.equal(canWrite(cfg, REPO, 'dev', 'pr').ok, true);
  });

  it('pauses starts and outside writes but lets a running turn commit locally', () => {
    const cfg = cfgWith({ qa: true, autoDev: true, paused: true });
    for (const action of ['start', 'issue', 'push', 'pr'] as const) assert.equal(canWrite(cfg, REPO, 'dev', action, { ready: true }).ok, false, action);
    assert.equal(canWrite(cfg, REPO, 'dev', 'commit').ok, true);
  });

  it('stops everything, local commits included', () => {
    const cfg = cfgWith({ qa: true, autoDev: true, stopped: true });
    for (const action of allActions) assert.equal(canWrite(cfg, REPO, 'dev', action, { ready: true }).ok, false, action);
  });

  it('never inherits global auto mode', () => {
    const cfg = cfgWith(null);
    cfg.agents.autoApprove = true;
    assert.equal(canWrite(cfg, REPO, 'dev', 'push').ok, false);
    assert.equal(canWrite(cfg, REPO, 'merge', 'merge').ok, false);
  });

  it('sees a switch turned off at once, as the config the office holds is the one it checks', () => {
    const cfg = cfgWith({ autoDev: true });
    assert.equal(canWrite(cfg, REPO, 'dev', 'push').ok, true);
    cfg.repos.automation[REPO] = { autoDev: false };
    assert.equal(canWrite(cfg, REPO, 'dev', 'push').ok, false);
  });

  it('writes every decision to the audit log', () => {
    const repos = new Repositories(openDb(':memory:'));
    decide(cfgWith({ qa: true }), repos.automation, REPO, 'qa', 'issue', 'A finding');
    decide(cfgWith({ qa: true, paused: true }), repos.automation, REPO, 'qa', 'issue', 'Another');
    decide(cfgWith({ autoMerge: true }), repos.automation, REPO, 'merge', 'merge', 'https://github.com/acme/app/pull/1');
    const log = repos.automation.listDecisions(REPO);
    assert.deepEqual(log.map((d) => [d.subject, d.allowed]), [['https://github.com/acme/app/pull/1', true], ['Another', false], ['A finding', true]]);
    assert.deepEqual(log.map((d) => [d.flow, d.action])[0], ['merge', 'merge']);
  });
});
