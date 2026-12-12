import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, describe, it } from 'node:test';
import type { SkillImportResult, SkillImportScan } from '../protocol.js';

// The library and the tools' skill folders are in the home folder, so the tests get their own.
const home = realpathSync(mkdtempSync(join(tmpdir(), 'agent-office-skill-import-')));
process.env.HOME = home;
process.env.AGENT_OFFICE_HOME = join(home, '.agent-office');
delete process.env.AGENT_OFFICE_CONFIG;
mkdirSync(process.env.AGENT_OFFICE_HOME, { recursive: true });
writeFileSync(join(process.env.AGENT_OFFICE_HOME, 'config.json'), '{}');
const { EventBus } = await import('../bus.js');
const { DEFAULT_CONFIG } = await import('../config.js');
const { openDb, Repositories } = await import('../db/index.js');
const { buildServer } = await import('../http/server.js');
const { SESSION_HEADER } = await import('../session.js');
const { forgetRepoCache } = await import('../git/repos.js');
const { findSkills, parseSkillSource } = await import('./import.js');
const { createSkill } = await import('./library.js');
const { linkForAllTools } = await import('./sync.js');

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' });

/** Writes a skill folder holding a SKILL.md. */
function writeSkill(dir: string, name: string, description = `Does ${name}.`): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\nSteps for ${name}.\n`);
}

// Outside the repo: what its links point at, which must never be read.
const outside = join(home, 'outside');
mkdirSync(outside, { recursive: true });
writeFileSync(join(outside, 'secret.txt'), 'secret');
writeSkill(join(outside, 'sneaky'), 'sneaky');

// A repo of skills, as one would be on GitHub.
const source = join(home, 'skills-repo');
writeSkill(join(source, 'skills', 'create-pr'), 'create-pr');
mkdirSync(join(source, 'skills', 'create-pr', 'scripts'), { recursive: true });
writeFileSync(join(source, 'skills', 'create-pr', 'scripts', 'open.sh'), 'gh pr create\n');
symlinkSync(join(outside, 'secret.txt'), join(source, 'skills', 'create-pr', 'secret.txt'));
writeSkill(join(source, 'plugins', 'tickets', 'skills', 'draft-ticket'), 'draft-ticket');
writeSkill(join(source, 'skills', 'Bad_Name'), 'Bad_Name');
writeSkill(join(source, 'node_modules', 'left-out'), 'left-out');
symlinkSync(join(outside, 'sneaky'), join(source, 'skills', 'sneaky'));
symlinkSync(outside, join(source, 'escape'));
mkdirSync(join(source, 'docs'), { recursive: true });
writeFileSync(join(source, 'docs', 'README.md'), 'No skills here.\n');
git(source, 'init', '-q', '-b', 'main');
git(source, 'add', '-A');
git(source, '-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '-q', '-m', 'skills');

// The link people paste, which git fetches from the local repo instead.
const LINK = 'https://git.example.test/acme/skills.git';
process.env.GIT_CONFIG_COUNT = '1';
process.env.GIT_CONFIG_KEY_0 = `url.file://${source}.insteadOf`;
process.env.GIT_CONFIG_VALUE_0 = LINK;

// A repo the office knows, to import into.
const app = join(home, 'app');
mkdirSync(app, { recursive: true });
git(app, 'init', '-q', '-b', 'main');

after(() => {
  rmSync(home, { recursive: true, force: true });
  forgetRepoCache();
});
afterEach(() => {
  for (const dir of ['.claude', '.agents', '.cursor', '.copilot', '.agent-office/skills', '.agent-office/skills-state.json']) {
    rmSync(join(home, dir), { recursive: true, force: true });
  }
});

async function office() {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.port = 0;
  cfg.repos = { ...cfg.repos, default: null, byProject: {}, known: [{ path: app, baseBranch: 'main' }], roots: [] };
  forgetRepoCache();
  const token = 'test-token';
  const server = await buildServer({
    cfg,
    repos: new Repositories(openDb(':memory:')),
    bus: new EventBus(),
    game: {} as never,
    agents: { modelMenu: { models: [], efforts: [] } } as never,
    pollers: [],
    factory: {} as never,
    factoryPoller: {} as never,
    token,
    health: () => ({}) as never,
  });
  const post = (url: string, body: unknown) =>
    server.inject({ method: 'POST', url, headers: { [SESSION_HEADER]: token, 'content-type': 'application/json' }, payload: JSON.stringify(body) });
  return { server, post };
}

describe('reading a skills link', () => {
  it('reads a repo, its folder links and its file links', () => {
    assert.deepEqual(parseSkillSource('anthropics/skills'), {
      ref: { url: 'https://github.com/anthropics/skills.git', name: 'skills', github: 'anthropics/skills' },
      branch: null,
      folder: '',
    });
    const folder = parseSkillSource('https://github.com/anthropics/skills/tree/main/skills/pdf');
    assert.equal(folder?.ref.github, 'anthropics/skills');
    assert.equal(folder?.branch, 'main');
    assert.equal(folder?.folder, 'skills/pdf');
    assert.equal(parseSkillSource('github.com/anthropics/skills/blob/v2/skills/pdf/SKILL.md')?.folder, 'skills/pdf');
    assert.equal(parseSkillSource('https://github.com/anthropics/skills/tree/main/my%20skills')?.folder, 'my skills');
    assert.equal(parseSkillSource(LINK)?.ref.github, null);
  });

  it('turns away what is not a repo link, or climbs out of the repo', () => {
    for (const bad of ['', 'not a link', '/Users/me/skills', 'https://github.com/a/b/tree/main/../../etc', 'https://github.com/a/b/tree/main/%E0%A4%A']) {
      assert.equal(parseSkillSource(bad), null, bad);
    }
  });
});

describe('finding skills in a repo', () => {
  const ref = (folder = '') => ({ ...parseSkillSource(LINK)!, folder });

  it('finds nested skills, leaving out node_modules and links', () => {
    const found = findSkills(source, ref());
    assert.deepEqual(found.map((s) => [s.id, s.path]), [
      ['draft-ticket', 'plugins/tickets/skills/draft-ticket'],
      ['Bad_Name', 'skills/Bad_Name'],
      ['create-pr', 'skills/create-pr'],
    ]);
    assert.equal(found.find((s) => s.id === 'create-pr')?.description, 'Does create-pr.');
    assert.match(found.find((s) => s.id === 'Bad_Name')?.problem ?? '', /can't be a skill name/);
  });

  it('looks only in the folder a link points at', () => {
    assert.deepEqual(findSkills(source, ref('plugins')).map((s) => s.id), ['draft-ticket']);
    assert.deepEqual(findSkills(source, ref('skills/create-pr')).map((s) => s.id), ['create-pr']);
    assert.deepEqual(findSkills(source, ref('docs')), []);
  });

  it('refuses a folder that is missing, or a link out of the repo', () => {
    assert.throws(() => findSkills(source, ref('nowhere')), /has no folder called nowhere/);
    assert.throws(() => findSkills(source, ref('escape')), /has no folder called escape/);
  });

  it('says which names the library already has, and which a tool has of its own', () => {
    createSkill('create-pr', 'create-pr', 'Mine', 'global', null);
    writeSkill(join(home, '.claude', 'skills', 'draft-ticket'), 'draft-ticket');
    const found = findSkills(source, ref());
    assert.deepEqual(found.find((s) => s.id === 'create-pr'), { id: 'create-pr', description: 'Does create-pr.', path: 'skills/create-pr', exists: true, problem: null });
    const ticket = found.find((s) => s.id === 'draft-ticket')!;
    assert.equal(ticket.exists, false);
    assert.match(ticket.problem ?? '', /Claude Code already has its own skill called draft-ticket/);
    // In a repo, the general create-pr is no clash to replace, and draft-ticket is free.
    const inApp = findSkills(source, ref(), { name: 'app', path: app });
    assert.equal(inApp.find((s) => s.id === 'draft-ticket')?.problem, null);
  });
});

describe('importing skills over HTTP', () => {
  it('lists the skills at a link, then copies the picked ones into General skills and links them', async () => {
    const { server, post } = await office();
    const scan = await post('/api/skills/import/scan', { url: LINK, scope: 'global' });
    assert.equal(scan.statusCode, 200, scan.body);
    const found = scan.json() as SkillImportScan;
    assert.equal(found.source, LINK);
    assert.deepEqual(found.skills.map((s) => s.id), ['draft-ticket', 'Bad_Name', 'create-pr']);

    const res = await post('/api/skills/import', { url: LINK, scope: 'global', skills: ['create-pr', 'draft-ticket'] });
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(res.json() as SkillImportResult, { added: ['create-pr', 'draft-ticket'], replaced: [] });

    const copied = join(home, '.agent-office', 'skills', 'global', 'create-pr');
    assert.equal(readFileSync(join(copied, 'scripts', 'open.sh'), 'utf8'), 'gh pr create\n');
    assert.ok(!existsSync(join(copied, 'secret.txt')), 'a link out of the repo is not copied');
    assert.ok(!existsSync(join(copied, '.git')));
    assert.equal(readlinkSync(join(home, '.claude', 'skills', 'create-pr')), copied);
    await server.close();
  });

  it('replaces a library skill of the same name, keeping its links', async () => {
    const mine = createSkill('create-pr', 'create-pr', 'Mine', 'global', null);
    linkForAllTools(mine);
    const { server, post } = await office();
    const res = await post('/api/skills/import', { url: LINK, scope: 'global', skills: ['create-pr'] });
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(res.json(), { added: [], replaced: ['create-pr'] });
    assert.match(readFileSync(join(mine.path, 'SKILL.md'), 'utf8'), /Does create-pr/);
    assert.equal(readlinkSync(join(home, '.claude', 'skills', 'create-pr')), mine.path);
    await server.close();
  });

  it("imports into a repo's skills, linked into its checkout", async () => {
    const { server, post } = await office();
    const scan = await post('/api/skills/import/scan', { url: LINK, scope: 'repo', repo: 'app' });
    assert.equal(scan.statusCode, 200, scan.body);
    const res = await post('/api/skills/import', { url: LINK, scope: 'repo', repo: 'app', skills: ['draft-ticket'] });
    assert.equal(res.statusCode, 200, res.body);
    const copied = join(home, '.agent-office', 'skills', 'repos', 'app', 'draft-ticket');
    assert.ok(existsSync(join(copied, 'SKILL.md')));
    assert.equal(readlinkSync(join(app, '.claude', 'skills', 'draft-ticket')), copied);
    assert.ok(!existsSync(join(home, '.claude', 'skills', 'draft-ticket')), 'not a general skill');
    await server.close();
  });

  it('copies nothing when one picked skill can not be imported', async () => {
    const { server, post } = await office();
    for (const skills of [['create-pr', 'Bad_Name'], ['create-pr', 'left-out'], ['sneaky']]) {
      const res = await post('/api/skills/import', { url: LINK, scope: 'global', skills });
      assert.equal(res.statusCode, 400, res.body);
    }
    assert.ok(!existsSync(join(home, '.agent-office', 'skills', 'global', 'create-pr')));
    await server.close();
  });

  it('turns away bad input', async () => {
    const { server, post } = await office();
    const cases: Array<[string, unknown, RegExp]> = [
      ['/api/skills/import/scan', {}, /url is required/],
      ['/api/skills/import/scan', { url: LINK }, /scope must be global or repo/],
      ['/api/skills/import/scan', { url: LINK, scope: 'repo' }, /repo is required/],
      ['/api/skills/import/scan', { url: LINK, scope: 'repo', repo: 'nope' }, /Add nope to the office/],
      ['/api/skills/import/scan', { url: 'not a link', scope: 'global' }, /is not a repo link/],
      ['/api/skills/import/scan', { url: 'https://git.example.test/acme/missing.git', scope: 'global' }, /Could not/],
      ['/api/skills/import', { url: LINK, scope: 'global' }, /skills must list/],
      ['/api/skills/import', { url: LINK, scope: 'global', skills: [] }, /skills must list/],
      ['/api/skills/import', { url: LINK, scope: 'global', skills: [3] }, /skills must list/],
      ['/api/skills/import', { url: LINK, scope: 'global', skills: ['nope'] }, /no skill called nope/],
    ];
    for (const [url, body, error] of cases) {
      const res = await post(url, body);
      assert.equal(res.statusCode, 400, `${url} ${JSON.stringify(body)}: ${res.body}`);
      assert.match((res.json() as { error: string }).error, error);
    }
    await server.close();
  });
});
