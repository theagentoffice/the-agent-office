import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { openDb } from './index.js';
import { Repositories } from './repositories.js';

const store = () => new Repositories(openDb(':memory:')).automation;
const REPO = '/code/app';

describe('automation store: claims', () => {
  it('gives an issue to one claimant only', () => {
    const s = store();
    const first = s.claim('acme/app#1', REPO, 60_000);
    const second = s.claim('acme/app#1', REPO, 60_000);
    assert.equal(first?.stage, 'queued');
    assert.equal(second, null);
  });

  it('moves a claim on only from the stage the mover expects, so a race acts once', () => {
    const s = store();
    s.claim('acme/app#1', REPO, 60_000);
    assert.equal(s.advanceClaim('acme/app#1', ['queued'], { stage: 'working' }), true);
    assert.equal(s.advanceClaim('acme/app#1', ['queued'], { stage: 'working' }), false);
    assert.equal(s.getClaim('acme/app#1')?.stage, 'working');
  });

  it('takes over a queued claim whose lease ran out, as after a crash, but not a live one', () => {
    const s = store();
    s.claim('acme/app#1', REPO, 1_000, Date.parse('2026-11-01T00:00:00Z'));
    assert.equal(s.claim('acme/app#1', REPO, 1_000, Date.parse('2026-11-01T00:00:00.500Z')), null);
    const later = s.claim('acme/app#1', REPO, 1_000, Date.parse('2026-11-01T01:00:00Z'));
    assert.equal(later?.attempt, 2);
  });

  it('never takes over a claim with a worker on it', () => {
    const s = store();
    s.claim('acme/app#1', REPO, 1_000, 0);
    s.advanceClaim('acme/app#1', ['queued'], { stage: 'working', agentId: 'a-1' });
    assert.equal(s.claim('acme/app#1', REPO, 1_000, Date.now()), null);
    assert.equal(s.isHeld('acme/app#1'), true);
    assert.equal(s.claimForAgent('a-1')?.issueKey, 'acme/app#1');
  });

  it('starts a fresh attempt on a released claim', () => {
    const s = store();
    s.claim('acme/app#1', REPO, 60_000);
    s.advanceClaim('acme/app#1', ['queued'], { stage: 'working', fixAttempts: 2, repro: { path: 't.sh', artifact: '/x', hash: 'h' } });
    s.advanceClaim('acme/app#1', ['working'], { stage: 'released' });
    const again = s.claim('acme/app#1', REPO, 60_000);
    assert.equal(again?.attempt, 2);
    assert.equal(again?.fixAttempts, 0);
    assert.equal(again?.repro, null);
  });
});

describe('automation store: runs, findings and the outbox', () => {
  it('remembers the last SHA observed, leaving out runs a restart cut off', () => {
    const s = store();
    const a = s.startRun(REPO, 'aaa', 'suite');
    s.finishRun(a, { status: 'passed' });
    s.startRun(REPO, 'bbb', 'suite');
    assert.equal(s.lastObservedSha(REPO), 'bbb');
    assert.equal(s.interruptRunning(), 1);
    assert.equal(s.lastObservedSha(REPO), 'aaa');
    assert.equal(s.lastGreenSuite(REPO)?.sha, 'aaa');
  });

  it('knows a finding by its fingerprint, so a repeat is not new', () => {
    const s = store();
    const f = { fingerprint: 'fp', classification: 'bug' as const, title: 'T', sha: 'aaa', test: 't', reproPath: null, reproHash: null, reproCommand: null, evidence: '' };
    assert.equal(s.saveFinding(REPO, f), true);
    assert.equal(s.saveFinding(REPO, { ...f, sha: 'bbb' }), false);
    assert.equal(s.listFindings(REPO).length, 1);
    assert.equal(s.getFinding('fp')?.sha, 'bbb');
  });

  it('queues one issue per finding however often it is asked', () => {
    const s = store();
    const e = { fingerprint: 'fp', repo: REPO, marker: 'm', title: 'T', body: 'B', labels: ['ready'] };
    s.enqueueIssue(e);
    s.updateOutbox('fp', { state: 'done', issueKey: 'acme/app#9' });
    const again = s.enqueueIssue({ ...e, title: 'Other' });
    assert.equal(again.state, 'done');
    assert.equal(again.title, 'T');
    assert.equal(s.unsettledOutbox().length, 0);
  });
});
