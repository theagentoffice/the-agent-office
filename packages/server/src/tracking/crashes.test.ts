import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { CRASH_FILE, noteCrash, stackFrames, takeCrashes } from './crashes.js';

const dir = mkdtempSync(join(tmpdir(), 'agent-office-crashes-'));
after(() => rmSync(dir, { recursive: true, force: true }));

const none = { signature: null, fingerprint: null, frames: [] };

/** An uncaught error as Node throws it, with paths in its message and stack. */
function crash(): Error {
  const err = new TypeError("Cannot read properties of undefined (reading 'name') in /Users/dana/code/acme/src/index.ts");
  err.stack = [
    `${err.name}: ${err.message}`,
    '    at AgentManager.fail (/Users/dana/.agent-office/app/server/dist/agents/manager.js:4512:9)',
    '    at /Users/dana/.agent-office/app/server/dist/agents/manager.js:4023:14',
    '    at async Object.<anonymous> (/Users/dana/app/index.js:1:1)',
    '    at new Runner (/Users/dana/app/runner.js:2:2)',
    '    at process.processTicksAndRejections (node:internal/process/task_queues:95:5)',
  ].join('\n');
  return err;
}

describe('pending crashes', () => {
  it('hands over each crash once, by process and time when there is no error', () => {
    noteCrash(dir, 'server', new Date('2026-11-10T10:00:00Z'));
    noteCrash(dir, 'main', new Date('2026-11-10T11:00:00Z'));
    assert.deepEqual(takeCrashes(dir), [
      { process: 'server', at: '2026-11-10T10:00:00.000Z', ...none },
      { process: 'main', at: '2026-11-10T11:00:00.000Z', ...none },
    ]);
    assert.deepEqual(takeCrashes(dir), []);
  });

  it('keeps the error’s first line, scrubbed, and its top three function names, never a path', () => {
    noteCrash(dir, 'server', new Date('2026-11-10T10:00:00Z'), crash());
    const [taken] = takeCrashes(dir, { names: ['acme'] });
    assert.equal(taken?.signature, 'TypeError: Cannot read properties of undefined (reading <text>) in <path>');
    assert.match(taken?.fingerprint ?? '', /^[0-9a-f]{8}$/);
    assert.deepEqual(taken?.frames, ['AgentManager.fail', 'Object.<anonymous>', 'Runner']);
    assert.equal(JSON.stringify(taken).includes('dana'), false);
  });

  it('makes no signature when the saved secrets could not be read', () => {
    noteCrash(dir, 'server', new Date('2026-11-10T10:00:00Z'), crash());
    assert.deepEqual(takeCrashes(dir, null)[0]?.signature, null);
  });

  it('reads the desktop app’s line, and drops frames that are not function names', () => {
    appendFileSync(join(dir, CRASH_FILE), `${JSON.stringify({ process: 'main', at: '2026-11-10T10:00:00Z', error: 'Error: ENOENT, open /Users/me/x', frames: ['createWindow', '/Users/me/x.js', 'a b'] })}\n`);
    const [taken] = takeCrashes(dir);
    assert.equal(taken?.process, 'main');
    assert.equal(taken?.signature, 'Error: ENOENT, open <path>');
    assert.deepEqual(taken?.frames, ['createWindow']);
  });

  it('skips a line cut short, an unknown process and anything extra', () => {
    appendFileSync(join(dir, CRASH_FILE), [
      '{"process":"server","at":"2026-11-10T10:00:00Z","stack":"at /Users/me/acme"}',
      '{"process":"renderer","at":"2026-11-10T10:00:00Z"}',
      '{"process":"main","at":"never"}',
      '{"process":"ma',
    ].join('\n'));
    assert.deepEqual(takeCrashes(dir), [{ process: 'server', at: '2026-11-10T10:00:00.000Z', ...none }]);
  });

  it('keeps at most the last 20', () => {
    for (let i = 0; i < 30; i++) noteCrash(dir, 'server', new Date(Date.UTC(2026, 10, 10, 0, i)));
    const crashes = takeCrashes(dir);
    assert.equal(crashes.length, 20);
    assert.equal(crashes[0]?.at, '2026-11-10T00:10:00.000Z');
  });

  it('reads function names from a stack, skipping frames without one', () => {
    assert.deepEqual(stackFrames(crash().stack), ['AgentManager.fail', 'Object.<anonymous>', 'Runner']);
    assert.deepEqual(stackFrames(undefined), []);
  });

  it('writes the first line on this machine only; the file is read back scrubbed', () => {
    noteCrash(dir, 'server', new Date('2026-11-10T10:00:00Z'), crash());
    assert.match(readFileSync(join(dir, CRASH_FILE), 'utf8'), /TypeError/);
    takeCrashes(dir);
  });
});
