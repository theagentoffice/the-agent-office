import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { describe, it } from 'node:test';
import { DEFAULT_CONFIG } from '../config.js';
import { currentBranch, findExistingWorktree, githubRepoIn, isBranchPushed, planWorktree, removeWorktree } from './worktree.js';

describe('planWorktree', () => {
  it('names the worktree and branch KEY-short-description', () => {
    const plan = planWorktree(
      { ...DEFAULT_CONFIG, worktrees: { ...DEFAULT_CONFIG.worktrees, root: '/w' } },
      { repoPath: '/r/my-app', key: 'RPT-1234', summary: 'Dashboard: open in new tab', baseBranch: 'main' },
    );
    assert.equal(plan.worktreePath, '/w/my-app/RPT-1234-dashboard-open-in-new-tab');
    assert.equal(plan.branch, 'RPT-1234-dashboard-open-in-new-tab');
  });
});

describe('findExistingWorktree', () => {
  /** A repo on main with one worktree on `feature`, made somewhere the office would never put it. */
  function repoWithWorktree() {
    const root = mkdtempSync(join(tmpdir(), 'ao-find-'));
    const repo = join(root, 'repo');
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    execFileSync('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']);
    const other = join(repo, '.claude', 'worktrees', 'feature');
    execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', '-b', 'feature', other]);
    return { repo, other };
  }

  it('matches a worktree by its path, wherever it lives', async () => {
    const { repo, other } = repoWithWorktree();
    const found = await findExistingWorktree(repo, { paths: [other] });
    assert.equal(found?.branch, 'feature');
    assert.equal(found?.locked, false);
  });

  it('matches a worktree by its branch', async () => {
    const { repo, other } = repoWithWorktree();
    const found = await findExistingWorktree(repo, { branches: ['nope', 'feature'] });
    assert.ok(found && found.path.endsWith(join('.claude', 'worktrees', 'feature')));
    assert.notEqual(found.path, repo);
    assert.equal((await findExistingWorktree(repo, { branches: ['feature'] }))?.path, (await findExistingWorktree(repo, { paths: [other] }))?.path);
  });

  it('never hands over the main checkout, by path or by branch', async () => {
    const { repo } = repoWithWorktree();
    assert.equal(await findExistingWorktree(repo, { paths: [repo], branches: ['main'] }), null);
  });

  it('says when the worktree is locked, with or without a reason', async () => {
    const { repo, other } = repoWithWorktree();
    execFileSync('git', ['-C', repo, 'worktree', 'lock', '--reason', 'claude session 123', other]);
    assert.equal((await findExistingWorktree(repo, { branches: ['feature'] }))?.locked, true);
  });
});

describe('currentBranch', () => {
  it('names the branch checked out, and null on a detached HEAD or outside git', async () => {
    const repo = join(mkdtempSync(join(tmpdir(), 'ao-branch-')), 'repo');
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    execFileSync('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']);
    execFileSync('git', ['-C', repo, 'switch', '-q', '-c', 'fix/new-pr']);
    assert.equal(await currentBranch(repo), 'fix/new-pr');
    execFileSync('git', ['-C', repo, 'switch', '-q', '--detach']);
    assert.equal(await currentBranch(repo), null);
    assert.equal(await currentBranch(join(repo, 'missing')), null);
  });
});

describe('githubRepoIn', () => {
  it('reads owner/repo from https, ssh and PR URLs alike', () => {
    assert.equal(githubRepoIn('https://github.com/Acme/web-app.git'), 'acme/web-app');
    assert.equal(githubRepoIn('git@github.com:acme/web-app.git'), 'acme/web-app');
    assert.equal(githubRepoIn('https://github.com/acme/web-app/pull/24746'), 'acme/web-app');
    assert.equal(githubRepoIn('/tmp/origin.git'), null);
  });
});

describe('removeWorktree', () => {
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8' });

  /** A clone of a bare origin with a package-lock.json on main, and a worktree on `feature` off origin/main. */
  function clonedWithWorktree() {
    const root = mkdtempSync(join(tmpdir(), 'ao-remove-'));
    const origin = join(root, 'origin.git');
    const repo = join(root, 'repo');
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
    execFileSync('git', ['clone', '-q', origin, repo]);
    writeFileSync(join(repo, 'package-lock.json'), '{}\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'init');
    git(repo, 'push', '-q', 'origin', 'HEAD:main');
    const worktree = join(root, 'feature');
    git(repo, 'worktree', 'add', '-q', '-b', 'feature', worktree, 'origin/main');
    return { origin, repo, worktree, plan: { repoPath: repo, worktreePath: worktree, branch: 'feature', baseBranch: 'main' } };
  }

  /** Commits on `feature`, squashes them onto main on origin, and prunes origin/feature as GitHub does. */
  function squashMerge(repo: string, worktree: string) {
    writeFileSync(join(worktree, 'a.txt'), 'a\n');
    git(worktree, 'add', 'a.txt');
    git(worktree, 'commit', '-q', '-m', 'work');
    git(worktree, 'push', '-q', 'origin', 'feature');
    git(repo, 'checkout', '-q', '-b', 'squash', 'origin/main');
    git(repo, 'merge', '-q', '--squash', 'feature');
    git(repo, 'commit', '-q', '-m', 'squash');
    git(repo, 'push', '-q', 'origin', 'squash:main', ':feature');
    git(repo, 'fetch', '-q', '--prune', 'origin');
  }

  /** Puts a `gh` first on PATH that prints `state`, or fails when it is null. Returns the undo. */
  function fakeGh(state: string | null): () => void {
    const bin = mkdtempSync(join(tmpdir(), 'ao-gh-'));
    writeFileSync(join(bin, 'gh'), state ? `#!/bin/sh\necho ${state}\n` : '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const before = process.env.PATH;
    process.env.PATH = `${bin}${delimiter}${before}`;
    return () => {
      process.env.PATH = before;
    };
  }

  it('removes a branch with no commits of its own, which was never pushed', async () => {
    const { repo, worktree, plan } = clonedWithWorktree();
    assert.equal(await isBranchPushed(worktree, 'feature', plan), true);
    await removeWorktree(plan);
    assert.equal(existsSync(worktree), false);
    assert.doesNotMatch(git(repo, 'worktree', 'list'), /feature/);
  });

  it('removes a squash-merged branch whose remote ref was pruned, once gh says its PR is merged', async () => {
    const { repo, worktree, plan } = clonedWithWorktree();
    squashMerge(repo, worktree);
    // Its commit is now on no remote ref, so only the PR can vouch for it.
    await assert.rejects(() => removeWorktree(plan), /not on origin yet/);
    const restore = fakeGh('MERGED');
    try {
      await assert.rejects(() => removeWorktree(plan), /not on origin yet/);
      await removeWorktree({ ...plan, prUrl: 'https://github.com/acme/web/pull/1' });
    } finally {
      restore();
    }
    assert.equal(existsSync(worktree), false);
  });

  it('keeps a squashed branch when its PR is still open, or gh fails', async () => {
    const { repo, worktree, plan } = clonedWithWorktree();
    squashMerge(repo, worktree);
    for (const state of ['OPEN', null]) {
      const restore = fakeGh(state);
      try {
        await assert.rejects(() => removeWorktree({ ...plan, prUrl: 'https://github.com/acme/web/pull/1' }), /not on origin yet/);
      } finally {
        restore();
      }
    }
    assert.equal(existsSync(worktree), true);
  });

  it('removes a merged branch whose commits are still on a remote ref', async () => {
    const { repo, worktree, plan } = clonedWithWorktree();
    writeFileSync(join(worktree, 'a.txt'), 'a\n');
    git(worktree, 'add', 'a.txt');
    git(worktree, 'commit', '-q', '-m', 'work');
    git(worktree, 'push', '-q', 'origin', 'feature:main');
    git(repo, 'fetch', '-q', 'origin');
    await removeWorktree(plan);
    assert.equal(existsSync(worktree), false);
  });

  it('removes a worktree whose only change is its lockfile', async () => {
    const { worktree, plan } = clonedWithWorktree();
    writeFileSync(join(worktree, 'package-lock.json'), '{"v":2}\n');
    await removeWorktree(plan);
    assert.equal(existsSync(worktree), false);
  });

  it('keeps a worktree with uncommitted work, and names the files', async () => {
    const { worktree, plan } = clonedWithWorktree();
    writeFileSync(join(worktree, 'package-lock.json'), '{"v":2}\n');
    writeFileSync(join(worktree, 'notes.md'), 'half done\n');
    await assert.rejects(() => removeWorktree(plan), /uncommitted changes to notes\.md\.$/);
    assert.equal(existsSync(worktree), true);
  });

  it('keeps a branch with commits nowhere else', async () => {
    const { worktree, plan } = clonedWithWorktree();
    writeFileSync(join(worktree, 'a.txt'), 'a\n');
    git(worktree, 'add', 'a.txt');
    git(worktree, 'commit', '-q', '-m', 'work');
    await assert.rejects(() => removeWorktree(plan), /not on origin yet/);
    assert.equal(existsSync(worktree), true);
  });
});
