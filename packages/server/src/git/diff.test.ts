import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { worktreeDiff, worktreeDiffCount } from './diff.js';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8' });

/** A repo on main, and a branch `work` with one commit, an edit and an untracked file on top. */
function workingRepo() {
  const repo = mkdtempSync(join(tmpdir(), 'ao-diff-test-'));
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  writeFileSync(join(repo, 'kept.txt'), 'one\ntwo\nthree\n');
  writeFileSync(join(repo, 'gone.txt'), 'bye\n');
  writeFileSync(join(repo, '.gitignore'), 'ignored.log\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');
  git(repo, 'checkout', '-q', '-b', 'work');
  writeFileSync(join(repo, 'committed.txt'), 'a\nb\n');
  git(repo, 'add', 'committed.txt');
  git(repo, 'commit', '-q', '-m', 'add committed');
  writeFileSync(join(repo, 'kept.txt'), 'one\nTWO\nthree\n');
  rmSync(join(repo, 'gone.txt'));
  writeFileSync(join(repo, 'new file.txt'), 'fresh\n');
  writeFileSync(join(repo, 'ignored.log'), 'noise\n');
  return repo;
}

describe('worktreeDiff', () => {
  it('has committed, uncommitted and untracked changes, and stages nothing', async () => {
    const repo = workingRepo();
    const before = git(repo, 'status', '--porcelain');
    const diff = await worktreeDiff(repo, 'main');
    assert.deepEqual(
      diff.files.map((f) => [f.path, f.status, f.added, f.removed]),
      [
        ['committed.txt', 'added', 2, 0],
        ['gone.txt', 'deleted', 0, 1],
        ['kept.txt', 'modified', 1, 1],
        ['new file.txt', 'added', 1, 0],
      ],
    );
    assert.ok(diff.files.every((f) => f.bytes > 0));
    assert.match(diff.patch, /\+TWO/);
    assert.match(diff.patch, /\+fresh/);
    assert.doesNotMatch(diff.patch, /noise/);
    assert.equal(diff.tooLarge, false);
    assert.equal(git(repo, 'status', '--porcelain'), before);
    assert.equal(git(repo, 'diff', '--cached', '--name-only'), '');
  });

  it('leaves the patch out over the cap, and still gives one file', async () => {
    const repo = workingRepo();
    const big = await worktreeDiff(repo, 'main', { cap: 50 });
    assert.equal(big.tooLarge, true);
    assert.equal(big.patch, '');
    assert.equal(big.files.length, 4);

    const one = await worktreeDiff(repo, 'main', { file: 'kept.txt' });
    assert.deepEqual(one.files.map((f) => f.path), ['kept.txt']);
    assert.match(one.patch, /-two\n\+TWO/);
    assert.doesNotMatch(one.patch, /fresh/);
    assert.equal(one.fingerprint, big.fingerprint);
  });

  it('shows only uncommitted work when the base is nowhere to be found', async () => {
    const repo = workingRepo();
    const diff = await worktreeDiff(repo, 'no-such-branch');
    assert.deepEqual(diff.files.map((f) => f.path), ['gone.txt', 'kept.txt', 'new file.txt']);
  });

  it('counts the changes, with a fingerprint that moves on an edit', async () => {
    const repo = workingRepo();
    const count = await worktreeDiffCount(repo, 'main');
    assert.deepEqual({ ...count, fingerprint: '' }, { files: 4, added: 4, removed: 2, fingerprint: '' });
    assert.equal(count.fingerprint, (await worktreeDiff(repo, 'main')).fingerprint);

    writeFileSync(join(repo, 'kept.txt'), readFileSync(join(repo, 'kept.txt'), 'utf8').replace('TWO', 'Two'));
    const after = await worktreeDiffCount(repo, 'main');
    assert.equal(after.added, 4);
    assert.notEqual(after.fingerprint, count.fingerprint);
  });

  it('is empty on a branch with no changes', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'ao-diff-test-'));
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
    assert.deepEqual(await worktreeDiff(repo, 'main'), { patch: '', files: [], tooLarge: false, fingerprint: '' });
  });
});
