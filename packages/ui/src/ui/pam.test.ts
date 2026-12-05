import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AgentStatus } from '@shared';
import { countsAgainstHireLimit } from './tickets.js';
import { canFireWorker } from './worker.js';

describe('Pam in worker screens', () => {
  it('never consumes a hire slot, even while her runner is busy', () => {
    for (const status of ['starting', 'working', 'needs_you'] as AgentStatus[]) {
      assert.equal(countsAgainstHireLimit({ builtInPam: true, status }), false);
      assert.equal(countsAgainstHireLimit({ builtInPam: false, status }), true);
    }
  });

  it('never offers the Fire action', () => {
    assert.equal(canFireWorker({ builtInPam: true }, false), false);
    assert.equal(canFireWorker({ builtInPam: false }, false), true);
    assert.equal(canFireWorker({ builtInPam: false }, true), false);
  });
});
