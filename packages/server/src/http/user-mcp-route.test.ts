import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { McpServersInfo } from '../protocol.js';

// The MCP state and the user's tool configs are under these folders, so the tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-user-mcp-route-'));
process.env.HOME = home;
process.env.AGENT_OFFICE_HOME = join(home, '.agent-office');
delete process.env.AGENT_OFFICE_CONFIG;
const { EventBus } = await import('../bus.js');
const { DEFAULT_CONFIG } = await import('../config.js');
const { openDb, Repositories } = await import('../db/index.js');
const { buildServer } = await import('./server.js');
const { SESSION_HEADER } = await import('../session.js');

const token = 'test-token';
after(() => rmSync(home, { recursive: true, force: true }));

describe('MCP servers added in the office, over HTTP', () => {
  const start = async () => {
    const cfg = structuredClone(DEFAULT_CONFIG);
    cfg.port = 0;
    const app = await buildServer({
      cfg,
      repos: new Repositories(openDb(':memory:')),
      bus: new EventBus(),
      game: {} as never,
      agents: {} as never,
      pollers: [],
      factory: {} as never,
      factoryPoller: {} as never,
      token,
      health: () => ({}) as never,
    });
    return (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown) =>
      app.inject({
        method,
        url,
        headers: { [SESSION_HEADER]: token, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
        ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
      });
  };

  it('adds, edits, turns on and removes one', async () => {
    const call = await start();
    let res = await call('POST', '/api/user-mcp/added', { name: 'acme', url: 'https://mcp.acme.dev/mcp', headers: [{ name: 'X-Api-Key', value: 'acme-secret-1' }] });
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(res.json(), { ok: true, key: 'global/acme' });

    res = await call('PATCH', '/api/user-mcp/added', { key: 'global/acme', url: 'https://mcp.acme.dev/v2' });
    assert.equal(res.statusCode, 200, res.body);
    res = await call('PUT', '/api/user-mcp', { key: 'global/acme', on: true });
    assert.equal(res.statusCode, 200, res.body);

    res = await call('GET', '/api/user-mcp');
    assert.doesNotMatch(res.body, /acme-secret-1/);
    const acme = (res.json() as McpServersInfo).servers.find((s) => s.key === 'global/acme');
    assert.equal(acme?.added, true);
    assert.equal(acme?.on, true);
    assert.equal(acme?.url, 'https://mcp.acme.dev/v2');

    res = await call('DELETE', '/api/user-mcp/added?key=global%2Facme');
    assert.equal(res.statusCode, 200, res.body);
    assert.ok(!(await call('GET', '/api/user-mcp')).json().servers.some((s: { key: string }) => s.key === 'global/acme'));
  });

  it('turns away a body of the wrong shape before saving anything', async () => {
    const call = await start();
    const bad = async (method: 'POST' | 'PATCH', body: unknown, message: RegExp) => {
      const res = await call(method, '/api/user-mcp/added', body);
      assert.equal(res.statusCode, 400, res.body);
      assert.match(res.json().error, message);
    };
    await bad('POST', { name: 'x', url: 'https://x.test/mcp', headers: [], enabled: true }, /Unknown field: enabled/);
    await bad('POST', [], /as JSON/);
    await bad('POST', { name: 5, url: 'https://x.test/mcp' }, /name must be text/);
    await bad('POST', { name: 'x', url: 'https://x.test/mcp', headers: { A: '1' } }, /headers must be a list/);
    await bad('POST', { name: 'x', url: 'https://x.test/mcp', headers: [{ name: 'A', value: 1 }] }, /headers must be a list/);
    await bad('POST', { name: 'x', url: 'http://mcp.example.com', headers: [{ name: 'Authorization', value: 'Bearer t' }] }, /Use https:\/\//);
    await bad('PATCH', { name: 'y' }, /key is required/);
    await bad('PATCH', { key: 'global/x', on: true }, /Unknown field: on/);
    assert.equal((await call('GET', '/api/user-mcp')).json().servers.length, 0);

    const res = await call('POST', '/api/user-mcp/added', { name: 'local', url: 'http://localhost:7000/mcp' });
    assert.equal(res.statusCode, 200, res.body);
  });
});
