import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { AgentDiff, AgentDiffCount } from '../protocol.js';

// The config is in the state folder, so the tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-diff-route-'));
process.env.HOME = home;
process.env.AGENT_OFFICE_HOME = join(home, '.agent-office');
delete process.env.AGENT_OFFICE_CONFIG;
mkdirSync(process.env.AGENT_OFFICE_HOME, { recursive: true });
writeFileSync(join(process.env.AGENT_OFFICE_HOME, 'config.json'), '{}');
const { EventBus } = await import('../bus.js');
const { DEFAULT_CONFIG } = await import('../config.js');
const { openDb, Repositories } = await import('../db/index.js');
const { buildServer } = await import('./server.js');
const { SESSION_HEADER } = await import('../session.js');
const { forgetRepoCache } = await import('../git/repos.js');

after(() => {
  rmSync(home, { recursive: true, force: true });
  forgetRepoCache();
});

/** A worktree on `work`, off main, with one edited file and one untracked one. */
function worktree(): string {
  const repo = mkdtempSync(join(home, 'repo-'));
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args]);
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  writeFileSync(join(repo, 'a.txt'), 'one\n');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  git('checkout', '-q', '-b', 'work');
  writeFileSync(join(repo, 'a.txt'), 'two\n');
  writeFileSync(join(repo, 'b.txt'), 'new\n');
  return repo;
}

async function office() {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.port = 0;
  cfg.repos = { ...cfg.repos, default: null, byProject: {}, known: [], roots: [] };
  forgetRepoCache();
  const db = openDb(':memory:');
  const hire = (id: string, worktreePath: string, branch: string) =>
    db.prepare(
      `INSERT INTO agents (id, ticket_key, name, desk_index, status, repo_path, worktree_path, branch, base_branch, created_at)
       VALUES (?, ?, ?, 0, 'idle', '', ?, ?, 'main', '2026-11-05T00:00:00.000Z')`,
    ).run(id, id, id, worktreePath, branch);
  const token = 'test-token';
  const app = await buildServer({
    cfg,
    repos: new Repositories(db),
    bus: new EventBus(),
    game: {} as never,
    agents: { modelMenu: { models: [], efforts: [] } } as never,
    pollers: [],
    factory: {} as never,
    factoryPoller: {} as never,
    token,
    health: () => ({}) as never,
  });
  const get = (url: string) => app.inject({ method: 'GET', url, headers: { [SESSION_HEADER]: token } });
  return { app, hire, get };
}

describe("a worker's diff over HTTP", () => {
  it('has the changes in its worktree, untracked files too, and one file on request', async () => {
    const { app, hire, get } = await office();
    hire('ada', worktree(), 'work');

    const res = await get('/api/agents/ada/diff');
    assert.equal(res.statusCode, 200, res.body);
    const diff = res.json() as AgentDiff;
    assert.deepEqual(diff.files.map((f) => [f.path, f.status]), [['a.txt', 'modified'], ['b.txt', 'added']]);
    assert.match(diff.patch, /\+two/);
    assert.match(diff.patch, /\+new/);

    const one = (await get('/api/agents/ada/diff?file=b.txt')).json() as AgentDiff;
    assert.deepEqual(one.files.map((f) => f.path), ['b.txt']);
    assert.doesNotMatch(one.patch, /two/);

    const { fingerprint, ...count } = (await get('/api/agents/ada/diff/count')).json() as AgentDiffCount;
    assert.deepEqual(count, { files: 2, added: 2, removed: 1 });
    assert.equal(fingerprint, diff.fingerprint);
    await app.close();
  });

  it('is empty for a worker with no branch, and missing for one it does not know', async () => {
    const { app, hire, get } = await office();
    hire('pam', worktree(), '');

    assert.deepEqual((await get('/api/agents/pam/diff')).json(), { patch: '', files: [], tooLarge: false, fingerprint: '' });
    assert.deepEqual((await get('/api/agents/pam/diff/count')).json(), { files: 0, added: 0, removed: 0, fingerprint: '' });
    assert.equal((await get('/api/agents/nobody/diff')).statusCode, 404);
    assert.equal((await get('/api/agents/nobody/diff/count')).statusCode, 404);
    await app.close();
  });
});
