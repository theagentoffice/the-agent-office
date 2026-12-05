import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { belowCompact, compactDue, isRestartPrompt, restartPrompt } from './compact.js';

describe('the compact threshold', () => {
  it('counts a report with no window as under it, so a crossing is never held open by it', () => {
    assert.equal(belowCompact({ used: 10, size: 0 }, 65), true);
    assert.equal(compactDue({ used: 10, size: 0 }, 65, 'acp'), false);
  });

  it('is reached at the percent, or ten points past it for an agent that compacts by itself', () => {
    assert.equal(compactDue({ used: 130_000, size: 200_000 }, 65, 'acp'), true);
    assert.equal(compactDue({ used: 140_000, size: 200_000 }, 65, 'claude'), false);
    assert.equal(compactDue({ used: 150_000, size: 200_000 }, 65, 'codex'), true);
    assert.equal(belowCompact({ used: 120_000, size: 200_000 }, 65), true);
  });
});

describe('a restart prompt', () => {
  it('is told apart from the ticket brief it starts with', () => {
    assert.equal(isRestartPrompt(restartPrompt('Ticket ASK-1', 'Done: x')), true);
    assert.equal(isRestartPrompt(restartPrompt(null, 'Done: x')), true);
    assert.equal(isRestartPrompt('Ticket ASK-1'), false);
  });
});
