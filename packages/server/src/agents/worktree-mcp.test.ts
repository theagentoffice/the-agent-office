import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

// The session token lives in the state folder, which is read once on import, so these tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-worktree-mcp-'));
process.env.AGENT_OFFICE_HOME = home;
delete process.env.AGENT_OFFICE_CONFIG;

const { EventBus } = await import('../bus.js');
const { DEFAULT_CONFIG } = await import('../config.js');
const { openDb, Repositories } = await import('../db/index.js');
const { AgentManager } = await import('./manager.js');
const { SESSION_HEADER, ensureSessionToken } = await import('../session.js');

after(() => rmSync(home, { recursive: true, force: true }));

/** What a Cursor or print worker's worktree is told about 8090, with the office's 8090 on or off. */
function written(factoryOn: boolean, projectId: string | null = 'p1'): Record<string, { url: string; headers: Record<string, string> }> {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.port = 4399;
  cfg.factory = { ...cfg.factory, enabled: factoryOn, mcpUrl: 'https://api.factory.8090.dev/v3/mcp/org/00000000-0000-4000-8000-0000000000aa', projectId };
  const manager = new AgentManager(cfg, new Repositories(openDb(':memory:')), {} as never, new EventBus(), {} as never);
  const worktree = mkdtempSync(join(home, 'wt-'));
  manager['writeMcpConfig']({ id: 'a-ada', runnerMode: 'acp' } as never, worktree);
  return JSON.parse(readFileSync(join(worktree, '.cursor', 'mcp.json'), 'utf8')).mcpServers;
}

describe('8090 in a Cursor or print worker\'s worktree (ASK-318)', () => {
  it('goes through the office, which runs a call naming no project in the picked one', () => {
    const factory = written(true)['software-factory'];
    assert.equal(factory?.url, 'http://127.0.0.1:4399/api/mcp/8090');
    assert.deepEqual(factory?.headers, { [SESSION_HEADER]: ensureSessionToken() });
  });

  it('is left out while the office has no 8090 connection to lend', () => {
    assert.equal(written(false)['software-factory'], undefined);
  });

  it('is left out between signing in to 8090 and picking a project', () => {
    assert.equal(written(true, null)['software-factory'], undefined);
  });
});
