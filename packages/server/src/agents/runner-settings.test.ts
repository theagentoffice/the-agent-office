import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';
import type { Agent, RunnerChoice, RunnerHealth, RunnerMode, ServerEvent } from '../protocol.js';

// config.json and a hire's notes are in the state folder, which is read once on import, so these tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-runner-settings-'));
process.env.AGENT_OFFICE_HOME = home;
delete process.env.AGENT_OFFICE_CONFIG;
const { EventBus } = await import('../bus.js');
const { DEFAULT_CONFIG, loadConfig } = await import('../config.js');
const { openDb, Repositories } = await import('../db/index.js');
const { buildServer } = await import('../http/server.js');
const { SESSION_HEADER } = await import('../session.js');
const { AgentManager } = await import('./manager.js');
const { BaseRunner } = await import('./runner.js');
const { adoptEnabledRunners, adoptRunnerDefaults, autoCompactFor, chooseRunner, runnerDefault, runnerSettings, saveAutoCompact, saveRunnerDefault, setRunnerEnabled } = await import('./runner-settings.js');
const { CLAUDE_MODEL_MENU } = await import('../protocol.js');

/** Which agents are on and the default, without what each one's new hires start on. */
const onOff = (s: { runner: RunnerChoice; enabledRunners: RunnerChoice[] }) => ({ runner: s.runner, enabledRunners: s.enabledRunners });

const file = join(home, 'config.json');
const onDisk = () => JSON.parse(readFileSync(file, 'utf8'));

after(() => rmSync(home, { recursive: true, force: true }));
beforeEach(() => writeFileSync(file, '{}'));

const health = (ok: RunnerChoice[], checking: RunnerChoice[] = []): Record<RunnerChoice, RunnerHealth> => {
  const one = (id: RunnerChoice): RunnerHealth =>
    checking.includes(id) ? { status: 'checking', error: null, version: null }
      : ok.includes(id) ? { status: 'ok', error: null, version: '1.0.0' }
        : { status: 'error', error: 'not installed', version: null };
  return { claude: one('claude'), acp: one('acp'), copilot: one('copilot'), codex: one('codex') };
};

const config = (runnerMode: RunnerMode | 'auto' = 'claude', enabledRunners?: RunnerChoice[]) => {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.agents.runnerMode = runnerMode;
  if (enabledRunners) cfg.agents.enabledRunners = enabledRunners;
  return cfg;
};

describe('an office from before agents could be turned off', () => {
  it('counts every agent as on until the list is set', () => {
    assert.deepEqual(runnerSettings(config()).enabledRunners, ['claude', 'acp', 'copilot', 'codex']);
  });

  it('waits for every agent to answer before setting the list', () => {
    const cfg = config();
    assert.equal(adoptEnabledRunners(cfg, health(['claude'], ['codex'])), false);
    assert.equal(cfg.agents.enabledRunners, undefined);
    assert.deepEqual(onDisk(), {});
  });

  it('turns on the agents that passed, and the default even when it did not, once', () => {
    const cfg = config('copilot');
    assert.equal(adoptEnabledRunners(cfg, health(['claude', 'codex'])), true);
    assert.deepEqual(cfg.agents.enabledRunners, ['claude', 'copilot', 'codex']);
    assert.deepEqual(onDisk(), { agents: { enabledRunners: ['claude', 'copilot', 'codex'] } });

    // Set once: a later check that finds more does not turn anything else on.
    assert.equal(adoptEnabledRunners(cfg, health(['claude', 'acp', 'copilot', 'codex'])), false);
    assert.deepEqual(cfg.agents.enabledRunners, ['claude', 'copilot', 'codex']);
  });
});

describe('turning an agent on and off', () => {
  it('turns one off and saves only the list when the default stays', () => {
    const cfg = config('claude', ['claude', 'acp', 'codex']);
    const saved = setRunnerEnabled(cfg, 'acp', false, health(['claude', 'acp', 'codex']));
    assert.deepEqual(onOff(saved), { runner: 'claude', enabledRunners: ['claude', 'codex'] });
    assert.deepEqual(onDisk(), { agents: { enabledRunners: ['claude', 'codex'] } });
  });

  it('moves the default to another agent that is on and ready when the default is turned off', () => {
    const cfg = config('claude', ['claude', 'acp', 'codex']);
    // Cursor is on but signed out, so Codex gets it.
    const saved = setRunnerEnabled(cfg, 'claude', false, health(['claude', 'codex']));
    assert.deepEqual(onOff(saved), { runner: 'codex', enabledRunners: ['acp', 'codex'] });
    assert.equal(cfg.agents.runnerMode, 'codex');
    assert.deepEqual(onDisk(), { agents: { enabledRunners: ['acp', 'codex'], runnerMode: 'codex' } });
  });

  it('keeps the default when no other agent is ready, which leaves the hire panel empty', () => {
    const cfg = config('claude', ['claude', 'acp']);
    const saved = setRunnerEnabled(cfg, 'claude', false, health(['claude']));
    assert.deepEqual(onOff(saved), { runner: 'claude', enabledRunners: ['acp'] });
  });

  it('makes an agent turned on the default when the default is off', () => {
    const cfg = config('claude', []);
    assert.deepEqual(onOff(setRunnerEnabled(cfg, 'codex', true, health(['codex']))), { runner: 'codex', enabledRunners: ['codex'] });
  });

  it('turns on the agent picked as the default, as onboarding does', () => {
    const cfg = config('claude', ['claude']);
    assert.deepEqual(onOff(chooseRunner(cfg, 'copilot')), { runner: 'copilot', enabledRunners: ['claude', 'copilot'] });
    assert.deepEqual(onDisk(), { agents: { enabledRunners: ['claude', 'copilot'], runnerMode: 'copilot' } });
  });

  it('keeps the list over a restart', () => {
    setRunnerEnabled(config('claude', ['claude', 'acp', 'codex']), 'acp', false, health(['claude', 'acp', 'codex']));
    const reloaded = loadConfig();
    assert.deepEqual(onOff(runnerSettings(reloaded)), { runner: 'claude', enabledRunners: ['claude', 'codex'] });
  });
});

describe("each agent's model and effort for new hires", () => {
  it('starts Claude Code on Opus 5.5 and Cursor on Opus at medium effort, and the others on their own default', () => {
    const cfg = config();
    assert.deepEqual(runnerDefault(cfg, 'claude'), { model: 'claude-opus-5-5', effort: 'medium' });
    assert.deepEqual(runnerDefault(cfg, 'acp'), { model: 'opus', effort: 'medium' });
    assert.deepEqual(runnerDefault(cfg, 'print'), { model: 'opus', effort: 'medium' });
    for (const id of ['copilot', 'codex'] as const) {
      assert.deepEqual(runnerDefault(cfg, id), { model: null, effort: null });
    }
    assert.deepEqual(runnerSettings(cfg).workerDefaults, { permission: 'standard', model: 'claude-opus-5-5', effort: 'medium' });
  });

  it("keeps one agent's choice apart from the others', and reads a Claude Code Default as its built-in model and effort", () => {
    const cfg = config('codex');
    saveRunnerDefault(cfg, 'codex', { model: 'gpt-5.5', effort: 'high' });
    saveRunnerDefault(cfg, 'claude', { model: null, effort: null });
    assert.deepEqual(runnerDefault(cfg, 'codex'), { model: 'gpt-5.5', effort: 'high' });
    assert.deepEqual(runnerDefault(cfg, 'claude'), { model: 'claude-opus-5-5', effort: 'medium' });
    assert.deepEqual(runnerSettings(cfg).workerDefaults, { permission: 'standard', model: 'gpt-5.5', effort: 'high' });
    assert.deepEqual(onDisk().agents.runnerDefaults, { codex: { model: 'gpt-5.5', effort: 'high' }, claude: { model: null, effort: null } });
  });

  it("moves an older office's one model and effort to its default agent, once", () => {
    const cfg = config('copilot');
    cfg.agents.model = 'gpt-5.5';
    cfg.agents.effort = 'low';
    assert.equal(adoptRunnerDefaults(cfg), true);
    assert.deepEqual(runnerDefault(cfg, 'copilot'), { model: 'gpt-5.5', effort: 'low' });
    assert.deepEqual(runnerDefault(cfg, 'claude'), { model: 'claude-opus-5-5', effort: 'medium' });
    assert.equal(cfg.agents.model, null);
    assert.deepEqual(onDisk().agents, { model: null, effort: null, runnerDefaults: { copilot: { model: 'gpt-5.5', effort: 'low' } } });
    assert.equal(adoptRunnerDefaults(cfg), false);
  });

  it('leaves an office with nothing set alone', () => {
    assert.equal(adoptRunnerDefaults(config()), false);
    assert.deepEqual(onDisk(), {});
  });
});

describe('when workers compact their context', () => {
  it('starts at 65% for every agent', () => {
    const cfg = config();
    assert.deepEqual(runnerSettings(cfg).autoCompact, { percent: 65 });
    for (const mode of ['claude', 'acp', 'copilot', 'codex', 'print'] as const) assert.equal(autoCompactFor(cfg, mode), 65);
  });

  it("lets one agent have its own percent or its agent's default, and keeps it across a restart", () => {
    const cfg = config();
    saveAutoCompact(cfg, { percent: 50, perRunner: { codex: 80, acp: null } });
    assert.equal(autoCompactFor(cfg, 'claude'), 50);
    assert.equal(autoCompactFor(cfg, 'codex'), 80);
    assert.equal(autoCompactFor(cfg, 'acp'), null);
    assert.equal(autoCompactFor(cfg, 'print'), null);
    assert.deepEqual(onDisk().agents.autoCompact, { percent: 50, perRunner: { codex: 80, acp: null } });
    assert.deepEqual(loadConfig().agents.autoCompact, { percent: 50, perRunner: { codex: 80, acp: null } });
  });

  it("can be left to every agent's own default", () => {
    const cfg = config();
    saveAutoCompact(cfg, { percent: null });
    assert.equal(autoCompactFor(cfg, 'claude'), null);
    assert.deepEqual(onDisk().agents.autoCompact, { percent: null });
  });

  it('refuses a percent outside 30 to 90, and drops agents it does not know', () => {
    const cfg = config();
    for (const bad of [{ percent: 20 }, { percent: 95 }, { percent: '50' }, {}, { percent: 50, perRunner: { claude: 10 } }]) {
      assert.throws(() => saveAutoCompact(cfg, bad as never), /30 to 90/, JSON.stringify(bad));
    }
    assert.deepEqual(onDisk(), {});
    saveAutoCompact(cfg, { percent: 62.4, perRunner: { print: 40 } as never });
    assert.deepEqual(onDisk().agents.autoCompact, { percent: 62 });
  });
});

describe('the coding agent routes', () => {
  const token = 'test-token';
  const start = async (runners = health(['claude', 'codex'])) => {
    const cfg = config('claude', ['claude', 'codex']);
    cfg.port = 0;
    const bus = new EventBus();
    const events: ServerEvent[] = [];
    bus.subscribe((e) => events.push(e));
    const rechecked: RunnerChoice[] = [];
    let movedOff = 0;
    const app = await buildServer({
      cfg,
      repos: new Repositories(openDb(':memory:')),
      bus,
      game: {} as never,
      agents: { menuFor: () => CLAUDE_MODEL_MENU, fillSetup: <T>(setup: T) => setup, moveOffRunner: async () => void movedOff++, setReviewer: (reviewerRunner: never, reviewerModel: string) => void Object.assign(cfg.agents.review, { reviewerRunner, reviewerModel }) } as never,
      pollers: [],
      factory: {} as never,
      factoryPoller: {} as never,
      token,
      health: () => ({}) as never,
      runnerHealth: () => runners,
      recheckRunner: (id) => rechecked.push(id),
      refreshCliHealth: () => {},
    });
    const call = (method: 'POST' | 'PUT', url: string, body?: unknown) =>
      app.inject({
        method,
        url,
        headers: { [SESSION_HEADER]: token, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
        ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
      });
    return { app, cfg, call, events, rechecked, movedOff: () => movedOff };
  };

  it('turns the default off and tells every tab the new default', async () => {
    const { app, cfg, call, events, movedOff } = await start();
    try {
      const res = await call('PUT', '/api/settings/runners/claude', { enabled: false });
      assert.equal(res.statusCode, 200, res.body);
      // Pam moves off an agent turned off.
      assert.equal(movedOff(), 1);
      assert.deepEqual(onOff(res.json()), { runner: 'codex', enabledRunners: ['codex'] });
      assert.equal(cfg.agents.runnerMode, 'codex');
      const event = events.find((e) => e.type === 'runners');
      assert.deepEqual(event && onOff(event), { runner: 'codex', enabledRunners: ['codex'] });
      // The hire panel follows the new default's model and effort.
      assert.deepEqual(event?.type === 'runners' && event.workerDefaults, { permission: 'standard', model: null, effort: null });
    } finally {
      await app.close();
    }
  });

  it('refuses an unknown agent or a missing flag', async () => {
    const { app, call } = await start();
    try {
      assert.equal((await call('PUT', '/api/settings/runners/print', { enabled: true })).statusCode, 404);
      assert.equal((await call('PUT', '/api/settings/runners/acp', {})).statusCode, 400);
      assert.equal((await call('POST', '/api/runners/nope/check')).statusCode, 404);
    } finally {
      await app.close();
    }
  });

  it("saves the reviewers' agent and model, keeping the file's other review settings, and refuses bad ones", async () => {
    const { app, cfg, call } = await start();
    writeFileSync(file, JSON.stringify({ agents: { review: { maxConcurrent: 3 } } }));
    try {
      const res = await call('PUT', '/api/settings/reviewer', { runner: 'codex', model: ' gpt-6-luna ' });
      assert.equal(res.statusCode, 200, res.body);
      assert.deepEqual(res.json(), { runner: 'codex', model: 'gpt-6-luna' });
      assert.equal(cfg.agents.review.reviewerRunner, 'codex');
      assert.equal(cfg.agents.review.reviewerModel, 'gpt-6-luna');
      assert.deepEqual(onDisk().agents.review, { maxConcurrent: 3, reviewerRunner: 'codex', reviewerModel: 'gpt-6-luna' });
      // No model lets the office pick one.
      assert.deepEqual((await call('PUT', '/api/settings/reviewer', { runner: 'different' })).json(), { runner: 'different', model: '' });

      assert.equal((await call('PUT', '/api/settings/reviewer', { runner: 'print' })).statusCode, 400);
      assert.equal((await call('PUT', '/api/settings/reviewer', {})).statusCode, 400);
      assert.equal((await call('PUT', '/api/settings/reviewer', { runner: 'claude', model: 5 })).statusCode, 400);
      assert.equal((await call('PUT', '/api/settings/reviewer', { runner: 'claude', model: null })).statusCode, 400);
      assert.equal((await call('PUT', '/api/settings/reviewer', { runner: 'same', model: 'opus' })).statusCode, 400);
      assert.equal((await call('PUT', '/api/settings/reviewer', { runner: 'different', model: 'opus' })).statusCode, 400);
      assert.deepEqual(onDisk().agents.review, { maxConcurrent: 3, reviewerRunner: 'different', reviewerModel: '' });
    } finally {
      await app.close();
    }
  });

  it('checks one agent again', async () => {
    const { app, call, rechecked } = await start();
    try {
      const res = await call('POST', '/api/runners/acp/check');
      assert.equal(res.statusCode, 200, res.body);
      assert.deepEqual(rechecked, ['acp']);
    } finally {
      await app.close();
    }
  });

  it('asks an agent turned on for its models, for its dropdowns', async () => {
    const { app, call, rechecked } = await start();
    try {
      assert.equal((await call('PUT', '/api/settings/runners/copilot', { enabled: true })).statusCode, 200);
      assert.deepEqual(rechecked, ['copilot']);
    } finally {
      await app.close();
    }
  });

  it("saves one agent's model and effort and tells every tab", async () => {
    const { app, cfg, call, events } = await start();
    try {
      const res = await call('PUT', '/api/settings/runners/claude/defaults', { model: 'sonnet', effort: 'high' });
      assert.equal(res.statusCode, 200, res.body);
      assert.deepEqual(res.json().runnerDefaults.claude, { model: 'sonnet', effort: 'high' });
      assert.deepEqual(res.json().workerDefaults, { permission: 'standard', model: 'sonnet', effort: 'high' });
      assert.deepEqual(cfg.agents.runnerDefaults?.claude, { model: 'sonnet', effort: 'high' });
      assert.deepEqual(onDisk().agents.runnerDefaults, { claude: { model: 'sonnet', effort: 'high' } });
      const event = events.find((e) => e.type === 'runners');
      assert.deepEqual(event?.type === 'runners' && event.runnerDefaults.claude, { model: 'sonnet', effort: 'high' });

      assert.equal((await call('PUT', '/api/settings/runners/claude/defaults', { effort: 'huge' })).statusCode, 400);
      assert.equal((await call('PUT', '/api/settings/runners/print/defaults', { model: null })).statusCode, 404);
    } finally {
      await app.close();
    }
  });

  it('saves when workers compact and tells every tab, refusing a bad percent', async () => {
    const { app, cfg, call, events } = await start();
    try {
      const res = await call('PUT', '/api/settings/auto-compact', { percent: 55, perRunner: { claude: 70 } });
      assert.equal(res.statusCode, 200, res.body);
      assert.deepEqual(res.json().autoCompact, { percent: 55, perRunner: { claude: 70 } });
      assert.equal(autoCompactFor(cfg, 'claude'), 70);
      const event = events.find((e) => e.type === 'runners');
      assert.deepEqual(event?.type === 'runners' && event.autoCompact, { percent: 55, perRunner: { claude: 70 } });
      assert.equal((await call('PUT', '/api/settings/auto-compact', { percent: 99 })).statusCode, 400);
    } finally {
      await app.close();
    }
  });

  it('turns on the agent chosen as the default', async () => {
    const { app, call } = await start();
    try {
      const res = await call('PUT', '/api/settings/runner', { mode: 'acp' });
      const body = res.json();
      assert.equal(body.mode, 'acp');
      assert.deepEqual(body.enabledRunners, ['claude', 'acp', 'codex']);
    } finally {
      await app.close();
    }
  });
});

class FakeRunner extends BaseRunner {
  constructor(readonly mode: RunnerMode, opts: { worktreePath: string }) {
    super(opts);
  }
  override async start(): Promise<void> {
    this._started = true;
  }
  override async prompt(): Promise<void> {}
  override async cancel(): Promise<void> {}
  override async dispose(): Promise<void> {}
  override async answerPermission(): Promise<void> {}
  override async answerQuestion(): Promise<void> {}
}

describe('an agent that is turned off', () => {
  const office = () => {
    const cfg = config('claude', ['claude', 'codex']);
    const manager = new AgentManager(cfg, new Repositories(openDb(':memory:')), {} as never, new EventBus(), { onHire() {} } as never);
    manager['makeRunner'] = (record: Agent) => new FakeRunner(record.runnerMode, { worktreePath: home });
    return { cfg, manager };
  };

  it('is refused at hire', async () => {
    const { manager } = office();
    await assert.rejects(manager.hire({ task: 'x', kind: 'research', runner: 'copilot' }), /Copilot is turned off/);
    assert.equal((await manager.hire({ task: 'y', kind: 'research', runner: 'codex' })).runnerMode, 'codex');
  });

  it('is refused for a hire on the default once the default is off', async () => {
    const { cfg, manager } = office();
    cfg.agents.enabledRunners = ['codex'];
    await assert.rejects(manager.hire({ task: 'x', kind: 'research' }), /Claude Code is turned off/);
  });

  it('is refused when switching a worker to it, but a worker can stay on its own', async () => {
    const { cfg, manager } = office();
    const agent = await manager.hire({ task: 'x', kind: 'research' });
    manager['live'].get(agent.id)!.record.status = 'idle';
    await assert.rejects(manager.switchRunner(agent.id, 'acp'), /Cursor is turned off/);
    cfg.agents.enabledRunners = ['codex'];
    assert.equal((await manager.switchRunner(agent.id, 'claude')).runnerMode, 'claude');
    assert.equal((await manager.switchRunner(agent.id, 'codex')).runnerMode, 'codex');
  });
});
