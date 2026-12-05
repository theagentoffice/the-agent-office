import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { it } from 'node:test';

const ui = fileURLToPath(new URL('..', import.meta.url));
const serverBuilt = existsSync(new URL('../../server/dist/index.js', import.meta.url));

it('a screen-test run passes while another run holds the old fixed address', { skip: !serverBuilt && 'build the server first' }, async () => {
  const other = createServer();
  await new Promise<void>((resolve) => other.once('error', () => resolve()).listen(4351, '127.0.0.1', resolve));
  try {
    const run = spawnSync(
      'npx',
      ['playwright', 'test', '-c', 'e2e/playwright.config.ts', 'e2e/api-refusals.spec.ts', '-g', 'a wrong session token is refused'],
      { cwd: ui, encoding: 'utf8' },
    );
    assert.equal(run.status, 0, run.stdout + run.stderr);
  } finally {
    other.close();
  }
});
