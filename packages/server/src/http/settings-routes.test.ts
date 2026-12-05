import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

// config.json is in the state folder, which is read once on import, so these tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-settings-routes-'));
process.env.AGENT_OFFICE_HOME = home;
delete process.env.AGENT_OFFICE_CONFIG;
const { EventBus } = await import('../bus.js');
const { DEFAULT_CONFIG } = await import('../config.js');
const { openDb, Repositories } = await import('../db/index.js');
const { buildServer } = await import('./server.js');
const { SESSION_HEADER } = await import('../session.js');
const { CLAUDE_MODEL_MENU } = await import('../protocol.js');

const token = 'test-token';
after(() => rmSync(home, { recursive: true, force: true }));

/** Each route the Settings cards and Pam's set_setting share, with a value it takes and one it refuses. */
const ROUTES: Array<[string, unknown, unknown]> = [
  ['/api/settings/editor', { editor: 'vscode' }, { editor: 'notepad' }],
  ['/api/settings/message-style', { style: 'plain' }, { style: 'loud' }],
  ['/api/settings/auto-approve', { enabled: true }, { enabled: 'yes' }],
  ['/api/settings/auto-review', { enabled: false }, { enabled: 'yes' }],
  ['/api/settings/review-before-pr', { enabled: false }, { enabled: 'yes' }],
  ['/api/settings/reviewer', { runner: 'different' }, { runner: 'nobody' }],
  ['/api/settings/pr-footer', { enabled: false }, { enabled: 'yes' }],
  ['/api/settings/auto-watch', { enabled: true }, { enabled: 'yes' }],
  ['/api/settings/voice', { enabled: true }, { enabled: 1 }],
  ['/api/settings/workers-sort', { sort: 'newest' }, { sort: 'alphabetical' }],
  ['/api/settings/runner', { mode: 'codex' }, { mode: 'gemini' }],
  ['/api/settings/runners/copilot', { enabled: true }, { enabled: 'yes' }],
  ['/api/settings/stepping-away', { enabled: true }, { enabled: 'yes' }],
];

describe('the settings routes Pam shares', () => {
  const start = async () => {
    const cfg = structuredClone(DEFAULT_CONFIG);
    cfg.port = 0;
    const noop = () => undefined;
    const app = await buildServer({
      cfg,
      repos: new Repositories(openDb(':memory:')),
      bus: new EventBus(),
      game: { state: () => ({}) } as never,
      // Just enough of the office for its setters and a snapshot.
      agents: {
        listAgents: () => [], listSpaces: () => [], listPrevious: () => [], limits: {}, queueView: () => [], reviewQueueView: () => [], modelMenu: CLAUDE_MODEL_MENU,
        setAutoApprove: noop, setAutoReview: noop, setReviewBeforePr: noop, setReviewer: noop, setPrFooter: noop, setAutoWatch: noop, moveOffRunner: async () => undefined,
        fillSetup: (setup: unknown) => setup, menuFor: () => CLAUDE_MODEL_MENU,
      } as never,
      pollers: [],
      factory: {} as never,
      factoryPoller: {} as never,
      token,
      health: () => ({}) as never,
    });
    const put = (url: string, body: unknown) =>
      app.inject({ method: 'PUT', url, headers: { [SESSION_HEADER]: token, 'content-type': 'application/json' }, payload: JSON.stringify(body) });
    return { app, put };
  };

  it('refuses a bad value as the caller’s mistake', async () => {
    const { app, put } = await start();
    try {
      for (const [url, , bad] of ROUTES) assert.equal((await put(url, bad)).statusCode, 400, url);
      assert.equal((await put('/api/settings/runners/claude/defaults', { effort: 'enormous' })).statusCode, 400);
    } finally {
      await app.close();
    }
  });

  it('turns Stepping away on with when, and off with null', async () => {
    const { app, put } = await start();
    writeFileSync(join(home, 'config.json'), '{}');
    try {
      const on = await put('/api/settings/stepping-away', { enabled: true });
      assert.equal(on.statusCode, 200);
      assert.ok(!Number.isNaN(Date.parse(on.json().since)));
      assert.deepEqual((await put('/api/settings/stepping-away', { enabled: false })).json(), { since: null });
      assert.equal((await put('/api/settings/stepping-away', {})).json().error, 'enabled must be true or false.');
    } finally {
      rmSync(join(home, 'config.json'), { force: true });
      await app.close();
    }
  });

  it('answers a config.json that cannot be saved as a server error, not a bad value', async () => {
    const { app, put } = await start();
    writeFileSync(join(home, 'config.json'), '{ not json');
    try {
      for (const [url, good] of ROUTES) {
        const res = await put(url, good);
        assert.equal(res.statusCode, 500, `${url} ${res.body}`);
        assert.match(res.json().message, /not valid JSON, so settings were not saved/, url);
      }
    } finally {
      rmSync(join(home, 'config.json'), { force: true });
      await app.close();
    }
  });
});
