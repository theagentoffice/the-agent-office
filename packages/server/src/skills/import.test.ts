import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, statSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, describe, it } from 'node:test';
import type { SkillImportResult, SkillImportScan } from '../protocol.js';

// The library and the tools' skill folders are in the home folder, so the tests get their own.
const home = realpathSync(mkdtempSync(join(tmpdir(), 'agent-office-skill-import-')));
process.env.HOME = home;
process.env.AGENT_OFFICE_HOME = join(home, '.agent-office');
delete process.env.AGENT_OFFICE_CONFIG;
// Only the git settings below: CI machines set Git LFS up for every user, which the stand-in for it can't speak to.
process.env.GIT_CONFIG_NOSYSTEM = '1';
mkdirSync(process.env.AGENT_OFFICE_HOME, { recursive: true });
writeFileSync(join(process.env.AGENT_OFFICE_HOME, 'config.json'), '{}');
const { EventBus } = await import('../bus.js');
const { DEFAULT_CONFIG } = await import('../config.js');
const { openDb, Repositories } = await import('../db/index.js');
const { buildServer } = await import('../http/server.js');
const { SESSION_HEADER } = await import('../session.js');
const { forgetRepoCache } = await import('../git/repos.js');
const { IMPORT_LIMITS, findSkills, installSkills, parseSkillSource, runCapped } = await import('./import.js');
const { createSkill } = await import('./library.js');
const { linkForAllTools } = await import('./sync.js');

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' });
const commit = (cwd: string) => git(cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '-q', '--allow-empty', '-m', 'skills');

/** Writes a skill folder holding a SKILL.md. */
function writeSkill(dir: string, name: string, frontmatter = `name: ${name}\ndescription: Does ${name}.`): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), `---\n${frontmatter}\n---\nSteps for ${name}.\n`);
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
writeSkill(join(source, 'skills', 'no-description'), 'no-description', 'name: no-description');
writeSkill(join(source, 'skills', 'no-name'), 'no-name', 'description: Has no name.');
writeSkill(join(source, 'skills', 'odd-name'), 'odd-name', 'name: true\ndescription: Its name is not words.');
writeSkill(join(source, 'skills', 'odd-description'), 'odd-description', 'name: odd-description\ndescription: false');
writeSkill(join(source, 'dupes', 'one', 'review'), 'review');
writeSkill(join(source, 'dupes', 'two', 'review'), 'review');
writeSkill(join(source, 'plugins', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'deep-skill'), 'deep-skill');
writeSkill(join(source, 'node_modules', 'left-out'), 'left-out');
symlinkSync(join(outside, 'sneaky'), join(source, 'skills', 'sneaky'));
symlinkSync(outside, join(source, 'escape'));
// A Git LFS file, with an .lfsconfig sending LFS somewhere of the repo's choosing.
writeFileSync(join(source, '.gitattributes'), '*.bin filter=lfs diff=lfs merge=lfs -text\n');
writeFileSync(join(source, '.lfsconfig'), '[lfs]\n\turl = http://127.0.0.1:9/internal\n');
writeFileSync(join(source, 'skills', 'create-pr', 'model.bin'), 'version https://git-lfs.github.com/spec/v1\noid sha256:0000\nsize 1\n');
mkdirSync(join(source, 'docs'), { recursive: true });
writeFileSync(join(source, 'docs', 'README.md'), 'No skills here.\n');
git(source, 'init', '-q', '-b', 'main');
git(source, 'add', '-A');
commit(source);
// A branch whose name has a slash, holding one more skill.
git(source, 'checkout', '-q', '-b', 'feature/docs');
writeSkill(join(source, 'extra', 'release-notes'), 'release-notes');
git(source, 'add', '-A');
commit(source);
git(source, 'checkout', '-q', 'main');

// The GitHub link people paste, which git fetches from the local repo instead.
// gh is left off PATH, so nothing asks GitHub.
const LINK = 'https://github.com/agent-office-test/skills-fixture';
// Git LFS is a stand-in that notes whether it was told to fetch nothing, as
// the real one would then fetch nothing, and passes the file through.
const lfsLog = join(home, 'lfs.log');
const gitConfig: Array<[string, string]> = [
  [`url.file://${source}.insteadOf`, `${LINK}.git`],
  ['filter.lfs.smudge', 'git-lfs smudge -- %f'],
  ['filter.lfs.required', 'true'],
];
process.env.GIT_CONFIG_COUNT = String(gitConfig.length);
gitConfig.forEach(([key, value], i) => {
  process.env[`GIT_CONFIG_KEY_${i}`] = key;
  process.env[`GIT_CONFIG_VALUE_${i}`] = value;
});
const bin = join(home, 'bin');
mkdirSync(bin);
symlinkSync(execFileSync('which', ['git'], { encoding: 'utf8' }).trim(), join(bin, 'git'));
writeFileSync(join(bin, 'git-lfs'), `#!/bin/sh\necho "skip=$GIT_LFS_SKIP_SMUDGE" >> '${lfsLog}'\nexec /bin/cat\n`, { mode: 0o755 });
process.env.PATH = bin;

// Repos the office knows to import into: two with the same folder name, and one of its own.
const acmeApp = join(home, 'acme', 'app');
const customerApp = join(home, 'customer', 'app');
const web = join(home, 'solo', 'web');
for (const app of [acmeApp, customerApp, web]) {
  mkdirSync(app, { recursive: true });
  git(app, 'init', '-q', '-b', 'main');
}

after(() => {
  rmSync(home, { recursive: true, force: true });
  forgetRepoCache();
});
afterEach(() => {
  for (const dir of ['.claude', '.agents', '.cursor', '.copilot', '.agent-office/skills', '.agent-office/skills-state.json']) {
    rmSync(join(home, dir), { recursive: true, force: true });
  }
  for (const app of [acmeApp, customerApp, web]) {
    for (const dir of ['.claude', '.agents', '.cursor', '.github']) rmSync(join(app, dir), { recursive: true, force: true });
  }
});

async function office() {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.port = 0;
  cfg.repos = { ...cfg.repos, default: null, byProject: {}, known: [acmeApp, customerApp, web].map((path) => ({ path, baseBranch: 'main' })), roots: [] };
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
  it('reads a GitHub repo, and a link to a folder in one', () => {
    assert.deepEqual(parseSkillSource('anthropics/skills'), {
      ref: { url: 'https://github.com/anthropics/skills.git', name: 'skills', github: 'anthropics/skills' },
      tree: [],
    });
    assert.deepEqual(parseSkillSource('https://github.com/anthropics/skills/tree/main/skills/pdf')?.tree, ['main', 'skills', 'pdf']);
    assert.deepEqual(parseSkillSource('github.com/anthropics/skills/tree/main/my%20skills')?.tree, ['main', 'my skills']);
    assert.equal(parseSkillSource('git@github.com:anthropics/skills.git')?.ref.github, 'anthropics/skills');
  });

  it('turns away what is not a GitHub repo, or climbs out of the repo', () => {
    for (const bad of [
      '',
      'not a link',
      '/Users/me/skills',
      'https://gitlab.com/acme/skills',
      'https://127.0.0.1:8443/internal/skills.git',
      'user@internal-host:team/skills.git',
      'https://github.com/a/b/tree/main/../../etc',
      'https://github.com/a/b/tree/main/%E0%A4%A',
    ]) {
      assert.equal(parseSkillSource(bad), null, bad);
    }
  });
});

describe('finding skills in a repo', () => {
  const ref = parseSkillSource(LINK)!.ref;

  it('finds nested skills, leaving out node_modules and links', () => {
    const found = findSkills(source, '', ref);
    assert.deepEqual(found.map((s) => [s.id, s.path]), [
      ['review', 'dupes/one/review'],
      ['review', 'dupes/two/review'],
      ['deep-skill', 'plugins/a/b/c/d/e/f/g/deep-skill'],
      ['draft-ticket', 'plugins/tickets/skills/draft-ticket'],
      ['Bad_Name', 'skills/Bad_Name'],
      ['create-pr', 'skills/create-pr'],
      ['no-description', 'skills/no-description'],
      ['no-name', 'skills/no-name'],
      ['odd-description', 'skills/odd-description'],
      ['odd-name', 'skills/odd-name'],
    ]);
    assert.equal(found.find((s) => s.id === 'deep-skill')?.problem, null, 'however deep it is');
    assert.equal(found.find((s) => s.id === 'create-pr')?.description, 'Does create-pr.');
    assert.match(found.find((s) => s.id === 'Bad_Name')?.problem ?? '', /can't be a skill name/);
  });

  it('turns away a SKILL.md with no name or no description, or ones that are not words', () => {
    const found = findSkills(source, '', ref);
    assert.match(found.find((s) => s.id === 'no-description')?.problem ?? '', /gives no description/);
    assert.match(found.find((s) => s.id === 'no-name')?.problem ?? '', /gives no name/);
    assert.match(found.find((s) => s.id === 'odd-name')?.problem ?? '', /gives no name/);
    const oddDescription = found.find((s) => s.id === 'odd-description');
    assert.match(oddDescription?.problem ?? '', /gives no description/);
    assert.equal(oddDescription?.description, '');
    assert.equal(found.find((s) => s.id === 'create-pr')?.problem, null);
  });

  it('turns away every skill that shares its name with another at the link', () => {
    const reviews = findSkills(source, '', ref).filter((s) => s.id === 'review');
    assert.equal(reviews.length, 2);
    for (const review of reviews) assert.match(review.problem ?? '', /also called review/);
  });

  it('looks only in the folder a link points at', () => {
    assert.deepEqual(findSkills(source, 'plugins', ref).map((s) => s.id), ['deep-skill', 'draft-ticket']);
    assert.deepEqual(findSkills(source, 'skills/create-pr', ref).map((s) => s.id), ['create-pr']);
    assert.deepEqual(findSkills(source, 'docs', ref), []);
  });

  it('refuses a folder that is missing, or a link out of the repo', () => {
    assert.throws(() => findSkills(source, 'nowhere', ref), /has no folder called nowhere/);
    assert.throws(() => findSkills(source, 'escape', ref), /has no folder called escape/);
  });

  it('says which names the library already has, and which a tool has of its own', () => {
    createSkill('create-pr', 'create-pr', 'Mine', 'global', null);
    writeSkill(join(home, '.claude', 'skills', 'draft-ticket'), 'draft-ticket');
    const found = findSkills(source, '', ref);
    assert.deepEqual(found.find((s) => s.id === 'create-pr'), { id: 'create-pr', description: 'Does create-pr.', path: 'skills/create-pr', exists: true, problem: null });
    const ticket = found.find((s) => s.id === 'draft-ticket')!;
    assert.equal(ticket.exists, false);
    assert.match(ticket.problem ?? '', /Claude Code already has its own skill called draft-ticket/);
    // In a repo, draft-ticket is free.
    const inApp = findSkills(source, '', ref, { name: 'app', path: acmeApp });
    assert.equal(inApp.find((s) => s.id === 'draft-ticket')?.problem, null);
  });
});

describe('copying skills into the library', () => {
  const ref = parseSkillSource(LINK)!.ref;

  it('leaves the library as it was when one skill fails to copy', () => {
    const mine = createSkill('create-pr', 'create-pr', 'Mine', 'global', null);
    const before = readFileSync(join(mine.path, 'SKILL.md'), 'utf8');
    // A repo whose second skill can't be read, as when the disk fails partway.
    const broken = join(home, 'broken-repo');
    writeSkill(join(broken, 'create-pr'), 'create-pr');
    writeSkill(join(broken, 'locked'), 'locked');
    writeFileSync(join(broken, 'locked', 'notes.md'), 'unreadable');
    chmodSync(join(broken, 'locked', 'notes.md'), 0o000);
    try {
      assert.throws(() => installSkills(broken, '', ref, ['create-pr', 'locked'], undefined, []), /EACCES/);
    } finally {
      chmodSync(join(broken, 'locked', 'notes.md'), 0o644);
    }
    assert.equal(readFileSync(join(mine.path, 'SKILL.md'), 'utf8'), before, 'the old create-pr is kept');
    assert.ok(!existsSync(join(home, '.agent-office', 'skills', 'global', 'locked')));
    assert.deepEqual(readdirSync(join(home, '.agent-office')).filter((f) => f.startsWith('skill-import-')), [], 'nothing left aside');
  });
});

/** Runs `check` with some of the import limits changed, putting them back after. */
async function withLimit(limit: Partial<typeof IMPORT_LIMITS>, check: () => void | Promise<void>): Promise<void> {
  const before = { ...IMPORT_LIMITS };
  Object.assign(IMPORT_LIMITS, limit);
  try {
    await check();
  } finally {
    Object.assign(IMPORT_LIMITS, before);
  }
}

describe('limits on what a download writes', () => {
  it('stops a download past the cap, and what it started too', async () => {
    const target = join(home, 'endless');
    mkdirSync(target);
    // Like gh starting git: the program writing is a child of the one run.
    const writer = `( while :; do printf '%01000d' 0 >> "$0/f"; /bin/sleep 0.02; done ) & wait`;
    await withLimit({ downloadBytes: 5_000 }, async () => {
      await assert.rejects(runCapped('/bin/sh', ['-c', writer, target], target, { env: process.env, timeoutMs: 30_000, everyMs: 50 }), (err: Error) => err.constructor.name === 'TooBig');
    });
    const size = statSync(join(target, 'f')).size;
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(statSync(join(target, 'f')).size, size, 'nothing still writing');
  });

  it('turns away a repo too big to download, keeping nothing of it', async () => {
    const before = readdirSync(tmpdir()).filter((f) => f.startsWith('agent-office-skill-import-')).length;
    await withLimit({ downloadBytes: 1_000 }, async () => {
      const { server, post } = await office();
      const res = await post('/api/skills/import/scan', { url: `${LINK}/tree/main/docs`, scope: 'global' });
      assert.equal(res.statusCode, 400, res.body);
      assert.match((res.json() as { error: string }).error, /holds more than 0 MB, too much to download/);
      await server.close();
    });
    assert.equal(readdirSync(tmpdir()).filter((f) => f.startsWith('agent-office-skill-import-')).length, before);
  });
});

describe('limits on what an import reads', () => {
  const ref = parseSkillSource(LINK)!.ref;

  it('stops looking through a repo with too many files', async () => {
    await withLimit({ searched: 5 }, () => assert.throws(() => findSkills(source, '', ref), /too many files to look through/));
  });

  it('turns away a SKILL.md too big to be a skill', async () => {
    await withLimit({ skillMdBytes: 10 }, () => {
      assert.match(findSkills(source, 'skills/create-pr', ref)[0]?.problem ?? '', /too big to be a skill/);
    });
  });

  it('copies nothing past the files or bytes one import may hold', async () => {
    for (const limit of [{ files: 1 }, { bytes: 10 }]) {
      await withLimit(limit, () => assert.throws(() => installSkills(source, '', ref, ['create-pr'], undefined, []), /too much to import at once/));
    }
    assert.ok(!existsSync(join(home, '.agent-office', 'skills', 'global', 'create-pr')));
  });
});

describe('importing skills over HTTP', () => {
  it('fetches no Git LFS files, wherever the repo sends LFS', async () => {
    rmSync(lfsLog, { force: true });
    const { server, post } = await office();
    const scan = await post('/api/skills/import/scan', { url: `${LINK}/tree/main/skills/create-pr`, scope: 'global' });
    assert.equal(scan.statusCode, 200, scan.body);
    const calls = readFileSync(lfsLog, 'utf8').trim().split('\n');
    assert.ok(calls.length >= 1, 'the LFS filter ran');
    assert.deepEqual([...new Set(calls)], ['skip=1']);
    await server.close();
  });

  it('lists the skills at a link, then copies the picked ones into General skills and links them', async () => {
    const { server, post } = await office();
    const scan = await post('/api/skills/import/scan', { url: LINK, scope: 'global' });
    assert.equal(scan.statusCode, 200, scan.body);
    const found = scan.json() as SkillImportScan;
    assert.equal(found.source, 'agent-office-test/skills-fixture');
    assert.deepEqual(found.skills.filter((s) => !s.problem).map((s) => s.id), ['deep-skill', 'draft-ticket', 'create-pr']);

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

  it('reads a branch whose name has a slash from a folder link', async () => {
    const { server, post } = await office();
    const scan = await post('/api/skills/import/scan', { url: `${LINK}/tree/feature/docs/extra`, scope: 'global' });
    assert.equal(scan.statusCode, 200, scan.body);
    assert.deepEqual((scan.json() as SkillImportScan).skills.map((s) => [s.id, s.path]), [['release-notes', 'extra/release-notes']]);
    const main = await post('/api/skills/import/scan', { url: `${LINK}/tree/main/plugins`, scope: 'global' });
    assert.deepEqual((main.json() as SkillImportScan).skills.map((s) => s.id), ['deep-skill', 'draft-ticket']);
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
    const scan = await post('/api/skills/import/scan', { url: LINK, scope: 'repo', repoPath: web });
    assert.equal(scan.statusCode, 200, scan.body);
    const res = await post('/api/skills/import', { url: LINK, scope: 'repo', repoPath: web, skills: ['draft-ticket'] });
    assert.equal(res.statusCode, 200, res.body);
    const copied = join(home, '.agent-office', 'skills', 'repos', 'web', 'draft-ticket');
    assert.ok(existsSync(join(copied, 'SKILL.md')));
    assert.equal(readlinkSync(join(web, '.claude', 'skills', 'draft-ticket')), copied);
    assert.ok(!existsSync(join(home, '.claude', 'skills', 'draft-ticket')), 'not a general skill');
    await server.close();
  });

  it('refuses a repo sharing its name with another, whose skills the library would mix up', async () => {
    const { server, post } = await office();
    for (const repoPath of [acmeApp, customerApp]) {
      const scan = await post('/api/skills/import/scan', { url: LINK, scope: 'repo', repoPath });
      assert.equal(scan.statusCode, 400, scan.body);
      assert.match((scan.json() as { error: string }).error, /Another repo in the office is also called app/);
      const res = await post('/api/skills/import', { url: LINK, scope: 'repo', repoPath, skills: ['draft-ticket'] });
      assert.equal(res.statusCode, 400, res.body);
    }
    assert.ok(!existsSync(join(home, '.agent-office', 'skills', 'repos', 'app')));
    await server.close();
  });

  it('copies nothing when one picked skill can not be imported', async () => {
    const { server, post } = await office();
    for (const skills of [['create-pr', 'Bad_Name'], ['create-pr', 'no-description'], ['create-pr', 'review'], ['create-pr', 'left-out'], ['sneaky']]) {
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
      ['/api/skills/import/scan', { url: LINK, scope: 'repo' }, /repoPath is required/],
      ['/api/skills/import/scan', { url: LINK, scope: 'repo', repoPath: '/nowhere/app' }, /Add \/nowhere\/app to the office/],
      ['/api/skills/import/scan', { url: 'not a link', scope: 'global' }, /is not a GitHub repo link/],
      ['/api/skills/import/scan', { url: 'https://127.0.0.1:8443/internal/skills.git', scope: 'global' }, /is not a GitHub repo link/],
      ['/api/skills/import/scan', { url: 'https://github.com/agent-office-test/missing', scope: 'global' }, /Could not clone/],
      ['/api/skills/import/scan', { url: `${LINK}/tree/nope/skills`, scope: 'global' }, /has no branch called nope/],
      ['/api/skills/import/scan', { url: `${LINK}/tree/main/nowhere`, scope: 'global' }, /has no folder called nowhere/],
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
