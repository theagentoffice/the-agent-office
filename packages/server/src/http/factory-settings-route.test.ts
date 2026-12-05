import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

// The state folder is read once on import, so these tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-factory-settings-'));
process.env.AGENT_OFFICE_HOME = home;
delete process.env.AGENT_OFFICE_CONFIG;

const { EventBus } = await import('../bus.js');
const { DEFAULT_CONFIG } = await import('../config.js');
const { openDb, Repositories } = await import('../db/index.js');
const { buildServer } = await import('./server.js');
const { SESSION_HEADER } = await import('../session.js');

after(() => {
  delete process.env.AGENT_OFFICE_8090_TOKEN;
  rmSync(home, { recursive: true, force: true });
});

const ORG = 'https://api.factory.8090.dev/v3/mcp/org/00000000-0000-4000-8000-0000000000aa';
const PROJECT = { id: '00000000-0000-4000-8000-0000000000bb', name: 'Corp Flow' };
const token = 'test-token';

async function office(factory: Partial<typeof DEFAULT_CONFIG.factory> = {}) {
  const cfg = structuredClone(DEFAULT_CONFIG);
  // Any free port: the default is the real office's.
  cfg.port = 0;
  cfg.factory = { ...cfg.factory, ...factory };
  const polled: boolean[] = [];
  const app = await buildServer({
    cfg,
    repos: new Repositories(openDb(':memory:')),
    bus: new EventBus(),
    game: {} as never,
    agents: {} as never,
    pollers: [],
    factory: { reset: async () => undefined, listProjects: async () => [PROJECT] } as never,
    factoryPoller: { setEnabled: async (on: boolean) => void polled.push(on) } as never,
    trackers: { get: () => null, all: () => [] } as never,
    token,
    health: () => ({}) as never,
    refreshCliHealth: () => {},
  });
  const put = (body: unknown) =>
    app.inject({ method: 'PUT', url: '/api/settings/factory', headers: { [SESSION_HEADER]: token }, payload: body as object });
  return { app, cfg, polled, put };
}

describe('8090 settings, on the organization connection (ASK-318)', () => {
  it('saves an organization address, and starts the project over until Connect', async () => {
    const { app, cfg, polled, put } = await office({ enabled: true, projectId: 'old', projectName: 'Old' });
    try {
      const res = await put({ mcpUrl: `  ${ORG}/ ` });
      assert.equal(res.statusCode, 200);
      assert.deepEqual(res.json(), { enabled: false, connected: false, mcpUrl: ORG, project: null });
      assert.deepEqual([cfg.factory.mcpUrl, cfg.factory.projectId, cfg.factory.enabled], [ORG, null, false]);
      assert.deepEqual(polled, [false], 'the old project\'s work orders leave the board');
    } finally {
      await app.close();
    }
  });

  it('says a static 8090 token connects as soon as the address is saved, so Settings skips the browser sign-in', async () => {
    const { app, cfg, put } = await office();
    process.env.AGENT_OFFICE_8090_TOKEN = 'dummy';
    try {
      const saved = await put({ mcpUrl: ORG });
      assert.deepEqual(saved.json(), { enabled: false, connected: true, mcpUrl: ORG, project: null });
      assert.equal((await put({ enabled: true })).statusCode, 200);
      assert.equal(cfg.factory.enabled, true);
      const listed = await app.inject({ method: 'GET', url: '/api/sources/8090/projects', headers: { [SESSION_HEADER]: token } });
      assert.deepEqual(listed.json(), { projects: [PROJECT] });
    } finally {
      delete process.env.AGENT_OFFICE_8090_TOKEN;
      await app.close();
    }
  });

  it('turns down the old project connection and anything not from 8090', async () => {
    const { app, cfg, put } = await office();
    try {
      for (const mcpUrl of ['https://api.factory.8090.dev/v2/mcp', 'https://evil.example/v3/mcp/org/00000000-0000-4000-8000-0000000000aa', 42]) {
        const res = await put({ mcpUrl });
        assert.equal(res.statusCode, 400, String(mcpUrl));
        assert.match(res.json().error, /not an 8090 organization address/);
      }
      assert.equal(cfg.factory.mcpUrl, '');
    } finally {
      await app.close();
    }
  });

  it('lists projects only once connected, and saves one of them', async () => {
    const { app, cfg, polled, put } = await office({ enabled: true, mcpUrl: ORG });
    try {
      const before = await app.inject({ method: 'GET', url: '/api/sources/8090/projects', headers: { [SESSION_HEADER]: token } });
      assert.equal(before.statusCode, 409);

      process.env.AGENT_OFFICE_8090_TOKEN = 'dummy';
      const listed = await app.inject({ method: 'GET', url: '/api/sources/8090/projects', headers: { [SESSION_HEADER]: token } });
      assert.deepEqual(listed.json(), { projects: [PROJECT] });

      const saved = await put({ projectId: PROJECT.id });
      assert.equal(saved.statusCode, 200);
      assert.deepEqual(saved.json().project, PROJECT);
      assert.deepEqual([cfg.factory.projectId, cfg.factory.projectName], [PROJECT.id, PROJECT.name]);
      assert.deepEqual(polled, [false, true], 'the board starts over on the new project');
    } finally {
      delete process.env.AGENT_OFFICE_8090_TOKEN;
      await app.close();
    }
  });

  it('turns down a project the sign-in cannot use', async () => {
    const { app, cfg, put } = await office({ enabled: true, mcpUrl: ORG });
    try {
      assert.equal((await put({ projectId: '11111111-1111-4111-8111-111111111111' })).statusCode, 404);
      assert.equal((await put({ projectId: '' })).statusCode, 400);
      assert.equal(cfg.factory.projectId, null);
    } finally {
      await app.close();
    }
  });
});
