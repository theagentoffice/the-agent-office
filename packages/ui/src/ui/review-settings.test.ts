import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Health, RunnerHealth } from '@shared';
import { reviewerAgentOptions, reviewerModelPicker, switchedReviewerModel } from './review-settings.js';

const ok: RunnerHealth = { status: 'ok', error: null, version: '1.0.0' };
const runners = (over: Partial<Health['runners']> = {}): Health['runners'] => ({ claude: ok, acp: ok, copilot: ok, codex: ok, ...over });

const codexMenu = {
  models: [{ value: 'gpt-6-astra', label: 'GPT-6 Astra' }, { value: 'gpt-6.1-sol', label: 'GPT-6.1 Sol' }, { value: 'gpt-6-luna', label: 'GPT-6 Luna' }],
  efforts: [],
};

const cursorMenu = {
  models: [
    { value: 'grok-4.7[fast=true]', label: 'Grok 4.7' },
    { value: 'claude-opus-5-5[context=300k]', label: 'Claude Opus 5.5' },
    { value: 'claude-opus-4-5[thinking=true]', label: 'Claude Opus 4.5' },
    { value: 'gpt-5.6-sol', label: 'GPT-5.6 Sol' },
    { value: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
  ],
  efforts: [],
};

describe('the reviewer agent choice', () => {
  it('offers six places, greying out agents that are off or not ready', () => {
    const options = reviewerAgentOptions(['claude', 'acp', 'codex'], runners({ codex: { status: 'error', error: 'Not signed in', version: null } }));
    assert.deepEqual(options.map((o) => [o.value, o.label, o.disabled]), [
      ['different', 'Different from the worker', false],
      ['same', 'Same as the worker', false],
      ['claude', 'Claude Code', false],
      ['acp', 'Cursor', false],
      ['copilot', 'Copilot (off)', true],
      ['codex', 'Codex (not ready)', true],
    ]);
    assert.equal(reviewerAgentOptions(['claude'], runners({ claude: { status: 'checking', error: null, version: null } }))[2]!.disabled, true);
  });
});

describe('the reviewer model picker', () => {
  it('shows only for one agent, on the saved model while listed, else the preset', () => {
    assert.equal(reviewerModelPicker('different', '', runners()), null);
    assert.equal(reviewerModelPicker('same', '', runners()), null);
    assert.equal(reviewerModelPicker('claude', '', runners())!.value, 'claude-opus-5-5');
    assert.equal(reviewerModelPicker('acp', 'haiku', runners())!.value, 'haiku');
    const codex = runners({ codex: { ...ok, modelMenu: codexMenu } });
    assert.equal(reviewerModelPicker('codex', '', codex)!.value, 'gpt-6.1-sol');
    assert.equal(reviewerModelPicker('codex', 'gpt-6-luna', codex)!.value, 'gpt-6-luna');
    assert.equal(reviewerModelPicker('codex', 'gone', codex)!.value, 'gpt-6.1-sol');
  });

  it('saves the model it shows on switching agent, so a hire matches the screen', () => {
    assert.equal(switchedReviewerModel('claude', runners()), 'claude-opus-5-5');
    assert.equal(switchedReviewerModel('codex', runners({ codex: { ...ok, modelMenu: codexMenu } })), 'gpt-6.1-sol');
    // No Grok on Copilot: the first model shown, not nothing.
    const noGrok = { models: [{ value: 'gpt-5', label: 'GPT-5' }, { value: 'claude-sonnet-5.5', label: 'Claude Sonnet 5.5' }], efforts: [] };
    assert.equal(switchedReviewerModel('copilot', runners({ copilot: { ...ok, modelMenu: noGrok } })), 'gpt-5');
    assert.equal(switchedReviewerModel('different', runners()), '');
    assert.equal(switchedReviewerModel('copilot', runners()), '');
  });

  it("offers Cursor's own models once it has said them, starting on its first Opus", () => {
    const cursor = runners({ acp: { ...ok, modelMenu: cursorMenu } });
    const picker = reviewerModelPicker('acp', '', cursor)!;
    assert.deepEqual(picker.menu!.models.map((m) => m.value), cursorMenu.models.map((m) => m.value));
    assert.equal(picker.value, 'claude-opus-5-5[context=300k]');
    // A saved "opus" or "sonnet" from before Cursor said its models is its nearest of that family.
    assert.equal(reviewerModelPicker('acp', 'opus', cursor)!.value, 'claude-opus-5-5[context=300k]');
    assert.equal(reviewerModelPicker('acp', 'sonnet', cursor)!.value, 'claude-sonnet-5-5');
    assert.equal(reviewerModelPicker('acp', 'gpt-5.6-sol', cursor)!.value, 'gpt-5.6-sol');
    assert.equal(switchedReviewerModel('acp', cursor), 'claude-opus-5-5[context=300k]');
  });

  it('waits for an agent that has not said its models', () => {
    assert.deepEqual(reviewerModelPicker('copilot', '', runners()), { menu: null, value: null });
  });
});
