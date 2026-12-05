import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

const here = dirname(fileURLToPath(import.meta.url));

/** What a fresh process makes of AGENT_OFFICE_HOME, since both folders are read once on import. */
function startedWith(home: string): { stateDir: string; configPath: string; token: string } {
  const script = `
    const { STATE_DIR, configPath } = await import(${JSON.stringify(join(here, 'config.ts'))});
    const { ensureSessionToken } = await import(${JSON.stringify(join(here, 'session.ts'))});
    console.log(JSON.stringify({ stateDir: STATE_DIR, configPath: configPath(), token: ensureSessionToken() }));
  `;
  const out = execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
    env: { ...process.env, AGENT_OFFICE_HOME: home, AGENT_OFFICE_CONFIG: '' },
    encoding: 'utf8',
  });
  return JSON.parse(out.trim().split('\n').at(-1)!);
}

describe('a second office', () => {
  it('keeps its config, database and session token in AGENT_OFFICE_HOME', () => {
    const home = mkdtempSync(join(tmpdir(), 'ao-home-'));
    try {
      const office = startedWith(home);
      assert.equal(office.stateDir, home);
      assert.equal(office.configPath, join(home, 'config.json'));
      assert.equal(readFileSync(join(home, 'session-token'), 'utf8').trim(), office.token);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
