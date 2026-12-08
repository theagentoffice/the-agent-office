import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';
import type { Game } from '../game/index.js';
import type { ServerEvent, Snapshot } from '../protocol.js';
import type { WorkSources } from '../sources/work-source.js';

// set_setting saves to config.json, in the state folder read once on import, so these tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-pam-settings-'));
process.env.AGENT_OFFICE_HOME = home;
delete process.env.AGENT_OFFICE_CONFIG;
const { EventBus } = await import('../bus.js');
const { DEFAULT_CONFIG, repoAutomation, saveRepoAutomation } = await import('../config.js');
const { openDb, Repositories } = await import('../db/index.js');
const { CAPABILITIES, RUNNER_CHOICES } = await import('../protocol.js');
const { officeSettings, pamSettings } = await import('../http/office-settings.js');
const { AgentManager, PAM_ID } = await import('./manager.js');

const file = join(home, 'config.json');
after(() => rmSync(home, { recursive: true, force: true }));
beforeEach(() => writeFileSync(file, '{}'));

/** Pam's tools in an office whose settings are saved as the HTTP server saves them. */
function office() {
  const cfg = structuredClone(DEFAULT_CONFIG);
  const bus = new EventBus();
  const events: ServerEvent[] = [];
  bus.subscribe((e) => events.push(e));
  const manager = new AgentManager(cfg, new Repositories(openDb(':memory:')), {} as WorkSources, bus, { onAnswer() {} } as unknown as Game);
  manager.restoreFromDb();
  const repoList = [{ name: 'app', path: '/code/app', baseBranch: 'main', isDefault: true }, { name: 'web', path: '/code/web', baseBranch: 'main', isDefault: false }];
  const settings = officeSettings({ cfg, bus, agents: manager, snapshot: () => ({}) as Snapshot, voiceSettings: () => ({ enabled: cfg.voice?.enabled === true, rewrite: cfg.voice?.rewrite === true }) as never,
    runnerHealth: () => Object.fromEntries(RUNNER_CHOICES.map((id) => [id, { status: 'ok', error: null, version: '1' }])) as never,
    repos: async () => repoList,
    saveRepoAutomation: async (path, patch) => saveRepoAutomation(cfg, path, patch),
  });
  manager.settings = pamSettings(cfg, settings);
  const tools = manager.officeTools(PAM_ID)!;
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await tools.callTool(name, args);
    return { error: r.isError === true, text: (r.content[0] as { text: string }).text };
  };
  const saved = () => JSON.parse(readFileSync(file, 'utf8'));
  const changed = () => events.flatMap((e) => (e.type === 'settings.changed' ? [e.id] : []));
  const card = () => manager['live'].get(PAM_ID)!.pending[0];
  /** A call the office holds on an Approve / Deny card, answered as the user would. */
  const answer = async (name: string, args: Record<string, unknown>, allow: boolean) => {
    const pending = call(name, args);
    for (let i = 0; i < 50 && !card(); i++) await new Promise((r) => setImmediate(r));
    const request = card();
    assert.ok(request, `no card for ${JSON.stringify(args)}`);
    await manager.answerPermission(PAM_ID, request.id, allow);
    return { request, ...(await pending) };
  };
  return { cfg, call, saved, changed, card, answer, repoList };
}

describe("Pam's setting tools", () => {
  it('has a setting to change for every capability marked so, and none other', () => {
    const { cfg } = office();
    const keys = Object.keys(pamSettings(cfg, {} as never)).sort();
    assert.deepEqual(keys, CAPABILITIES.filter((c) => c.change).map((c) => c.id).sort());
  });

  it('reads a setting and changes it as its card would, telling Settings', async () => {
    const { cfg, call, saved, changed } = office();
    assert.match((await call('get_setting', { id: 'pr-footer' })).text, /PR footer is true\. It takes true or false/);

    const set = await call('set_setting', { id: 'pr-footer', value: 'false' });
    assert.equal(set.error, false, set.text);
    assert.match(set.text, /office:\/\/settings\/pr-footer/);
    assert.equal(cfg.agents.prFooter, false);
    assert.equal(saved().agents.prFooter, false);
    assert.deepEqual(changed(), ['pr-footer']);

    assert.equal((await call('set_setting', { id: 'message-style', value: 'plain' })).error, false);
    assert.equal(saved().messageStyle, 'plain');
    assert.equal((await call('set_setting', { id: 'auto-compact', value: '70' })).error, false);
    assert.equal(saved().agents.autoCompact.percent, 70);
  });

  it('refuses an unknown setting, and offers the screen for one it may not change', async () => {
    const { call, changed } = office();
    const unknown = await call('set_setting', { id: 'turbo-mode', value: 'true' });
    assert.equal(unknown.error, true);
    assert.match(unknown.text, /No setting is called "turbo-mode"/);

    for (const id of ['sound', 'ticket-source', 'repos', 'account']) {
      const screen = await call('set_setting', { id, value: 'true' });
      assert.equal(screen.error, true, id);
      assert.match(screen.text, /can't be changed from chat\. Offer to open its screen with open_screen/, id);
    }
    assert.match((await call('get_setting', { id: 'sound' })).text, /can't be read from chat/);
    assert.deepEqual(changed(), []);
  });

  it('refuses a bad value and leaves the setting as it was', async () => {
    const { cfg, call, saved, changed } = office();
    for (const [id, value, part] of [['review-before-pr', 'maybe', 'app'], ['editor', 'notepad'], ['auto-compact', '10'], ['message-style', 'loud']]) {
      const bad = await call('set_setting', { id, value, part });
      assert.equal(bad.error, true, id);
      assert.match(bad.text, /takes/, id);
    }
    assert.equal(repoAutomation(cfg, '/code/app').review, true);
    assert.deepEqual(saved(), {});
    assert.deepEqual(changed(), []);
  });

  it('makes a risky change only once the user presses Approve on its card', async () => {
    const { cfg, saved, answer } = office();
    // Auto mode, on by default, lets none of them through without its card.
    for (const [id, value, part] of [['auto-approve', 'false'], ['new-workers', 'auto'], ['worker-instructions', 'Never push.', 'houseRules']] as const) {
      const denied = await answer('set_setting', { id, value, part }, false);
      assert.match(denied.request.title, /^Change /, id);
      assert.equal(denied.error, true, id);
      assert.match(denied.text, /The user pressed Deny, so .* was not changed/, id);
    }
    assert.equal(cfg.agents.autoApprove, true);
    assert.deepEqual(saved(), {});

    const off = await answer('set_setting', { id: 'auto-approve', value: 'false' }, true);
    assert.equal(off.request.title, 'Change Auto mode');
    assert.match(off.request.detail ?? '', /^Off: each worker follows/);
    assert.equal(off.error, false, off.text);
    assert.equal(saved().agents.autoApprove, false);
    assert.equal((await answer('set_setting', { id: 'new-workers', value: 'ask' }, true)).error, false);
    assert.equal(saved().agents.permission, 'ask');
  });

  it('takes no word from Pam that the user agreed', async () => {
    const { cfg, call, card, answer } = office();
    const said = await answer('set_setting', { id: 'auto-approve', value: 'false', confirmed: true }, false);
    assert.equal(said.error, true);
    assert.equal(cfg.agents.autoApprove, true);
    // A value it would refuse is refused before the user is asked.
    const bad = await call('set_setting', { id: 'new-workers', value: 'everything' });
    assert.equal(bad.error, true);
    assert.match(bad.text, /"everything" is not a permission level/);
    assert.equal(card(), undefined);
  });

  it('checks the value of every setting that needs a card before it shows one', () => {
    const { cfg } = office();
    const all = pamSettings(cfg, {} as never);
    assert.deepEqual(CAPABILITIES.filter((c) => c.change === 'confirm' && !all[c.id]?.check).map((c) => c.id), []);
  });

  it('changes the review settings and the Workers order', async () => {
    const { cfg, call, saved, repoList } = office();
    // Review before the PR is each repo's own: Pam asks which one.
    const unnamed = await call('set_setting', { id: 'review-before-pr', value: 'false' });
    assert.equal(unnamed.error, true);
    assert.match(unnamed.text, /Say which repo, as part: app, web\. Each repo has its own switch in Settings → Repos/);
    assert.equal((await call('set_setting', { id: 'review-before-pr', value: 'false', part: 'app' })).error, false);
    assert.equal(saved().repos.automation['/code/app'].review, false);
    assert.equal(repoAutomation(cfg, '/code/web').review, true);
    assert.match((await call('get_setting', { id: 'review-before-pr' })).text, /is \{"app":false,"web":true\}/);
    // Two repos with one name are told apart by path.
    repoList.push({ name: 'web', path: '/src/web', baseBranch: 'main', isDefault: false });
    assert.match((await call('get_setting', { id: 'review-before-pr' })).text, /is \{"app":false,"\/code\/web":true,"\/src\/web":true\}/);
    assert.match((await call('set_setting', { id: 'review-before-pr', value: 'true', part: 'nowhere' })).text, /nowhere is not one of the office's repos/);

    const reviewer = await call('set_setting', { id: 'reviewer', value: 'claude opus' });
    assert.equal(reviewer.error, false, reviewer.text);
    assert.deepEqual([cfg.agents.review.reviewerRunner, cfg.agents.review.reviewerModel], ['claude', 'opus']);
    assert.match((await call('get_setting', { id: 'reviewer' })).text, /is "claude opus"/);
    const noModel = await call('set_setting', { id: 'reviewer', value: 'different opus' });
    assert.equal(noModel.error, true);
    assert.match(noModel.text, /A model can only be set for a reviewer on one agent/);

    assert.equal((await call('set_setting', { id: 'workers-sort', value: 'needs_you' })).error, false);
    assert.equal(saved().workersSort, 'needs_you');
    assert.equal((await call('set_setting', { id: 'workers-sort', value: 'alphabetical' })).error, true);
  });

  it('picks the coding agent new hires run on, and turns one on or off', async () => {
    const { cfg, call } = office();
    assert.equal((await call('set_setting', { id: 'coding-agents', value: 'codex' })).error, false);
    assert.equal(cfg.agents.runnerMode, 'codex');
    assert.match((await call('get_setting', { id: 'coding-agents' })).text, /"default":"codex"/);

    assert.equal((await call('set_setting', { id: 'coding-agents', part: 'copilot', value: 'true' })).error, false);
    assert.match((await call('get_setting', { id: 'coding-agents', part: 'copilot' })).text, /is true/);
    assert.equal((await call('set_setting', { id: 'coding-agents', part: 'copilot', value: 'false' })).error, false);
    assert.match((await call('get_setting', { id: 'coding-agents', part: 'copilot' })).text, /is false/);

    assert.match((await call('set_setting', { id: 'coding-agents', part: 'gemini', value: 'true' })).text, /There is no coding agent called "gemini"/);
    assert.equal((await call('set_setting', { id: 'coding-agents', value: 'gemini' })).error, true);
  });

  it("changes one coding agent's model and effort for new hires", async () => {
    const { cfg, call } = office();
    const model = await call('set_setting', { id: 'coding-agents', part: 'claude.model', value: 'sonnet' });
    assert.equal(model.error, false, model.text);
    assert.equal(cfg.agents.runnerDefaults?.claude?.model, 'sonnet');
    assert.equal((await call('set_setting', { id: 'coding-agents', part: 'claude.effort', value: 'high' })).error, false);
    assert.equal(cfg.agents.runnerDefaults?.claude?.effort, 'high');
    assert.match((await call('get_setting', { id: 'coding-agents', part: 'claude.effort' })).text, /is "high"/);

    assert.match((await call('set_setting', { id: 'coding-agents', part: 'claude.effort', value: 'enormous' })).text, /"enormous" is not an effort level/);
    assert.match((await call('set_setting', { id: 'coding-agents', part: 'claude.colour', value: 'red' })).text, /Use part claude, claude\.model or claude\.effort/);
    assert.match((await call('get_setting', { id: 'coding-agents', part: 'claude.model' })).text, /is "sonnet"/);
  });

  it("changes one coding agent's auto-compact, or leaves it to the agent or the office", async () => {
    const { cfg, call } = office();
    assert.equal((await call('set_setting', { id: 'auto-compact', part: 'codex', value: '70' })).error, false);
    assert.equal(cfg.agents.autoCompact?.perRunner?.codex, 70);
    assert.match((await call('get_setting', { id: 'auto-compact', part: 'codex' })).text, /is 70/);
    assert.equal((await call('set_setting', { id: 'auto-compact', part: 'claude', value: 'null' })).error, false);
    assert.equal(cfg.agents.autoCompact?.perRunner?.claude, null);
    assert.equal((await call('set_setting', { id: 'auto-compact', part: 'codex', value: 'office' })).error, false);
    assert.equal(cfg.agents.autoCompact?.perRunner?.codex, undefined);
    assert.equal(cfg.agents.autoCompact?.perRunner?.claude, null);
    assert.equal((await call('set_setting', { id: 'auto-compact', part: 'codex', value: '95' })).error, true);
    assert.equal((await call('set_setting', { id: 'auto-compact', part: 'gemini', value: '60' })).error, true);
  });

  it('turns voice input and its Clean up with AI on and off, each on its own', async () => {
    const { cfg, call } = office();
    assert.equal((await call('set_setting', { id: 'voice', value: 'true' })).error, false);
    assert.equal((await call('set_setting', { id: 'voice', part: 'rewrite', value: 'true' })).error, false);
    assert.deepEqual([cfg.voice?.enabled, cfg.voice?.rewrite], [true, true]);
    assert.equal((await call('set_setting', { id: 'voice', part: 'rewrite', value: 'false' })).error, false);
    assert.deepEqual([cfg.voice?.enabled, cfg.voice?.rewrite], [true, false]);
    assert.match((await call('get_setting', { id: 'voice', part: 'rewrite' })).text, /is false/);
    assert.equal((await call('set_setting', { id: 'voice', part: 'volume', value: 'true' })).error, true);
  });

  it('changes one worker instruction, named by its part', async () => {
    const { cfg, call, card, answer } = office();
    const noPart = await call('set_setting', { id: 'worker-instructions', value: 'Never push.' });
    assert.equal(noPart.error, true);
    assert.match(noPart.text, /Say which instruction to change/);
    assert.equal(card(), undefined);

    const rules = await answer('set_setting', { id: 'worker-instructions', value: 'Never push.', part: 'houseRules' }, true);
    assert.equal(rules.request.title, 'Change Worker instructions (houseRules)');
    assert.equal(rules.request.detail, 'Never push.');
    assert.equal(rules.error, false, rules.text);
    assert.deepEqual(cfg.agents.standingInstructions, ['Never push.']);
    assert.match((await call('get_setting', { id: 'worker-instructions', part: 'houseRules' })).text, /is "Never push\."/);
  });
});
