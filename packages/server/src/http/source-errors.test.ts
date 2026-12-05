import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

// The state folder is read once on import, so these tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-source-errors-'));
process.env.AGENT_OFFICE_HOME = home;
delete process.env.AGENT_OFFICE_CONFIG;

const { EventBus } = await import('../bus.js');
const { DEFAULT_CONFIG } = await import('../config.js');
const { openDb, Repositories } = await import('../db/index.js');
const { buildServer } = await import('./server.js');
const { SESSION_HEADER } = await import('../session.js');

after(() => rmSync(home, { recursive: true, force: true }));

describe('a tracker that cannot be reached, from Settings', () => {
  it('says why its repos could not be listed, not "fetch failed"', async () => {
    const certificate = Object.assign(new Error('unable to get local issuer certificate'), { code: 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY' });
    const source = {
      id: 'github',
      name: 'GitHub Issues',
      host: () => 'api.github.com',
      searchProjects: async () => {
        throw new TypeError('fetch failed', { cause: certificate });
      },
    };
    const token = 'test-token';
    const cfg = structuredClone(DEFAULT_CONFIG);
    // Any free port: the default is the real office's.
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
      trackers: { get: () => ({ source }), all: () => [] } as never,
      token,
      health: () => ({}) as never,
      refreshCliHealth: () => {},
    });
    try {
      const res = await app.inject({ method: 'GET', url: '/api/trackers/github/projects?q=', headers: { [SESSION_HEADER]: token } });
      assert.equal(res.statusCode, 400);
      assert.match(res.json().error, /^Couldn't verify api\.github\.com's certificate \(UNABLE_TO_GET_ISSUER_CERT_LOCALLY\)/);
    } finally {
      await app.close();
    }
  });
});
