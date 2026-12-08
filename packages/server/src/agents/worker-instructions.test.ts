import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';

// Saving writes config.json, so these tests get their own.
const home = mkdtempSync(join(tmpdir(), 'ao-instructions-'));
const file = join(home, 'config.json');
process.env.AGENT_OFFICE_CONFIG = file;
const { DEFAULT_CONFIG } = await import('../config.js');
const { DISCUSS_STEP, START_STEP, houseRules, nextStep } = await import('../sources/work-source.js');
const { saveWorkerInstruction, workerInstructions } = await import('./worker-instructions.js');

after(() => {
  delete process.env.AGENT_OFFICE_CONFIG;
  rmSync(home, { recursive: true, force: true });
});

const saved = () => (JSON.parse(readFileSync(file, 'utf8')) as { agents?: Record<string, unknown> }).agents ?? {};
const ctx = { branch: null, baseBranch: 'develop', worktreePath: '/notes', repoPath: '/r', job: 'request' as const };

describe('worker instructions in Settings', () => {
  let cfg = structuredClone(DEFAULT_CONFIG);
  beforeEach(() => {
    cfg = structuredClone(DEFAULT_CONFIG);
    writeFileSync(file, '{}');
  });

  it('shows the defaults while nothing is saved, with the tags each may use', () => {
    const view = workerInstructions(cfg);
    assert.equal(view.discuss.text, DISCUSS_STEP);
    assert.equal(view.start.text, START_STEP);
    assert.deepEqual(view.discuss.tags, ['{job}', '{baseBranch}']);
    assert.equal(view.houseRules.text, DEFAULT_CONFIG.agents.standingInstructions.join('\n'));
    assert.deepEqual(view.houseRules.tags, []);
  });

  it("gives a Discuss hire the user's own text with its tags filled in", () => {
    saveWorkerInstruction(cfg, 'discuss', '  Read the {job}. Ask me one question at a time.\nBranch off {baseBranch}.  ');
    assert.equal(saved().discussInstructions, 'Read the {job}. Ask me one question at a time.\nBranch off {baseBranch}.');
    assert.equal(nextStep(cfg, { ...ctx, discuss: true }), 'Read the request. Ask me one question at a time.\nBranch off develop.');
    assert.equal(nextStep(cfg, ctx), nextStep(DEFAULT_CONFIG, ctx));
  });

  it("gives a normal hire the user's own text", () => {
    saveWorkerInstruction(cfg, 'start', 'Plan first, then work off {baseBranch}.');
    assert.equal(nextStep(cfg, ctx), 'Plan first, then work off develop.');
    assert.equal(nextStep(cfg, { ...ctx, discuss: true }), nextStep(DEFAULT_CONFIG, { ...ctx, discuss: true }));
  });

  it('puts the default back on reset, saving none so a later default still reaches it', () => {
    for (const reset of ['', '   ', undefined, null, DISCUSS_STEP]) {
      saveWorkerInstruction(cfg, 'discuss', 'Ask away.');
      saveWorkerInstruction(cfg, 'discuss', reset);
      assert.equal(cfg.agents.discussInstructions, undefined);
      assert.ok(!('discussInstructions' in saved()));
      assert.equal(workerInstructions(cfg).discuss.text, DISCUSS_STEP);
    }
  });

  it('saves house rules one per line, and empty puts the defaults back', () => {
    saveWorkerInstruction(cfg, 'houseRules', 'Ask one question at a time.\n\n  Never force push.  \n');
    assert.deepEqual(saved().standingInstructions, ['Ask one question at a time.', 'Never force push.']);
    assert.deepEqual(houseRules(cfg, '/r'), ['Ask one question at a time.', 'Never force push.', ...houseRules(DEFAULT_CONFIG, '/r').slice(-3)]);
    for (const reset of ['', DEFAULT_CONFIG.agents.standingInstructions.join('\n')]) {
      saveWorkerInstruction(cfg, 'houseRules', 'Never force push.');
      saveWorkerInstruction(cfg, 'houseRules', reset);
      assert.deepEqual(cfg.agents.standingInstructions, DEFAULT_CONFIG.agents.standingInstructions);
      // Saved as none, so a rule added to the defaults later still reaches this office.
      assert.ok(!('standingInstructions' in saved()));
    }
  });

  it('turns down an unknown tag, an unknown box and text that is not text, saving nothing', () => {
    assert.throws(() => saveWorkerInstruction(cfg, 'discuss', 'Read the {ticket} off {branch}.'), /\{ticket\}, \{branch\} are not tags/);
    assert.throws(() => saveWorkerInstruction(cfg, 'start', 'Off {base}.'), /\{base\} is not a tag the office fills in\. Use \{job\} or \{baseBranch\}/);
    assert.throws(() => saveWorkerInstruction(cfg, 'standup', 'Hi'), /no worker instruction called standup/);
    assert.throws(() => saveWorkerInstruction(cfg, 'start', 42), /text must be a string/);
    assert.deepEqual(saved(), {});
    assert.equal(cfg.agents.startInstructions, undefined);
  });
});
