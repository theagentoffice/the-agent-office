import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { ClassicStyle } from '../protocol.js';

// The config is in the state folder, so the tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-remote-style-'));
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

after(() => rmSync(home, { recursive: true, force: true }));

async function office() {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.port = 0;
  const told: ClassicStyle[] = [];
  const token = 'test-token';
  const app = await buildServer({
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
    remote: { setClassicStyle: (style: ClassicStyle) => void told.push(style) } as never,
  });
  const send = (payload: unknown, headers: Record<string, string> = { [SESSION_HEADER]: token }) => app.inject({ method: 'POST', url: '/api/remote/style', headers, payload: payload as object });
  return { send, told };
}

describe("the window's Classic style, for the phone", () => {
  it('hands the phone link the style picked', async () => {
    const { send, told } = await office();
    assert.deepEqual((await send({ style: 'ide' })).json(), { ok: true });
    assert.deepEqual((await send({ style: 'standard' })).json(), { ok: true });
    assert.deepEqual(told, ['ide', 'standard']);
  });

  it('turns away a style it does not know, and a caller without the session token', async () => {
    const { send, told } = await office();
    for (const payload of [{}, { style: 'IDE' }, { style: 'office' }, { style: 1 }]) {
      const res = await send(payload);
      assert.equal(res.statusCode, 400, JSON.stringify(payload));
      assert.deepEqual(res.json(), { error: 'Send a Classic style: standard or ide.' });
    }
    assert.equal((await send({ style: 'ide' }, {})).statusCode, 401);
    assert.deepEqual(told, []);
  });
});
