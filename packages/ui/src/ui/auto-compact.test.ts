import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withOverride } from './auto-compact.js';

describe("an agent's own auto-compact", () => {
  it("sets a percent or the agent's default, and goes back to the office's", () => {
    const set = withOverride({ percent: 65 }, 'codex', 80);
    assert.deepEqual(set, { percent: 65, perRunner: { codex: 80 } });
    assert.deepEqual(withOverride(set, 'claude', null), { percent: 65, perRunner: { codex: 80, claude: null } });
    assert.deepEqual(withOverride(set, 'codex', undefined), { percent: 65 });
  });
});
