import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { Persona, ToolkitUsageInfo } from '../protocol.js';

// Saving personas writes them to the tools' agents folders in the home folder,
// and the config and skills are in the state folder, so the tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-toolkit-usage-route-'));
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

async function office(personas: Array<Pick<Persona, 'id' | 'name'>>) {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.port = 0;
  cfg.repos = { ...cfg.repos, default: null, byProject: {}, known: [], roots: [] };
  cfg.personas = personas.map((p) => ({ ...p, permission: 'standard', model: null, effort: null, look: DEFAULT_CONFIG.personas[0]!.look, instructions: `You are ${p.name}.` }));
  forgetRepoCache();
  const repos = new Repositories(openDb(':memory:'));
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
  const headers = { [SESSION_HEADER]: token, 'content-type': 'application/json' };
  const usage = async () => {
    const res = await app.inject({ method: 'GET', url: '/api/toolkit/usage', headers: { [SESSION_HEADER]: token } });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { days: number; usage: ToolkitUsageInfo[] };
    assert.equal(body.days, 30);
    return Object.fromEntries(body.usage.map((u) => [`${u.kind}:${u.itemKey}`, u.count]));
  };
  return { app, cfg, repos, headers, usage };
}

describe('Toolkit usage over HTTP', () => {
  it("forgets a deleted persona's uses, and leaves the one that takes over its agent name its own", async () => {
    // Both go by "planner" in the tools; the second is numbered until the first is gone.
    const { app, cfg, repos, headers, usage } = await office([{ id: 'planner', name: 'Planner' }, { id: 'planner-2', name: 'Planner.' }]);
    repos.recordToolkitUse('agent', 'planner');
    repos.recordToolkitUse('agent', 'planner');
    repos.recordToolkitUse('agent', 'planner-2');
    repos.recordToolkitUse('skill', 'create-pr');

    const res = await app.inject({ method: 'PUT', url: '/api/settings/personas', headers, payload: JSON.stringify({ personas: [cfg.personas[1]] }) });
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(await usage(), { 'agent:planner-2': 1, 'skill:create-pr': 1 });

    // Renamed, it keeps its uses.
    const renamed = await app.inject({ method: 'PUT', url: '/api/settings/personas', headers, payload: JSON.stringify({ personas: [{ ...cfg.personas[0], name: 'Strategist' }] }) });
    assert.equal(renamed.statusCode, 200, renamed.body);
    assert.deepEqual(await usage(), { 'agent:planner-2': 1, 'skill:create-pr': 1 });
    await app.close();
  });

  it("forgets a deleted skill's uses, and only that skill's", async () => {
    const { app, repos, headers, usage } = await office([]);
    const made = await app.inject({ method: 'POST', url: '/api/skills', headers, payload: JSON.stringify({ id: 'create-pr', name: 'create-pr', description: 'Opens a PR', scope: 'global' }) });
    assert.equal(made.statusCode, 200, made.body);
    repos.recordToolkitUse('skill', 'create-pr');
    repos.recordToolkitUse('skill', 'web/create-pr');
    repos.recordToolkitUse('agent', 'create-pr');

    const res = await app.inject({ method: 'DELETE', url: '/api/skills/create-pr?scope=global', headers: { [SESSION_HEADER]: headers[SESSION_HEADER] } });
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(await usage(), { 'agent:create-pr': 1, 'skill:web/create-pr': 1 });
    await app.close();
  });
});
