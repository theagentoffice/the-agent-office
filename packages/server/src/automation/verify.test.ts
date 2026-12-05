import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { run } from '../util.js';
import { failingTests, isSafeRepoPath, passingTests, privateEnv, publishVerified, reproCommand, runInCheckout, sha256, verifyCandidate, weakenedAssertions, type Exec } from './verify.js';

const root = mkdtempSync(join(tmpdir(), 'ao-verify-test-'));
after(() => rmSync(root, { recursive: true, force: true }));

/** The repo's own runner: every test, or just the one file it is given, as the repro is run. */
const RUNNER = 'if [ -n "$1" ]; then sh "$1"; exit $?; fi\nf=0; for t in tests/*.test.sh; do sh "$t" || f=1; done; exit $f\n';
const SUITE = 'sh run.sh';
const APP_TEST = 'grep -q good app.txt && echo "ok 1 - app is good" || { echo "not ok 1 - app is good"; exit 1; }\n';
let n = 0;

const git = (cwd: string, ...args: string[]) => run('git', args, { cwd }).then((r) => r.stdout.trim());

/** A repo with a bare origin, `main` holding `files`. */
async function repo(files: Record<string, string>): Promise<{ dir: string; origin: string; base: string }> {
  const dir = join(root, `r${++n}`);
  const origin = join(root, `o${n}.git`);
  mkdirSync(dir);
  await git(root, 'init', '--quiet', '--bare', origin);
  await git(dir, 'init', '--quiet', '-b', 'main');
  await git(dir, 'config', 'user.email', 'qa@example.com');
  await git(dir, 'config', 'user.name', 'QA');
  await git(dir, 'remote', 'add', 'origin', origin);
  write(dir, { 'run.sh': RUNNER, ...files });
  await git(dir, 'add', '-A');
  await git(dir, 'commit', '--quiet', '-m', 'base');
  await git(dir, 'push', '--quiet', 'origin', 'main');
  return { dir, origin, base: await git(dir, 'rev-parse', 'HEAD') };
}

function write(dir: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

/** Commits `files` on `branch` off main and returns the SHA, leaving main checked out. */
async function candidate(dir: string, branch: string, files: Record<string, string>, remove: string[] = []): Promise<string> {
  await git(dir, 'checkout', '--quiet', '-B', branch, 'main');
  write(dir, files);
  for (const r of remove) await git(dir, 'rm', '--quiet', r);
  await git(dir, 'add', '-A');
  await git(dir, 'commit', '--quiet', '-m', branch);
  const sha = await git(dir, 'rev-parse', 'HEAD');
  await git(dir, 'checkout', '--quiet', 'main');
  return sha;
}

const base = { 'app.txt': 'good\n', 'tests/app.test.sh': APP_TEST };
const verify = (r: { dir: string; base: string }, sha: string, extra: Partial<Parameters<typeof verifyCandidate>[0]> = {}) =>
  verifyCandidate({ repoPath: r.dir, sha, baseSha: r.base, command: SUITE, kind: 'feature', sensitivePatterns: ['**/auth/**'], ...extra });

describe('a fresh checkout', () => {
  const recording = (codes: Record<string, number> = {}) => {
    const ran: string[] = [];
    const exec: Exec = async (command) => {
      ran.push(command);
      return { code: codes[command] ?? 0, output: `ran ${command}` };
    };
    return { ran, exec };
  };

  it('installs the locked dependencies before the command, and only when there is a lockfile', async () => {
    const withLock = join(root, `lock${++n}`);
    write(withLock, { 'package-lock.json': '{}' });
    const a = recording();
    await runInCheckout('npm run test:e2e', { cwd: withLock, env: {}, exec: a.exec });
    assert.deepEqual(a.ran, ['npm ci --no-audit --no-fund --prefer-offline', 'npm run test:e2e']);
    const bare = join(root, `bare${++n}`);
    mkdirSync(bare);
    const b = recording();
    await runInCheckout('sh run.sh', { cwd: bare, env: {}, exec: b.exec });
    assert.deepEqual(b.ran, ['sh run.sh']);
  });

  it('says the install failed, and never runs the command after it', async () => {
    const dir = join(root, `lock${++n}`);
    write(dir, { 'yarn.lock': '' });
    const r = recording({ 'yarn install --frozen-lockfile': 1 });
    const result = await runInCheckout('yarn test', { cwd: dir, env: {}, exec: r.exec });
    assert.deepEqual(r.ran, ['yarn install --frozen-lockfile']);
    assert.equal(result.code, 1);
    assert.match(result.output, /Installing dependencies with `yarn install --frozen-lockfile` failed, so the suite did not run/);
  });

  it('shares the download caches, not the home folder or the npm settings the office was started with', async () => {
    const scratch = join(root, `env${++n}`);
    process.env.npm_config_ignore_scripts = 'true';
    process.env.npm_config_userconfig = '/Users/someone/.npmrc';
    const env = await privateEnv(scratch).finally(() => {
      delete process.env.npm_config_ignore_scripts;
      delete process.env.npm_config_userconfig;
    });
    assert.equal(env.npm_config_ignore_scripts, undefined);
    assert.equal(env.npm_config_userconfig, undefined);
    assert.equal(env.HOME, join(scratch, 'home'));
    for (const name of ['npm_config_cache', 'PLAYWRIGHT_BROWSERS_PATH', 'electron_config_cache']) {
      assert.ok(env[name] && !env[name]!.startsWith(scratch), `${name} points outside the scratch home`);
    }
  });
});

describe('verifying a candidate', () => {
  it("checks out exactly the commit, not what the worker left uncommitted", async () => {
    const r = await repo(base);
    const sha = await candidate(r.dir, 'feat', { 'tests/new.test.sh': 'echo "ok 1 - new"\n' });
    const wt = join(root, `wt${n}`);
    await git(r.dir, 'worktree', 'add', '--quiet', wt, 'feat');
    writeFileSync(join(wt, 'app.txt'), 'broken\n'); // uncommitted
    assert.equal((await verify(r, sha)).outcome, 'passed');
  });

  it('blames the worker for a test that passes on the base and fails on the candidate', async () => {
    const r = await repo(base);
    const sha = await candidate(r.dir, 'fix', { 'app.txt': 'bad\n', 'tests/new.test.sh': 'echo "ok 1 - new"\n' });
    const result = await verify(r, sha);
    assert.equal(result.outcome, 'regression');
    assert.deepEqual(result.newFailures, ['app is good']);
  });

  it('lists failures the base shares as existing, and blocks a bug fix that cannot be checked apart from them', async () => {
    const r = await repo({ ...base, 'tests/old.test.sh': 'echo "not ok 1 - old broken"; exit 1\n' });
    const sha = await candidate(r.dir, 'feat', { 'tests/new.test.sh': 'echo "ok 1 - new"\n' });
    const feature = await verify(r, sha);
    assert.equal(feature.outcome, 'existing_failure');
    assert.deepEqual(feature.existingFailures, ['old broken']);
    assert.equal((await verify(r, sha, { kind: 'bug' })).outcome, 'blocked');
  });

  it('blocks, rather than publishes, when the command fails everywhere without running a test', async () => {
    const r = await repo(base);
    const sha = await candidate(r.dir, 'qa', { 'tests/new.test.sh': 'echo "ok 1 - new"\n' });
    for (const kind of ['tests', 'feature'] as const) {
      const result = await verify(r, sha, { kind, command: 'npm run build' });
      assert.equal(result.outcome, 'blocked', kind);
      assert.match(result.reasons.join(), /without naming a failing test/);
    }
  });

  it('turns away a feature with no new tests', async () => {
    const r = await repo(base);
    const sha = await candidate(r.dir, 'feat', { 'README.md': 'more\n' });
    assert.match((await verify(r, sha)).reasons.join(), /no new tests/);
  });

  it('sends a candidate touching a sensitive path to a person, without running it', async () => {
    const r = await repo(base);
    const sha = await candidate(r.dir, 'feat', { 'src/auth/login.js': 'x', 'tests/new.test.sh': 'echo ok\n' });
    const result = await verify(r, sha);
    assert.equal(result.outcome, 'needs_review');
    assert.match(result.reasons.join(), /src\/auth\/login.js matches a sensitive path/);
  });

  it('sends weakened assertions to a person', async () => {
    const r = await repo({ ...base, 'tests/b.test.js': 'test("b", () => {\n  expect(total).toBe(3);\n});\n' });
    const sha = await candidate(r.dir, 'feat', { 'tests/b.test.js': 'test("b", () => {\n});\n' });
    assert.match((await verify(r, sha)).reasons.join(), /tests\/b.test.js lost assertions/);
  });

  it("keeps QA's own change to tests only", async () => {
    const r = await repo(base);
    const sha = await candidate(r.dir, 'qa', { 'app.txt': 'good\nchanged\n', 'tests/new.test.sh': 'echo ok\n' });
    assert.match((await verify(r, sha, { kind: 'tests' })).reasons.join(), /app.txt is not a test file/);
  });

  it("lets QA add a test-runner config, but not touch package.json", async () => {
    const r = await repo(base);
    const sha = await candidate(r.dir, 'qa', { 'packages/ui/playwright.config.ts': 'export default {};\n', 'packages/ui/package.json': '{}\n', 'tests/new.test.sh': 'echo "ok 1 - new"\n' });
    const reasons = (await verify(r, sha, { kind: 'tests' })).reasons.join();
    assert.doesNotMatch(reasons, /playwright.config.ts/);
    assert.match(reasons, /packages\/ui\/package.json is not a test file/);
  });

  describe('with the original repro', () => {
    const reproText = 'grep -q good app.txt && echo "ok 1 - repro" || { echo "not ok 1 - repro"; exit 1; }\n';
    const stored = (text = reproText) => {
      const artifact = join(root, `repro-${++n}`);
      writeFileSync(artifact, text);
      return { path: 'tests/repro.test.sh', artifact, hash: sha256(reproText) };
    };

    it('passes a fix whose repro fails on the base and passes on the candidate', async () => {
      const r = await repo({ 'app.txt': 'bad\n', 'tests/app.test.sh': 'echo "ok 1 - other"\n' });
      const sha = await candidate(r.dir, 'fix', { 'app.txt': 'good\n' });
      const result = await verify(r, sha, { kind: 'bug', repro: stored() });
      assert.equal(result.outcome, 'passed', result.reasons.join());
    });

    it('restores the repro from its stored bytes, and flags a fixer who changed it', async () => {
      const r = await repo({ 'app.txt': 'bad\n', 'tests/app.test.sh': 'echo ok\n', 'tests/repro.test.sh': reproText });
      const sha = await candidate(r.dir, 'fix', { 'tests/repro.test.sh': 'echo "ok 1 - repro"\n' });
      const result = await verify(r, sha, { kind: 'bug', repro: stored() });
      assert.equal(result.outcome, 'needs_review');
      assert.match(result.reasons.join(), /changed the original repro/);
    });

    it('lets a fix carry the repro unchanged, as the regression test it is', async () => {
      const r = await repo({ 'app.txt': 'bad\n', 'tests/app.test.sh': 'echo "ok 1 - other"\n' });
      const sha = await candidate(r.dir, 'fix', { 'app.txt': 'good\n', 'tests/repro.test.sh': reproText });
      assert.equal((await verify(r, sha, { kind: 'bug', repro: stored() })).outcome, 'passed');
    });

    it('blocks when the stored repro no longer matches its hash', async () => {
      const r = await repo({ 'app.txt': 'bad\n', 'tests/app.test.sh': 'echo ok\n' });
      const sha = await candidate(r.dir, 'fix', { 'app.txt': 'good\n' });
      const result = await verify(r, sha, { kind: 'bug', repro: stored('echo tampered\n') });
      assert.equal(result.outcome, 'blocked');
      assert.match(result.reasons.join(), /no longer matches its hash/);
    });

    it('blocks a repro whose path is not a plain one inside the repo, without running anything', async () => {
      const r = await repo({ 'app.txt': 'bad\n', 'tests/app.test.sh': 'echo ok\n' });
      const sha = await candidate(r.dir, 'fix', { 'app.txt': 'good\n' });
      const runs: string[] = [];
      const result = await verify(r, sha, { kind: 'bug', repro: { ...stored(), path: 'tests/x.sh; touch /tmp/pwned' }, exec: async (c) => (runs.push(c), { code: 0, output: '' }) });
      assert.equal(result.outcome, 'blocked');
      assert.deepEqual(runs, []);
    });

    it('blocks a repro that passes on the base, since it proves nothing', async () => {
      const r = await repo({ 'app.txt': 'good\n', 'tests/app.test.sh': 'echo ok\n' });
      const sha = await candidate(r.dir, 'fix', { 'tests/app.test.sh': 'echo ok again\n' });
      assert.equal((await verify(r, sha, { kind: 'bug', repro: stored() })).outcome, 'blocked');
    });
  });
});

describe('publishing a verified commit', () => {
  const allow = () => ({ ok: true, reason: '' });

  it("pushes the verified SHA's branch and opens its PR", async () => {
    const r = await repo(base);
    const sha = await candidate(r.dir, 'fix-1', { 'app.txt': 'good!\n' });
    const prs: string[] = [];
    const out = await publishVerified({ repoPath: r.dir, branch: 'fix-1', sha, baseBranch: 'main', authorize: allow, openPr: async (head, b) => (prs.push(`${head}->${b}`), 'https://github.com/acme/app/pull/1') });
    assert.deepEqual(out, { ok: true, prUrl: 'https://github.com/acme/app/pull/1' });
    assert.deepEqual(prs, ['fix-1->main']);
    assert.equal((await git(r.dir, 'ls-remote', 'origin', 'refs/heads/fix-1')).split('\t')[0], sha);
  });

  it('refuses a branch that moved on since the SHA was verified', async () => {
    const r = await repo(base);
    const sha = await candidate(r.dir, 'fix-2', { 'app.txt': 'good!\n' });
    await git(r.dir, 'checkout', '--quiet', 'fix-2');
    writeFileSync(join(r.dir, 'app.txt'), 'unverified\n');
    await git(r.dir, 'commit', '--quiet', '-am', 'later');
    await git(r.dir, 'checkout', '--quiet', 'main');
    const out = await publishVerified({ repoPath: r.dir, branch: 'fix-2', sha, baseBranch: 'main', authorize: allow, openPr: async () => assert.fail('no PR') });
    assert.equal(out.ok, false);
    assert.equal(await git(r.dir, 'ls-remote', 'origin', 'refs/heads/fix-2'), '');
  });

  it('never pushes to a protected branch', async () => {
    const r = await repo(base);
    const sha = await git(r.dir, 'rev-parse', 'main');
    const out = await publishVerified({ repoPath: r.dir, branch: 'main', sha, baseBranch: 'main', authorize: allow, openPr: async () => assert.fail('no PR') });
    assert.equal(out.ok, false);
  });

  it('opens no PR when authority is withdrawn between the push and the PR', async () => {
    const r = await repo(base);
    const sha = await candidate(r.dir, 'fix-3', { 'app.txt': 'good!\n' });
    const out = await publishVerified({
      repoPath: r.dir, branch: 'fix-3', sha, baseBranch: 'main',
      authorize: (action) => (action === 'pr' ? { ok: false, reason: 'Stopped for this repo.' } : allow()),
      openPr: async () => assert.fail('no PR'),
    });
    assert.deepEqual(out, { ok: false, reason: 'Stopped for this repo.', pushed: true });
  });

  it('stops at "local commit, publish blocked" when the push is refused', async () => {
    const r = await repo(base);
    const sha = await candidate(r.dir, 'fix-4', { 'app.txt': 'good!\n' });
    await git(r.dir, 'remote', 'set-url', 'origin', join(root, 'nowhere.git'));
    const out = await publishVerified({ repoPath: r.dir, branch: 'fix-4', sha, baseBranch: 'main', authorize: allow, openPr: async () => assert.fail('no PR') });
    assert.equal(out.ok, false);
    assert.match(out.ok ? '' : out.reason, /Local commit .* is ready, but publishing is blocked/);
  });
});

describe('running a repro', () => {
  it('runs only the confirmed command, with the repro path as one quoted argument', () => {
    assert.equal(reproCommand('npx playwright test', 'e2e/export.spec.ts'), "npx playwright test 'e2e/export.spec.ts'");
    for (const bad of ['../x.sh', '/etc/passwd', 'a b.sh', "x';rm -rf ~;'", 'a/./b', '$(id)']) {
      assert.equal(isSafeRepoPath(bad), false, bad);
      assert.throws(() => reproCommand('npm test', bad));
    }
  });
});

describe('reading test output', () => {
  it('finds failing test names in the common reporters', () => {
    assert.deepEqual(failingTests('ok 1 - a\nnot ok 2 - b # TODO\n✖ c (12ms)\n  ● Suite › d\nFAILED tests/x.py::e'), ['b', 'c', 'Suite › d', 'tests/x.py::e']);
  });

  it('finds passing test names too, so coverage only moves for journeys a run exercised', () => {
    assert.deepEqual(passingTests('ok 1 - a\nnot ok 2 - b\n✔ c (3ms)\n  ✓ d'), ['a', 'c', 'd']);
  });

  it('counts assertions taken out of test files only', () => {
    const diff = 'diff --git a/src/a.ts b/src/a.ts\n-  expect(x)\ndiff --git a/t/a.test.ts b/t/a.test.ts\n-  expect(x).toBe(1)\n+  // gone\n';
    assert.deepEqual(weakenedAssertions(diff), ['t/a.test.ts']);
  });
});
