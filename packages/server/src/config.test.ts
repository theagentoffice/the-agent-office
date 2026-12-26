import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';

// config.json is in the office's state folder, which is read once on import, so the tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-config-'));
process.env.AGENT_OFFICE_HOME = home;
delete process.env.AGENT_OFFICE_CONFIG;
const {
  DEFAULT_CONFIG, DEFAULT_REPO_AUTOMATION, accountDir, adoptSharedState, authDir, configPath, factoryOrgUrl, loadConfig, notesRoot, rememberRepo,
  previewPorts, repoAutomation, resolveEditor, reviewsBeforePr, saveConfigFields, saveConfigValue, savePreviewPort, saveRepoAutomation, setActiveAccount, uploadsRoot,
} = await import('./config.js');

const file = join(home, 'config.json');
const onDisk = () => JSON.parse(readFileSync(file, 'utf8'));
const write = (json: unknown) => writeFileSync(file, JSON.stringify(json));
const defaultRule = DEFAULT_CONFIG.agents.standingInstructions.find((s) => s.includes('go with a default'))!;
const suggestionsRule = DEFAULT_CONFIG.agents.standingInstructions.find((s) => s.includes('SUGGESTIONS:'))!;
const apiCheckRule = DEFAULT_CONFIG.agents.standingInstructions.find((s) => s.includes('check_api'))!;
const questionRule = DEFAULT_CONFIG.agents.standingInstructions.find((s) => s.includes('raise your hand'))!;

after(() => rmSync(home, { recursive: true, force: true }));
beforeEach(() => rmSync(file, { force: true }));

describe('saving a setting', () => {
  it('writes only the fields that changed, so untouched defaults keep following new releases', () => {
    write({});
    saveConfigFields('agents', { runnerMode: 'codex' });
    assert.deepEqual(onDisk(), { agents: { runnerMode: 'codex' } });
  });

  it('keeps the rest of the section as the file has it, including edits made while the office runs', () => {
    write({ agents: { runnerMode: 'acp', maxConcurrent: 6 }, editors: { preferred: 'vscode' } });
    saveConfigFields('agents', { autoApprove: true });
    assert.deepEqual(onDisk(), {
      agents: { runnerMode: 'acp', maxConcurrent: 6, autoApprove: true },
      editors: { preferred: 'vscode' },
    });
  });

  it('saves the PR footer without touching the rest of the agents section', () => {
    write({ agents: { autoApprove: true, review: { maxConcurrent: 3 } } });
    saveConfigFields('agents', { prFooter: false });
    assert.deepEqual(onDisk(), { agents: { autoApprove: true, review: { maxConcurrent: 3 }, prFooter: false } });
  });

  it('keeps a repo remembered since the office started when the repo folders are saved', () => {
    write({ repos: { roots: ['~/code'] } });
    rememberRepo({ path: '/work/new-app', baseBranch: 'main' });
    saveConfigFields('repos', { roots: ['~/src'] });
    assert.deepEqual(onDisk(), { repos: { roots: ['~/src'], known: [{ path: '/work/new-app', baseBranch: 'main' }] } });
  });

  it('saves a single value whole', () => {
    write({ messageStyle: 'technical', tracker: 'jira' });
    saveConfigValue('messageStyle', 'plain');
    assert.deepEqual(onDisk(), { messageStyle: 'plain', tracker: 'jira' });
  });

  it('leaves a file it cannot read alone', () => {
    writeFileSync(file, '{ not json');
    assert.throws(() => saveConfigFields('agents', { autoApprove: true }), /not valid JSON, so settings were not saved/);
    assert.equal(readFileSync(file, 'utf8'), '{ not json');
  });
});

describe('loading the config', () => {
  it('starts in auto mode, and keeps it off where it was turned off since', () => {
    write({});
    assert.equal(loadConfig().agents.autoApprove, true);
    write({ configVersion: 11, agents: { autoApprove: false } });
    assert.equal(loadConfig().agents.autoApprove, false);
  });

  it('turns auto mode on, once, for an office from before it was on by default (ASK-326)', () => {
    write({ configVersion: 8, agents: { ...DEFAULT_CONFIG.agents, autoApprove: false } });
    assert.equal(loadConfig().agents.autoApprove, true);
    assert.equal(onDisk().agents.autoApprove, true);
    assert.equal(onDisk().configVersion, 11);
    assert.equal(onDisk().agents.runnerMode, DEFAULT_CONFIG.agents.runnerMode);

    const chosen = onDisk();
    chosen.agents.autoApprove = false;
    write(chosen);
    assert.equal(loadConfig().agents.autoApprove, false);
  });

  it('keeps every Claude Opus pick on Opus 5.5, once, now that opus is Opus 5.6 (ASK-386)', () => {
    const persona = DEFAULT_CONFIG.personas.find((p) => p.id === 'planner')!;
    write({
      configVersion: 10,
      agents: {
        model: 'opus',
        runnerDefaults: { claude: { model: 'opus', effort: 'high' }, acp: { model: 'opus', effort: null } },
        review: { reviewerRunner: 'claude', reviewerModel: 'opus' },
      },
      personas: [{ ...persona, model: 'opus' }, { ...persona, id: 'mine', model: 'sonnet' }],
    });
    loadConfig();
    const file = onDisk();
    assert.equal(file.configVersion, 11);
    assert.equal(file.agents.model, 'claude-opus-5-5');
    assert.deepEqual(file.agents.runnerDefaults, { claude: { model: 'claude-opus-5-5', effort: 'high' }, acp: { model: 'opus', effort: null } });
    assert.equal(file.agents.review.reviewerModel, 'claude-opus-5-5');
    assert.deepEqual(file.personas.map((p: { model: string }) => p.model), ['claude-opus-5-5', 'sonnet']);

    // Opus 5.6 picked since stays picked.
    file.agents.runnerDefaults.claude.model = 'opus';
    write(file);
    assert.equal(loadConfig().agents.runnerDefaults?.claude?.model, 'opus');

    // A reviewer on Cursor keeps Cursor's name.
    write({ configVersion: 10, agents: { review: { reviewerRunner: 'acp', reviewerModel: 'opus' } } });
    loadConfig();
    assert.equal(onDisk().agents.review.reviewerModel, 'opus');
  });

  it('moves an install still on the old running-worker limit of 4 to 16, once', () => {
    write({ agents: { runnerMode: 'acp', maxConcurrent: 4 } });
    assert.equal(loadConfig().agents.maxConcurrent, 16);
    assert.equal(onDisk().agents.maxConcurrent, 16);
    assert.equal(onDisk().agents.runnerMode, 'acp');

    const chosen = onDisk();
    chosen.agents.maxConcurrent = 4;
    write(chosen);
    assert.equal(loadConfig().agents.maxConcurrent, 4);
  });

  it('lists workers oldest first when config.json names an order the Workers panel does not offer', () => {
    write({ workersSort: 'alphabetical' });
    assert.equal(loadConfig().workersSort, 'oldest');
    write({ workersSort: 'newest' });
    assert.equal(loadConfig().workersSort, 'newest');
    write({});
    assert.equal(loadConfig().workersSort, 'oldest');
  });

  it('keeps hand-edited goal limits that are whole numbers from 1 to 20, and puts any other back to the default (issue #72)', () => {
    write({ goals: { maxTasks: 4, maxRunning: 3 } });
    assert.deepEqual(loadConfig().goals, { maxTasks: 4, maxRunning: 3 });
    for (const goals of [{ maxTasks: 0, maxRunning: 'two' }, { maxTasks: 2.5, maxRunning: -1 }, { maxTasks: 99, maxRunning: null }, 'lots']) {
      write({ goals });
      assert.deepEqual(loadConfig().goals, { maxTasks: 6, maxRunning: 2 }, JSON.stringify(goals));
    }
  });

  it("drops the old Telegram settings, and keeps the rest", () => {
    write({ configVersion: 2, telegram: { enabled: true, pollSeconds: 30 }, messageStyle: 'plain' });
    assert.equal('telegram' in loadConfig(), false);
    assert.equal('telegram' in onDisk(), false);
    assert.equal(onDisk().messageStyle, 'plain');
  });

  it("moves the old question rule that named the user to the user, and keeps an edited one", () => {
    const legacy = 'Start any question for Tom with "QUESTION:" on its own line so the office knows to raise your hand.';
    const edited = 'Start any question for Tom with "QUESTION:" first.';
    write({ configVersion: 2, agents: { standingInstructions: ['Stay in the worktree.', legacy, edited] } });
    const rules = loadConfig().agents.standingInstructions;
    assert.deepEqual(rules, [
      'Stay in the worktree.',
      questionRule,
      edited,
      DEFAULT_CONFIG.agents.standingInstructions.find((s) => s.includes('share_screenshot')),
      apiCheckRule,
      suggestionsRule,
    ]);
    assert.deepEqual(onDisk().agents.standingInstructions, rules);
    assert.equal(onDisk().configVersion, 11);
  });

  it('gives a new install the rule to share screenshots of a visible change before the PR', () => {
    assert.ok(DEFAULT_CONFIG.agents.standingInstructions.some((s) => s.includes('share_screenshot') && s.includes('before you open the pull request')));
  });

  it('adds the screenshot rule to edited house rules once', () => {
    write({ configVersion: 3, agents: { standingInstructions: ['Stay in the worktree.'] } });
    const rules = loadConfig().agents.standingInstructions;
    assert.equal(rules.length, 4);
    assert.equal(rules[0], 'Stay in the worktree.');
    assert.match(rules[1]!, /share_screenshot/);
    assert.equal(rules[2], apiCheckRule);
    assert.deepEqual(onDisk().agents.standingInstructions, rules);
    assert.deepEqual(loadConfig().agents.standingInstructions, rules);
  });

  it('leaves house rules that already have the screenshot rule alone', () => {
    const rule = DEFAULT_CONFIG.agents.standingInstructions.find((s) => s.includes('share_screenshot'));
    assert.ok(rule);
    write({ configVersion: 3, agents: { standingInstructions: ['Stay in the worktree.', rule, apiCheckRule, suggestionsRule] } });
    assert.deepEqual(loadConfig().agents.standingInstructions, ['Stay in the worktree.', rule, apiCheckRule, suggestionsRule]);
  });

  it('adds the suggestions rule right after the go-with-a-default rule, once (ASK-236)', () => {
    write({ configVersion: 4, agents: { standingInstructions: ['Stay in the worktree.', defaultRule, 'Print the PR URL.'] } });
    const rules = loadConfig().agents.standingInstructions;
    assert.deepEqual(rules, ['Stay in the worktree.', defaultRule, suggestionsRule, 'Print the PR URL.', apiCheckRule]);
    assert.deepEqual(onDisk().agents.standingInstructions, rules);
    assert.equal(onDisk().configVersion, 11);
    assert.deepEqual(loadConfig().agents.standingInstructions, rules);
  });

  it('adds the suggestions rule at the end of house rules without the go-with-a-default rule', () => {
    write({ configVersion: 4, agents: { standingInstructions: ['Stay in the worktree.'] } });
    assert.deepEqual(loadConfig().agents.standingInstructions, ['Stay in the worktree.', suggestionsRule, apiCheckRule]);
  });

  it('leaves house rules that already have the suggestions rule alone', () => {
    write({ configVersion: 4, agents: { standingInstructions: [suggestionsRule, 'Stay in the worktree.'] } });
    assert.deepEqual(loadConfig().agents.standingInstructions, [suggestionsRule, 'Stay in the worktree.', apiCheckRule]);
  });

  it('adds the check_api rule right after the screenshot rule, once (issue #599)', () => {
    const shots = DEFAULT_CONFIG.agents.standingInstructions.find((s) => s.includes('share_screenshot'))!;
    write({ configVersion: 5, agents: { standingInstructions: ['Stay in the worktree.', shots, 'Print the PR URL.'] } });
    const rules = loadConfig().agents.standingInstructions;
    assert.deepEqual(rules, ['Stay in the worktree.', shots, apiCheckRule, 'Print the PR URL.']);
    assert.equal(onDisk().configVersion, 11);
    assert.deepEqual(loadConfig().agents.standingInstructions, rules);
  });

  it('asks for lettered options in the original question rule, and keeps an edited one (ASK-253)', () => {
    const original = 'Start any question for the user with "QUESTION:" on its own line so the office knows to raise your hand.';
    const edited = 'Start any question for the user with "QUESTION:" first.';
    write({ configVersion: 6, agents: { standingInstructions: ['Stay in the worktree.', original, edited] } });
    const rules = loadConfig().agents.standingInstructions;
    assert.deepEqual(rules, ['Stay in the worktree.', questionRule, edited]);
    assert.match(questionRule, /\(A\)/);
    assert.equal(onDisk().configVersion, 11);
    assert.deepEqual(loadConfig().agents.standingInstructions, rules);
  });

  it('drops the old 8090 project connection, so Settings asks for the organization address and a reconnect (ASK-318)', () => {
    write({
      configVersion: 7,
      factory: {
        enabled: true,
        mcpUrl: 'https://api.factory.8090.dev/v2/mcp',
        headers: { 'X-Sofa-Mcp-Project-Id': '00000000-0000-4000-8000-0000000000bb', 'X-Other': 'kept' },
        filter: { limit: 60 },
      },
    });
    const { factory } = loadConfig();
    assert.equal(factory.enabled, false);
    assert.equal(factory.mcpUrl, '');
    assert.equal(factory.projectId, null);
    assert.deepEqual(factory.headers, { 'X-Other': 'kept' });
    assert.equal(factory.filter.limit, 60);
    assert.equal(onDisk().configVersion, 11);
  });

  it('keeps an 8090 organization connection that is already set up', () => {
    const mcpUrl = 'https://api.factory.8090.dev/v3/mcp/org/00000000-0000-4000-8000-0000000000aa';
    write({ configVersion: 7, factory: { enabled: true, mcpUrl, projectId: 'p1' } });
    const { factory } = loadConfig();
    assert.deepEqual([factory.enabled, factory.mcpUrl, factory.projectId], [true, mcpUrl, 'p1']);
  });

  it('takes only an 8090 organization address', () => {
    const org = 'https://api.factory.8090.dev/v3/mcp/org/00000000-0000-4000-8000-0000000000aa';
    assert.equal(factoryOrgUrl(` ${org}/ `), org);
    assert.equal(factoryOrgUrl(`${org}?x=1`), org);
    for (const bad of [
      'https://api.factory.8090.dev/v2/mcp',
      'http://api.factory.8090.dev/v3/mcp/org/00000000-0000-4000-8000-0000000000aa',
      'https://evil.example/v3/mcp/org/00000000-0000-4000-8000-0000000000aa',
      'https://api.factory.8090.dev.evil.example/v3/mcp/org/00000000-0000-4000-8000-0000000000aa',
      'https://api.factory.8090.dev/v3/mcp/org/not-an-id',
      'not a url',
      '',
    ]) assert.equal(factoryOrgUrl(bad), null, bad);
  });

  it('leaves a file with no saved house rules on the defaults', () => {
    write({ configVersion: 4, agents: { runnerMode: 'acp' } });
    assert.deepEqual(loadConfig().agents.standingInstructions, DEFAULT_CONFIG.agents.standingInstructions);
    assert.deepEqual(onDisk().agents, { runnerMode: 'acp' });
  });

  it('leaves any other limit alone', () => {
    write({ agents: { maxConcurrent: 8 } });
    assert.equal(loadConfig().agents.maxConcurrent, 8);
    assert.equal(onDisk().agents.maxConcurrent, 8);
  });

  it('never moves a new install, which starts on the current defaults', () => {
    assert.equal(existsSync(file), false);
    assert.equal(loadConfig().agents.maxConcurrent, DEFAULT_CONFIG.agents.maxConcurrent);

    const chosen = onDisk();
    chosen.agents.maxConcurrent = 4;
    write(chosen);
    assert.equal(loadConfig().agents.maxConcurrent, 4);
  });

  it('gives a file from before JetBrains the JetBrains command, and keeps the IDE it picked', () => {
    write({ editors: { preferred: 'vscode', cursor: 'cursor', vscode: 'code' } });
    const cfg = loadConfig();
    assert.equal(cfg.editors.jetbrains, 'idea');
    assert.equal(resolveEditor(cfg), 'vscode');
  });

  it('opens JetBrains when it is picked, and Cursor for anything it does not know', () => {
    write({ editors: { preferred: 'jetbrains' } });
    assert.equal(resolveEditor(loadConfig()), 'jetbrains');
    write({ editors: { preferred: 'sublime' } });
    assert.equal(resolveEditor(loadConfig()), 'cursor');
  });
});

describe('each signed-in user', () => {
  // Who kept the shared folder is decided once, by the first sign-in below, as it is in the office.
  beforeEach(() => setActiveAccount(null));
  after(() => setActiveAccount(null));

  it('uses the shared folder until someone signs in, which is all the sign-in screen needs', () => {
    assert.equal(configPath(), join(home, 'config.json'));
    assert.equal(authDir(), join(home, 'auth'));
  });

  it('keeps config, tokens, notes and uploads in their own folder', () => {
    setActiveAccount('user-c');
    const dir = accountDir('user-c');
    assert.equal(dir, join(home, 'accounts', 'user-c'));
    assert.equal(configPath(), join(dir, 'config.json'));
    assert.equal(authDir(), join(dir, 'auth'));
    assert.equal(notesRoot(), join(dir, 'notes'));
    assert.equal(uploadsRoot(), join(dir, 'uploads'));
  });

  it('lets the first user to sign in keep the shared folder, so nothing saved to it moves', () => {
    write({ repos: { known: [{ path: '/work/app', baseBranch: 'main' }] } });

    assert.equal(adoptSharedState('user-a'), true);
    setActiveAccount('user-a');
    assert.equal(configPath(), file);
    assert.equal(notesRoot(), join(home, 'notes'));
    assert.deepEqual(loadConfig().repos.known, [{ path: '/work/app', baseBranch: 'main' }]);
  });

  it('gives everyone after the first user a folder of their own', () => {
    write({ repos: { known: [{ path: '/work/app', baseBranch: 'main' }] } });
    adoptSharedState('user-a');

    assert.equal(adoptSharedState('user-b'), false);
    setActiveAccount('user-b');
    assert.equal(configPath(), join(accountDir('user-b'), 'config.json'));
    assert.deepEqual(loadConfig().repos.known, []);
    // Signing in again does not hand the shared folder over.
    assert.equal(adoptSharedState('user-a'), false);
    setActiveAccount('user-a');
    assert.equal(configPath(), file);
  });
});

describe('repo automation (issue #418)', () => {
  it('is off for every repo in a config from before it existed, and the file is left alone', () => {
    write({ configVersion: 11, repos: { roots: ['~/src'] } });
    const cfg = loadConfig();
    assert.deepEqual(cfg.repos.automation, {});
    assert.deepEqual(repoAutomation(cfg, '/code/app'), DEFAULT_REPO_AUTOMATION);
    assert.equal(DEFAULT_REPO_AUTOMATION.qa, false);
    assert.equal(DEFAULT_REPO_AUTOMATION.autoDev, false);
    assert.deepEqual(onDisk(), { configVersion: 11, repos: { roots: ['~/src'] } });
  });

  it('saves one repo at a time, keeps the rest of repos, and survives a reload', () => {
    write({ repos: { roots: ['~/src'], automation: { '/code/other': { qa: true } } } });
    const cfg = loadConfig();
    saveRepoAutomation(cfg, '/code/app', { autoDev: true, readyLabel: 'ready' });
    assert.deepEqual(onDisk().repos.roots, ['~/src']);
    assert.equal(onDisk().repos.automation['/code/other'].qa, true);
    const again = loadConfig();
    assert.equal(repoAutomation(again, '/code/app').autoDev, true);
    assert.equal(repoAutomation(again, '/code/app').qa, false);
    assert.equal(repoAutomation(again, '/code/app').readyLabel, 'ready');
    assert.equal(repoAutomation(again, '/code/other').qa, true);
  });

  it('keeps Preview ports by repo and app folder, leaving out hand-edited values that are not ports (ASK-260)', () => {
    write({ repos: { previewPorts: { '/code/app': { web: 4200, api: '3000', old: 0, big: 70000 } } } });
    const cfg = loadConfig();
    assert.deepEqual(previewPorts(cfg, '/code/app'), { web: 4200 });
    assert.deepEqual(savePreviewPort(cfg, '/code/app', '', 5173), { web: 4200, '': 5173 });
    assert.deepEqual(savePreviewPort(cfg, '/code/app', 'web', null), { '': 5173 });
    assert.deepEqual(previewPorts(loadConfig(), '/code/app'), { '': 5173 });
    assert.deepEqual(previewPorts(cfg, '/code/other'), {});
  });

  it('turns nothing on from a hand-edited value that is not a real true', () => {
    write({ repos: { automation: { '/code/app': { qa: 'yes', autoDev: 1, maxFixAttempts: -3, readyLabel: '  ' } } } });
    const a = repoAutomation(loadConfig(), '/code/app');
    assert.equal(a.qa, false);
    assert.equal(a.autoDev, false);
    assert.equal(a.maxFixAttempts, DEFAULT_REPO_AUTOMATION.maxFixAttempts);
    assert.equal(a.readyLabel, DEFAULT_REPO_AUTOMATION.readyLabel);
  });
});

describe('review before the PR, per repo (issue #36)', () => {
  const library = join(home, 'skills-state.json');
  // A repo the office only finds by looking in its repo folders, one level down, and one two levels down.
  const root = join(home, 'code');
  const found = join(root, 'found');
  const nested = join(root, 'org', 'nested');
  for (const dir of [found, nested]) mkdirSync(join(dir, '.git'), { recursive: true });
  const old = (agents: Record<string, unknown>) => write({
    configVersion: 9,
    agents,
    repos: { roots: [root], automation: { '/code/app': { qa: true } }, known: [{ path: '/code/known', baseBranch: 'main' }] },
  });
  beforeEach(() => writeFileSync(library, JSON.stringify({ libraryRepos: ['/code/lib'] })));
  after(() => rmSync(library, { force: true }));

  it('turns it off for every repo the office knows when automatic review was off', () => {
    old({ autoReview: false });
    const cfg = loadConfig();
    for (const path of ['/code/app', '/code/known', '/code/lib', found, nested]) assert.equal(repoAutomation(cfg, path).review, false, path);
    assert.equal(repoAutomation(cfg, '/code/app').qa, true);
    // Kept for a release, so an older office reads the same.
    assert.equal(onDisk().agents.autoReview, false);
    assert.equal(onDisk().configVersion, 11);
  });

  it('turns it off for them when review before the PR was off', () => {
    old({ review: { beforePr: false } });
    assert.equal(repoAutomation(loadConfig(), '/code/known').review, false);
  });

  it('keeps it on for them when both were on, and once moved, never moves it again', () => {
    old({ autoReview: true });
    const cfg = loadConfig();
    for (const path of ['/code/app', '/code/known', '/code/lib']) assert.equal(repoAutomation(cfg, path).review, true, path);
    saveRepoAutomation(cfg, '/code/app', { review: false });
    assert.equal(repoAutomation(loadConfig(), '/code/app').review, false);
  });

  it('starts a new repo on, with no review skill', () => {
    old({ autoReview: false });
    const cfg = loadConfig();
    assert.equal(repoAutomation(cfg, '/code/new').review, true);
    assert.equal(repoAutomation(cfg, '/code/new').reviewSkill, null);
    assert.equal(DEFAULT_REPO_AUTOMATION.review, true);
  });

  it('reviews before the PR only in a repo with the switch on and reviewers on, and never without a repo', () => {
    write({ configVersion: 11, repos: { automation: { '/code/off': { review: false } } } });
    const cfg = loadConfig();
    assert.equal(reviewsBeforePr(cfg, '/code/on'), true);
    assert.equal(reviewsBeforePr(cfg, '/code/off'), false);
    assert.equal(reviewsBeforePr(cfg, null), false);
    cfg.agents.review.enabled = false;
    assert.equal(reviewsBeforePr(cfg, '/code/on'), false);
  });
});
