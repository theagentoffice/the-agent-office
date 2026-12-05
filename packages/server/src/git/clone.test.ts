import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { DEFAULT_CONFIG } from '../config.js';
import { cloneRepo, cloneRoot, explainCloneFailure, lookUpRepo, parseRepoRef } from './clone.js';

describe('a repo named instead of a folder', () => {
  it('is read from owner/name, GitHub links and other git URLs', () => {
    const gh = (github: string) => ({ url: `https://github.com/${github}.git`, name: github.split('/')[1], github });
    assert.deepEqual(parseRepoRef('meltwater/report-pr-insight-app'), gh('meltwater/report-pr-insight-app'));
    assert.deepEqual(parseRepoRef(' https://github.com/meltwater/report-pr-insight-app '), gh('meltwater/report-pr-insight-app'));
    assert.deepEqual(parseRepoRef('https://github.com/meltwater/report-pr-insight-app.git'), gh('meltwater/report-pr-insight-app'));
    assert.deepEqual(parseRepoRef('https://github.com/meltwater/mi-web-app/tree/develop/apps'), gh('meltwater/mi-web-app'));
    assert.deepEqual(parseRepoRef('git@github.com:meltwater/mi-web-app.git'), {
      url: 'git@github.com:meltwater/mi-web-app.git',
      name: 'mi-web-app',
      github: 'meltwater/mi-web-app',
    });
    assert.deepEqual(parseRepoRef('https://gitlab.example.com/team/sub/tool.git'), {
      url: 'https://gitlab.example.com/team/sub/tool.git',
      name: 'tool',
      github: null,
    });
  });

  it('leaves paths, junk and anything that could escape the clone folder alone', () => {
    for (const notARef of ['~/Documents/rep/mi-web-app', '/Users/x/repo', './repo', '', 'just-a-name', 'a b/c', 'owner/..', 'owner/repo/extra/more x']) {
      assert.equal(parseRepoRef(notARef), null, notARef);
    }
  });

  it('clones into the folder set in Settings, else the first repo folder that exists', () => {
    const cfg = structuredClone(DEFAULT_CONFIG);
    const existing = mkdtempSync(join(tmpdir(), 'ao-roots-'));
    cfg.repos.roots = ['/nowhere/at/all', existing];
    assert.equal(cloneRoot(cfg), existing);
    cfg.repos.roots = ['/nowhere/at/all'];
    assert.equal(cloneRoot(cfg), '/nowhere/at/all');
    cfg.repos.known = [{ path: join(existing, 'mi-web-app'), baseBranch: 'develop' }];
    assert.equal(cloneRoot(cfg), existing, 'beside the repos already in use');
    cfg.repos.cloneInto = existing;
    assert.equal(cloneRoot(cfg), existing);
  });

  it('says where a clone would land and whether it is already there', () => {
    const cfg = structuredClone(DEFAULT_CONFIG);
    cfg.repos.cloneInto = mkdtempSync(join(tmpdir(), 'ao-clones-'));
    assert.deepEqual(lookUpRepo(cfg, '~/code/thing'), { kind: 'path' });
    assert.deepEqual(lookUpRepo(cfg, 'meltwater/report-pr-insight-app'), {
      kind: 'remote',
      name: 'meltwater/report-pr-insight-app',
      target: join(cfg.repos.cloneInto, 'report-pr-insight-app'),
      alreadyCloned: false,
    });
  });

  it('uses a repo already cloned there instead of cloning again', async () => {
    const cfg = structuredClone(DEFAULT_CONFIG);
    cfg.repos.cloneInto = mkdtempSync(join(tmpdir(), 'ao-clones-'));
    const target = join(cfg.repos.cloneInto, 'tool');
    mkdirSync(target);
    execFileSync('git', ['init', '-q', '-b', 'develop'], { cwd: target });
    process.env.AGENT_OFFICE_CONFIG = join(cfg.repos.cloneInto, 'config.json');
    writeFileSync(process.env.AGENT_OFFICE_CONFIG, '{}');
    try {
      const repo = await cloneRepo(cfg, 'acme/tool');
      assert.equal(repo.path, target);
      assert.equal(repo.name, 'tool');
    } finally {
      delete process.env.AGENT_OFFICE_CONFIG;
    }
  });

  it('refuses to clone over a folder that is not a repo', async () => {
    const cfg = structuredClone(DEFAULT_CONFIG);
    cfg.repos.cloneInto = mkdtempSync(join(tmpdir(), 'ao-clones-'));
    mkdirSync(join(cfg.repos.cloneInto, 'tool'));
    await assert.rejects(cloneRepo(cfg, 'acme/tool'), /already exists and is not a git repository/);
  });

  it('explains a failed clone in terms of what to do', () => {
    const ref = parseRepoRef('meltwater/secret')!;
    assert.match(explainCloneFailure(ref, 'GraphQL: Could not resolve to a Repository with the name'), /does not exist or you do not have access.*gh auth login/);
    assert.match(explainCloneFailure(ref, 'fatal: unable to access: Could not resolve host: github.com'), /Check your connection/);
  });
});
