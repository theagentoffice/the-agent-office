import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { openDb, Repositories } from '../db/index.js';
import { classifyFailures, redact, SuiteScheduler, type ClassifiedFailure } from './qa.js';
import type { CommandResult, Exec } from './verify.js';

const REPO = '/code/app';
const scratch = mkdtempSync(join(tmpdir(), 'ao-qa-test-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

/** A suite that waits to be told how each run ends, keyed by the SHA its checkout was made at. */
function harness(command: string | null = 'npm run e2e') {
  const repos = new Repositories(openDb(':memory:'));
  const calls: Array<{ command: string; sha: string }> = [];
  const results = new Map<string, CommandResult[]>();
  const gates: Array<() => void> = [];
  let shaOf = '';
  const exec: Exec = async (cmd, opts) => {
    calls.push({ command: cmd, sha: opts.cwd });
    await new Promise<void>((resolve) => {
      gates.push(resolve);
      opts.signal?.addEventListener('abort', () => resolve());
    });
    const queue = results.get(opts.cwd) ?? [];
    return queue.shift() ?? { code: 0, output: 'ok' };
  };
  const runs: Array<{ failures: ClassifiedFailure[] }> = [];
  const scheduler = new SuiteScheduler({
    store: () => repos.automation,
    command: () => command,
    evidenceDir: join(scratch, 'evidence'),
    exec,
    checkout: async (_repo, sha) => {
      shaOf = sha;
      return { dir: sha, scratch: join(scratch, sha), cleanup: () => undefined };
    },
    onRun: (_r, _run, failures) => runs.push({ failures }),
  });
  const release = async () => {
    for (let i = 0; i < 20 && !gates.length; i++) await new Promise((r) => setTimeout(r, 5));
    gates.shift()?.();
    await new Promise((r) => setTimeout(r, 5));
  };
  return { repos, scheduler, calls, results, release, runs, sha: () => shaOf };
}

async function drain(h: ReturnType<typeof harness>) {
  for (let i = 0; i < 20 && (h.scheduler.activeSha(REPO) || h.scheduler.pendingSha(REPO)); i++) await h.release();
  await h.scheduler.idle();
}

describe('routine suite scheduler', () => {
  it('coalesces SHAs that arrive during a run to the newest, keeping the running one', async () => {
    const h = harness();
    assert.equal(h.scheduler.observe(REPO, 'a1'), 'started');
    assert.equal(h.scheduler.observe(REPO, 'b2'), 'coalesced');
    assert.equal(h.scheduler.observe(REPO, 'c3'), 'coalesced');
    assert.equal(h.scheduler.activeSha(REPO), 'a1');
    assert.equal(h.scheduler.pendingSha(REPO), 'c3');
    await drain(h);
    assert.deepEqual(h.repos.automation.listRuns(REPO).map((r) => r.sha).reverse(), ['a1', 'c3']);
  });

  it('dedupes a SHA it is running, waiting on, or has already run, also after a restart', async () => {
    const h = harness();
    h.scheduler.observe(REPO, 'a1');
    assert.equal(h.scheduler.observe(REPO, 'a1'), 'duplicate');
    await drain(h);
    assert.equal(h.scheduler.observe(REPO, 'a1'), 'duplicate');
    const restarted = new SuiteScheduler({ store: () => h.repos.automation, command: () => 'x', evidenceDir: scratch });
    assert.equal(restarted.observe(REPO, 'a1'), 'duplicate');
  });

  it('runs a SHA again whose run a restart or sleep cut off', async () => {
    const h = harness();
    h.scheduler.observe(REPO, 'a1');
    await new Promise((r) => setTimeout(r, 10));
    // The office quit mid-run; the next launch reconciles.
    const next = harness();
    const id = next.repos.automation.startRun(REPO, 'a1', 'suite');
    assert.equal(next.scheduler.reconcile(), 1);
    assert.equal(next.repos.automation.listRuns(REPO).find((r) => r.id === id)?.status, 'interrupted');
    assert.equal(next.scheduler.observe(REPO, 'a1'), 'started');
    await drain(next);
    await drain(h);
  });

  it('runs only the confirmed command and never a model: every run records zero model calls', async () => {
    const h = harness('npm run e2e');
    h.scheduler.observe(REPO, 'a1');
    await drain(h);
    h.results.set('b2', [{ code: 1, output: 'not ok 1 - login works' }, { code: 1, output: 'not ok 1 - login works' }]);
    h.scheduler.observe(REPO, 'b2');
    await drain(h);
    assert.ok(h.calls.length >= 3);
    assert.ok(h.calls.every((c) => c.command === 'npm run e2e'));
    assert.ok(h.repos.automation.listRuns(REPO).every((r) => r.modelCalls === 0));
  });

  it('is blocked, not passed, with no harness', async () => {
    const h = harness(null);
    h.scheduler.observe(REPO, 'a1');
    await h.scheduler.idle();
    const [run] = h.repos.automation.listRuns(REPO);
    assert.equal(run?.status, 'blocked');
    assert.match(run?.detail ?? '', /no harness/i);
    assert.equal(h.calls.length, 0);
  });

  it('Stop kills the run and drops what was waiting', async () => {
    const h = harness();
    h.scheduler.observe(REPO, 'a1');
    h.scheduler.observe(REPO, 'b2');
    await new Promise((r) => setTimeout(r, 10));
    h.scheduler.stop(REPO);
    await h.scheduler.idle();
    assert.equal(h.scheduler.pendingSha(REPO), null);
    assert.deepEqual(h.repos.automation.listRuns(REPO).map((r) => r.status), ['interrupted']);
  });
});

describe('classifying failures', () => {
  const fail = (...tests: string[]): CommandResult => ({ code: 1, output: tests.map((t, i) => `not ok ${i + 1} - ${t}`).join('\n') });
  const pass: CommandResult = { code: 0, output: 'ok' };

  it('calls a test that passes on the rerun flaky', () => {
    assert.equal(classifyFailures(REPO, fail('a'), pass, { previousFailing: [], hadGreen: true })[0]?.classification, 'flaky');
  });

  it('calls a twice-failing test a bug only when the suite, or that test, passed before', () => {
    assert.equal(classifyFailures(REPO, fail('a'), fail('a'), { previousFailing: [], hadGreen: true })[0]?.classification, 'bug');
    assert.equal(classifyFailures(REPO, fail('a'), fail('a'), { previousFailing: [], hadGreen: false })[0]?.classification, 'uncertain');
    const never = classifyFailures(REPO, fail('a', 'b'), fail('a', 'b'), { previousFailing: [], hadGreen: false, passedBefore: new Set(['a']) });
    assert.deepEqual(never.map((f) => [f.test, f.classification]), [['a', 'bug'], ['b', 'uncertain']], 'a test that passed before is a bug even if the suite was never all green');
  });

  it("calls a broken machine the environment's fault", () => {
    const env = { code: 127, output: 'sh: playwright: command not found' };
    assert.equal(classifyFailures(REPO, env, env, { previousFailing: [], hadGreen: true })[0]?.classification, 'environment');
  });

  it('keeps a known red test from hiding a new real bug beside it', () => {
    const out = classifyFailures(REPO, fail('old', 'new'), fail('old', 'new'), { previousFailing: ['old'], hadGreen: true });
    assert.deepEqual(out.map((f) => [f.test, f.classification, f.known]), [['old', 'bug', true], ['new', 'bug', false]]);
    assert.notEqual(out[0]?.fingerprint, out[1]?.fingerprint);
  });

  it('redacts tokens, keys and passwords from evidence', () => {
    const text = 'token=abcdef123456 Authorization: Bearer abcdefghijklmnop ghp_abcdefghijklmnopqrstuvwxyz0123 sk-ant-abcdefghijklmnopqrst';
    const out = redact(text);
    for (const secret of ['abcdef123456', 'abcdefghijklmnop', 'ghp_abc', 'sk-ant']) assert.ok(!out.includes(secret), `${secret} leaked: ${out}`);
  });
});
