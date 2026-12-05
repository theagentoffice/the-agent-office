import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';

const home = mkdtempSync(join(tmpdir(), 'agent-office-linear-worker-tools-'));
process.env.AGENT_OFFICE_HOME = home;
delete process.env.AGENT_OFFICE_CONFIG;
const { DEFAULT_CONFIG } = await import('../../config.js');
const { LinearSource } = await import('./linear-source.js');
const { linearAuth } = await import('./connect.js');

after(() => rmSync(home, { recursive: true, force: true }));

function source(enabled: boolean, tracker: 'jira' | 'linear' | 'github') {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.linear = { ...cfg.linear, enabled };
  cfg.tracker = tracker;
  return { cfg, source: new LinearSource(cfg) };
}

describe('Linear tools for workers', () => {
  beforeEach(() => {
    linearAuth(DEFAULT_CONFIG).invalidateCredentials('all');
  });

  it('are given when Linear is switched on and signed in, whichever tracker is the main one', () => {
    const { cfg, source: s } = source(true, 'github');
    linearAuth(cfg).saveTokens({ access_token: 'tok', token_type: 'Bearer' });
    assert.ok(s.workerTools());
  });

  it('are not given when Linear is switched off', () => {
    const { cfg, source: s } = source(false, 'linear');
    linearAuth(cfg).saveTokens({ access_token: 'tok', token_type: 'Bearer' });
    assert.equal(s.workerTools(), null);
  });

  it('are not given when Linear is switched on but not signed in', () => {
    assert.equal(source(true, 'linear').source.workerTools(), null);
  });
});
