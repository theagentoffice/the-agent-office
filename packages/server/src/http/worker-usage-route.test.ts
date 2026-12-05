import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { WorkerUsage } from '../protocol.js';

// The config and the Toolkit are in the state folder, so the tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-worker-usage-route-'));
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

async function office() {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.port = 0;
  cfg.repos = { ...cfg.repos, default: null, byProject: {}, known: [], roots: [] };
  cfg.personas = [{ id: 'planner', name: 'Planner', permission: 'standard', model: null, effort: null, look: DEFAULT_CONFIG.personas[0]!.look, instructions: 'You plan.' }];
  forgetRepoCache();
  const db = openDb(':memory:');
  const repos = new Repositories(db);
  const hire = (id: string, pam = false) =>
    db.prepare(
      `INSERT INTO agents (id, ticket_key, name, desk_index, status, repo_path, worktree_path, branch, created_at, built_in_pam)
       VALUES (?, ?, ?, 0, 'idle', '', '/tmp/w', '', '2026-11-05T00:00:00.000Z', ?)`,
    ).run(id, id, id, pam ? 1 : 0);
  const token = 'test-token';
  const app = await buildServer({
    cfg,
    repos,
    bus: new EventBus(),
    game: {} as never,
    agents: { modelMenu: { models: [], efforts: [] } } as never,
    pollers: [],
    factory: {} as never,
    factoryPoller: {} as never,
    token,
    health: () => ({}) as never,
  });
  const usage = (id: string) => app.inject({ method: 'GET', url: `/api/agents/${id}/usage`, headers: { [SESSION_HEADER]: token } });
  return { app, repos, hire, usage };
}

describe("a worker's usage over HTTP", () => {
  it("lists the worker's own Toolkit items, named, and the lessons it read and saved", async () => {
    const { app, repos, hire, usage } = await office();
    hire('ada');
    hire('bea');
    const read = await repos.memory.save('/r', { lesson: 'Read me' }, 'user');
    const saved = await repos.memory.save('/r', { lesson: 'Saved by Ada' }, 'worker', { workerId: 'ada', workerName: 'Ada', ticketKey: 'ada' });
    await repos.memory.save('/r', { lesson: 'Saved by Bea' }, 'worker', { workerId: 'bea', workerName: 'Bea', ticketKey: 'bea' });
    repos.memory.recordUsage([read.id], 'ada', 'ada', 'brief');
    repos.memory.recordUsage([read.id], 'bea', 'bea', 'recall');
    repos.recordWorkerToolkitUse('ada', 'skill', 'web/create-pr');
    repos.recordWorkerToolkitUse('ada', 'skill', 'web/create-pr');
    repos.recordWorkerToolkitUse('ada', 'agent', 'planner');
    repos.recordWorkerToolkitUse('ada', 'agent', 'web/terraform-reviewer');
    repos.recordWorkerToolkitUse('ada', 'mcp', 'global/postgres');
    repos.recordWorkerToolkitUse('bea', 'skill', 'review');

    const res = await usage('ada');
    assert.equal(res.statusCode, 200, res.body);
    const body = res.json() as WorkerUsage;
    // Most used first; the rest were used once each.
    assert.deepEqual(body.toolkit[0], { ...body.toolkit[0], kind: 'skill', itemKey: 'web/create-pr', name: 'create-pr', count: 2 });
    assert.deepEqual(
      body.toolkit.slice(1).map((t) => [t.kind, t.itemKey, t.name, t.count]).sort(),
      [
        ['agent', 'planner', 'Planner', 1],
        ['agent', 'web/terraform-reviewer', 'Terraform Reviewer', 1],
        ['mcp', 'global/postgres', 'postgres', 1],
      ],
    );
    assert.deepEqual(body.memoriesUsed.map((m) => [m.id, m.how]), [[read.id, 'brief']]);
    assert.deepEqual(body.memoriesAdded.map((m) => [m.id, m.lesson]), [[saved.id, 'Saved by Ada']]);
    await app.close();
  });

  it("lists Pam's too, and has nothing for a worker it does not know", async () => {
    const { app, repos, hire, usage } = await office();
    hire('pam', true);
    repos.recordWorkerToolkitUse('pam', 'skill', 'create-pr');

    const pam = await usage('pam');
    assert.equal(pam.statusCode, 200);
    assert.deepEqual((pam.json() as WorkerUsage).toolkit.map((t) => [t.itemKey, t.count]), [['create-pr', 1]]);
    assert.equal((await usage('nobody')).statusCode, 404);
    await app.close();
  });
});
