import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { Agent, RunnerMode } from '../protocol.js';

// A hire writes notes into the state folder, which is read once on import, so these tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-hire-runner-'));
process.env.AGENT_OFFICE_HOME = home;
delete process.env.AGENT_OFFICE_CONFIG;
const { EventBus } = await import('../bus.js');
const { DEFAULT_CONFIG } = await import('../config.js');
const { openDb, Repositories } = await import('../db/index.js');
const { AgentManager } = await import('./manager.js');
const { BaseRunner } = await import('./runner.js');

after(() => rmSync(home, { recursive: true, force: true }));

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

function office() {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.agents.runnerMode = 'claude';
  const manager = new AgentManager(cfg, new Repositories(openDb(':memory:')), {} as never, new EventBus(), { onHire() {} } as never);
  const made: RunnerMode[] = [];
  manager['makeRunner'] = (record: Agent) => {
    made.push(record.runnerMode);
    return new FakeRunner(record.runnerMode, { worktreePath: home });
  };
  return { manager, made, cfg };
}

describe('a hire on a runner of its own (issue #157)', () => {
  it('seats the worker on the runner asked for, not the one in Settings', async () => {
    const { manager, made } = office();
    const agent = await manager.hire({ task: 'Design an office', kind: 'research', runner: 'codex' });
    assert.equal(agent.runnerMode, 'codex');
    assert.deepEqual(made, ['codex']);
  });

  it('falls back to the runner in Settings', async () => {
    const { manager, made } = office();
    const agent = await manager.hire({ task: 'Look into this', kind: 'research' });
    assert.equal(agent.runnerMode, 'claude');
    assert.deepEqual(made, ['claude']);
  });

  it('refuses a runner the office does not have', async () => {
    const { manager } = office();
    await assert.rejects(manager.hire({ task: 'x', kind: 'research', runner: 'print' as never }), /runner must be claude, acp, copilot or codex/);
  });
});

describe('Discuss on a hire', () => {
  it('holds an Ask hired with Discuss for the user, even in full auto', async () => {
    const { manager, cfg } = office();
    cfg.agents.autoApprove = true;
    const agent = await manager.hire({ task: 'Look into this', kind: 'research', discuss: true });
    assert.equal(agent.discuss, true);
    assert.equal(manager['autoStarts'](manager['live'].get(agent.id)!), false);
  });

  it('holds a plain Ask for its start-work card too, even in full auto (ASK-243)', async () => {
    const { manager, cfg } = office();
    cfg.agents.autoApprove = true;
    const agent = await manager.hire({ task: 'Look into this', kind: 'research', permission: 'auto' });
    assert.equal(agent.discuss, undefined);
    assert.equal(manager['autoStarts'](manager['live'].get(agent.id)!), false);
  });
});
