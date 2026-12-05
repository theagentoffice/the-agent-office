import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { DEFAULT_CONFIG } from '../config.js';
import { forgetRepoCache, listRepos } from './repos.js';

describe('listRepos', () => {
  const made: string[] = [];
  afterEach(() => {
    for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
    forgetRepoCache();
  });

  function repo(path: string): void {
    mkdirSync(path, { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: path });
  }

  it('finds repos one and two levels under a folder, and a folder that is a repo itself', async () => {
    const root = mkdtempSync(join(tmpdir(), 'repos-'));
    made.push(root);
    repo(join(root, 'code', 'app'));
    repo(join(root, 'code', 'org', 'lib'));
    repo(join(root, 'altindex.com'));

    const cfg = structuredClone(DEFAULT_CONFIG);
    cfg.repos = { ...cfg.repos, default: null, byProject: {}, known: [], roots: [join(root, 'code'), join(root, 'altindex.com')] };
    forgetRepoCache();
    const names = (await listRepos(cfg, { refresh: true })).map((r) => r.name).sort();
    assert.deepEqual(names, ['altindex.com', 'app', 'lib']);
  });

  it('leaves out repos removed in Settings, wherever they were found', async () => {
    const root = mkdtempSync(join(tmpdir(), 'repos-'));
    made.push(root);
    repo(join(root, 'code', 'app'));
    repo(join(root, 'code', 'old'));
    repo(join(root, 'typed'));

    const cfg = structuredClone(DEFAULT_CONFIG);
    cfg.repos = {
      ...cfg.repos, default: null, byProject: {}, roots: [join(root, 'code')],
      known: [{ path: join(root, 'typed'), baseBranch: 'main' }],
      hidden: [join(root, 'code', 'old'), join(root, 'typed')],
    };
    const names = (await listRepos(cfg, { refresh: true })).map((r) => r.name);
    assert.deepEqual(names, ['app']);
  });
});

