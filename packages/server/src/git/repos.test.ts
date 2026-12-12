import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { DEFAULT_CONFIG } from '../config.js';
import { forgetRepoCache, foundRepos, listRepos } from './repos.js';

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

describe('foundRepos', () => {
  const made: string[] = [];
  const realHome = process.env.HOME;
  afterEach(() => {
    process.env.HOME = realHome;
    for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function repo(path: string): void {
    mkdirSync(path, { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: path });
  }

  /** A home folder of its own, which homedir() reads from HOME. */
  function home(): string {
    const dir = mkdtempSync(join(tmpdir(), 'found-'));
    made.push(dir);
    process.env.HOME = dir;
    return dir;
  }

  it('lists each repo under the home folder, nested ones too, by name with a ~ label', () => {
    const dir = home();
    repo(join(dir, 'site'));
    repo(join(dir, 'work', 'api'));
    repo(join(dir, 'git', 'github.com', 'acme', 'tool'));
    // Inside a repo is not looked in.
    repo(join(dir, 'site', 'vendor', 'inner'));

    assert.deepEqual(foundRepos([]), [
      { name: 'api', path: join(dir, 'work', 'api'), label: '~/work/api' },
      { name: 'site', path: join(dir, 'site'), label: '~/site' },
      { name: 'tool', path: join(dir, 'git', 'github.com', 'acme', 'tool'), label: '~/git/github.com/acme/tool' },
    ]);
  });

  it('skips hidden and system folders, repos too deep, and repos already added', () => {
    const dir = home();
    repo(join(dir, '.config', 'dotfiles'));
    repo(join(dir, 'work', '.cache', 'thing'));
    repo(join(dir, 'Library', 'app'));
    repo(join(dir, 'Documents', 'notes'));
    repo(join(dir, 'a', 'b', 'c', 'd', 'deep'));
    repo(join(dir, 'work', 'api'));
    repo(join(dir, 'work', 'web'));

    assert.deepEqual(foundRepos([join(dir, 'work', 'api')]).map((r) => r.name), ['web']);
  });

  it('looks in a picked folder, and takes a picked repo as itself', () => {
    const dir = home();
    repo(join(dir, 'Documents', 'clients', 'one'));
    repo(join(dir, 'Documents', 'clients', 'two'));

    assert.deepEqual(foundRepos([], join(dir, 'Documents')).map((r) => r.label), ['~/Documents/clients/one', '~/Documents/clients/two']);
    assert.deepEqual(foundRepos([], join(dir, 'Documents', 'clients', 'one')).map((r) => r.name), ['one']);
  });

  it('says so when the folder is not there', () => {
    const dir = home();
    assert.throws(() => foundRepos([], join(dir, 'nowhere')), /is not a folder on this Mac/);
  });
});

